"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadEventBundle, generateDocumentRow } from "@/lib/documentRender";
import { parseSchedulePlan, type SchedulePlan } from "@/lib/paymentSchedule";
import { writeSchedulePreservingPaid } from "@/lib/scheduleWrite";
import { resolveJourney, officePlan, type BillingTerms } from "@/lib/journeyConfig";
import { loadEventJourney } from "@/lib/eventJourney";
import { autoNameEvent } from "@/lib/eventName";
import { runAutomations } from "@/lib/automations";
import { findOrCreateClient } from "@/lib/clients";
import { loadEventPartyLayout } from "@/lib/loadContractHolder";
import {
  clientVenueEventPatch,
  oneTimeVenueInsert,
  planProposalVenueWrite,
  proposalConfirmGate,
  type ProposalVenueFields,
} from "@/lib/proposalVenue";

function clean(v: FormDataEntryValue | null): string | null {
  const s = (v ?? "").toString().trim();
  return s === "" ? null : s;
}

function throwIfError(error: { message: string } | null, label: string): void {
  if (error) throw new Error(`${label}: ${error.message}`);
}

/** Last-resort lookup for the default booking-agreement contract, used only when
    no journey/event-type proposal contract is configured. Prefers a template whose
    name reads like the general booking agreement, else the oldest active contract.
    Replaces a hardcoded template id that could be missing in a fresh tenant. */
async function resolveDefaultAgreementTemplateId(
  supabase: ReturnType<typeof createAdminClient>,
): Promise<string | null> {
  const { data: byName } = await supabase
    .from("document_templates")
    .select("id")
    .eq("doc_type", "contract")
    .eq("is_active", true)
    .ilike("name", "%booking agreement%")
    .order("created_at")
    .limit(1)
    .maybeSingle();
  if (byName?.id) return byName.id as string;
  const { data: anyContract } = await supabase
    .from("document_templates")
    .select("id")
    .eq("doc_type", "contract")
    .eq("is_active", true)
    .order("created_at")
    .limit(1)
    .maybeSingle();
  return (anyContract?.id as string | undefined) ?? null;
}

/* Public confirm step: the couple/contact edits their details + (when they're
   the ones choosing) picks a payment plan; we (re)build the schedule, capture
   autopay consent, generate the per-event-type contract and forward to sign it.
   Service role — the pay_token is the authorization. Chooser/template/terms are
   resolved here authoritatively (never trusted from the client).

   Audit B1: validate signed + priced BEFORE any writes; never UPDATE a shared
   venues directory row — store couple venue on the event, or create one-time. */
export async function confirmProposal(token: string, formData: FormData) {
  const supabase = createAdminClient();

  const { data: event, error: eventErr } = await supabase
    .from("events")
    .select("id, event_date, deposit_value, venue_id, package_id, event_type_id, billing_terms, billing_terms_count, journey_type_id")
    .eq("pay_token", token)
    .maybeSingle();
  if (eventErr) redirect(`/proposal/${token}?error=save`);
  if (!event) redirect(`/proposal/${token}?error=invalid`);
  const eventId = event.id as string;

  const journeyType = await loadEventJourney(supabase, event.journey_type_id);

  // ---- gates (must run before any client / venue / event writes) ------------
  const { data: signedDoc, error: signedErr } = await supabase
    .from("documents")
    .select("id")
    .eq("event_id", eventId)
    .eq("doc_type", "contract")
    .not("signed_at", "is", null)
    .limit(1)
    .maybeSingle();
  if (signedErr) redirect(`/proposal/${token}?error=save`);

  // Pricing uses the current event state (couple venue edits don't change package
  // totals). Reject unpriced / already-signed before mutating anything.
  const bundlePre = await loadEventBundle(supabase, eventId);
  const takesPayment = journeyType.step_payment && bundlePre?.financialsHidden !== true;
  const gate = proposalConfirmGate({
    eventFound: true,
    alreadySigned: Boolean(signedDoc),
    takesPayment,
    total: bundlePre?.total ?? 0,
  });
  if (!gate.ok) {
    if (gate.reason === "signed") {
      redirect(journeyType.step_payment ? `/welcome/${token}` : `/vibo/${token}`);
    }
    redirect(`/proposal/${token}?error=${gate.reason}`);
  }

  // resolve this event type's workflow (contract template + payment chooser)
  const [typeRes, jsRes] = await Promise.all([
    event.event_type_id
      ? supabase
          .from("event_types")
          .select("proposal_doc_template_id, proposal_layout, payment_chooser")
          .eq("id", event.event_type_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    supabase
      .from("journey_settings")
      .select("proposal_doc_template_id, proposal_layout, payment_chooser")
      .eq("id", true)
      .maybeSingle(),
  ]);
  if (typeRes.error || jsRes.error) redirect(`/proposal/${token}?error=save`);
  const journey = resolveJourney(typeRes.data, jsRes.data);

  try {
    // ---- 1) write the submitted edits ----------------------------------------
    // Your Info edits apply to the contract holder (Partner 1), not the primary
    // client — matching the proposal page greeting / Your Information section.
    const party = await loadEventPartyLayout(supabase, eventId);
    const holderId = party.holder?.clientId ?? null;
    const partnerBId = party.partnerB?.clientId ?? null;

    // H7: pay_token alone must NOT rewrite login credentials. Name/org edits are
    // fine; email/phone changes that would sync onto an auth user are frozen here
    // (those go through the verified pay / account flows instead).
    async function clientHasLogin(clientId: string): Promise<boolean> {
      const { data, error } = await supabase
        .from("accounts")
        .select("auth_user_id")
        .eq("client_id", clientId)
        .eq("account_type", "client")
        .maybeSingle();
      if (error) throw new Error(`accounts lookup: ${error.message}`);
      return Boolean(data?.auth_user_id);
    }

    if (holderId) {
      const { data: before, error: beforeErr } = await supabase
        .from("clients")
        .select("cell_phone, email, first_name, last_name, organization")
        .eq("id", holderId)
        .maybeSingle();
      throwIfError(beforeErr, "holder read");
      const linked = await clientHasLogin(holderId);
      const update: Record<string, unknown> = {
        first_name: clean(formData.get("a_first")) ?? before?.first_name ?? "",
        last_name: clean(formData.get("a_last")) ?? before?.last_name ?? "",
      };
      if (formData.has("organization")) update.organization = clean(formData.get("organization"));
      if (!linked) {
        update.email = clean(formData.get("a_email"));
        update.cell_phone = clean(formData.get("a_cell"));
      }
      const { error } = await supabase.from("clients").update(update).eq("id", holderId);
      throwIfError(error, "holder update");
      // Intentionally do NOT syncClientLoginPhone from the public proposal page.
    }

    // Partner B — only when the couple layout submitted those fields
    if (formData.has("b_first") || formData.has("b_email")) {
      const bFirst = clean(formData.get("b_first"));
      const bLast = clean(formData.get("b_last"));
      const bEmail = clean(formData.get("b_email"));
      const bCell = clean(formData.get("b_cell"));
      const hasB = bFirst || bLast || bEmail || bCell;
      if (partnerBId) {
        const linked = await clientHasLogin(partnerBId);
        const update: Record<string, unknown> = {
          first_name: bFirst ?? "",
          last_name: bLast ?? "",
        };
        if (!linked) {
          update.email = bEmail;
          update.cell_phone = bCell;
        }
        const { error } = await supabase.from("clients").update(update).eq("id", partnerBId);
        throwIfError(error, "partner B update");
      } else if (hasB) {
        const found = await findOrCreateClient(supabase, {
          first_name: bFirst ?? "",
          last_name: bLast ?? "",
          email: bEmail,
          cell_phone: bCell,
        });
        const { error } = await supabase
          .from("event_clients")
          .insert({ event_id: eventId, client_id: found.id, role: "Partner", is_primary: false });
        throwIfError(error, "partner B attach");
      }
    }

    // Venue — NEVER update an existing shared directory row (audit B1).
    if (formData.has("venue_name")) {
      const placeId = clean(formData.get("venue_place_id"));
      const num = (v: FormDataEntryValue | null) => {
        const n = parseFloat((v ?? "").toString());
        return Number.isFinite(n) ? n : null;
      };
      const submitted: ProposalVenueFields = {
        name: clean(formData.get("venue_name")),
        address: clean(formData.get("venue_address")),
        city: placeId ? clean(formData.get("venue_city")) : null,
        state: placeId ? clean(formData.get("venue_state")) : null,
        zip: placeId ? clean(formData.get("venue_zip")) : null,
        lat: placeId ? num(formData.get("venue_lat")) : null,
        lng: placeId ? num(formData.get("venue_lng")) : null,
        google_place_id: placeId,
      };
      const plan = planProposalVenueWrite({
        eventVenueId: (event.venue_id as string | null) ?? null,
        submitted,
      });
      if (plan.kind === "store_on_event") {
        const { error } = await supabase
          .from("events")
          .update(clientVenueEventPatch(plan.fields))
          .eq("id", eventId);
        throwIfError(error, "client venue store");
      } else if (plan.kind === "create_one_time") {
        const { data: newVenue, error: venueErr } = await supabase
          .from("venues")
          .insert(oneTimeVenueInsert(plan.venue))
          .select("id")
          .single();
        throwIfError(venueErr, "one-time venue create");
        if (newVenue) {
          const { error } = await supabase.from("events").update({ venue_id: newVenue.id }).eq("id", eventId);
          throwIfError(error, "attach one-time venue");
        }
      }
    }

    // Event timing — setup time is internal (not on the client form), so leave it untouched
    const newDate = clean(formData.get("event_date"));
    {
      const { error } = await supabase
        .from("events")
        .update({
          event_date: newDate,
          start_time: clean(formData.get("start_time")),
          end_time: clean(formData.get("end_time")),
          updated_at: new Date().toISOString(),
        })
        .eq("id", eventId);
      throwIfError(error, "event timing update");
    }

    // ---- 2) (re)build the payment schedule -----------------------------------
    const bundle = await loadEventBundle(supabase, eventId);
    const total = bundle?.total ?? 0;
    const deposit = Number(event.deposit_value ?? 0);

    let terms: "days_before" | "net_days_after" = "days_before";
    let termsDays = 30;
    if (takesPayment && event.package_id) {
      const { data: pkg, error: pkgErr } = await supabase
        .from("packages")
        .select("payment_terms, payment_terms_days")
        .eq("id", event.package_id)
        .maybeSingle();
      throwIfError(pkgErr, "package terms");
      if (pkg) {
        terms = (pkg.payment_terms as typeof terms) ?? "days_before";
        termsDays = pkg.payment_terms_days ?? 30;
      }
    }

    let plan: SchedulePlan;
    if (journey.chooser === "office") {
      plan = officePlan(event.billing_terms as BillingTerms | null, event.billing_terms_count ?? 2);
    } else {
      plan = parseSchedulePlan(formData.get("plan")) ?? { kind: "full" };
    }

    if (takesPayment) {
      await writeSchedulePreservingPaid(supabase, eventId, {
        total,
        deposit,
        eventDate: newDate,
        terms,
        termsDays,
        plan,
      });
    }

    await autoNameEvent(supabase, eventId);
    await runAutomations(supabase, eventId, "proposal_confirmed");

    const templateId =
      journeyType.agreement_template_id ?? journey.templateId ?? (await resolveDefaultAgreementTemplateId(supabase));
    if (!templateId) redirect(`/proposal/${token}?error=notemplate`);
    const doc = await generateDocumentRow(supabase, templateId, eventId, "sent");
    if (!doc) redirect(`/proposal/${token}?error=gen`);

    revalidatePath(`/events/${eventId}`);
    revalidatePath("/events");
    revalidatePath("/");
    revalidatePath("/documents");
    redirect(`/sign/${doc.access_token}`);
  } catch (err) {
    // redirect() throws NEXT_REDIRECT — must not be swallowed as a save failure.
    if (
      err &&
      typeof err === "object" &&
      "digest" in err &&
      typeof (err as { digest?: unknown }).digest === "string" &&
      (err as { digest: string }).digest.startsWith("NEXT_REDIRECT")
    ) {
      throw err;
    }
    console.error("[confirmProposal]", err);
    redirect(`/proposal/${token}?error=save`);
  }
}
