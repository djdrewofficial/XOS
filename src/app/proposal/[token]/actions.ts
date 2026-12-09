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

function clean(v: FormDataEntryValue | null): string | null {
  const s = (v ?? "").toString().trim();
  return s === "" ? null : s;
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
   resolved here authoritatively (never trusted from the client). */
export async function confirmProposal(token: string, formData: FormData) {
  const supabase = createAdminClient();

  const { data: event } = await supabase
    .from("events")
    .select("id, event_date, deposit_value, venue_id, package_id, event_type_id, billing_terms, billing_terms_count, journey_type_id")
    .eq("pay_token", token)
    .maybeSingle();
  if (!event) redirect(`/proposal/${token}?error=invalid`);
  const eventId = event.id as string;

  const journeyType = await loadEventJourney(supabase, event.journey_type_id);

  // resolve this event type's workflow (contract template + payment chooser)
  const [typeRes, jsRes] = await Promise.all([
    event.event_type_id
      ? supabase
          .from("event_types")
          .select("proposal_doc_template_id, proposal_layout, payment_chooser")
          .eq("id", event.event_type_id)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    supabase
      .from("journey_settings")
      .select("proposal_doc_template_id, proposal_layout, payment_chooser")
      .eq("id", true)
      .maybeSingle(),
  ]);
  const journey = resolveJourney(typeRes.data, jsRes.data);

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
    const { data } = await supabase
      .from("accounts")
      .select("auth_user_id")
      .eq("client_id", clientId)
      .eq("account_type", "client")
      .maybeSingle();
    return Boolean(data?.auth_user_id);
  }

  if (holderId) {
    const { data: before } = await supabase
      .from("clients")
      .select("cell_phone, email, first_name, last_name, organization")
      .eq("id", holderId)
      .maybeSingle();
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
    await supabase.from("clients").update(update).eq("id", holderId);
    // Intentionally do NOT syncClientLoginPhone from the public proposal page.
  }

  // Partner B — only when the couple layout submitted those fields (same gate as pre-PR87)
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
      await supabase.from("clients").update(update).eq("id", partnerBId);
    } else if (hasB) {
      // dedupe by email — reuse an existing client if Partner B is already one
      const found = await findOrCreateClient(supabase, { first_name: bFirst ?? "", last_name: bLast ?? "", email: bEmail, cell_phone: bCell });
      await supabase
        .from("event_clients")
        .insert({ event_id: eventId, client_id: found.id, role: "Partner", is_primary: false });
    }
  }

  // Venue — update the attached venue, or create one if none is attached yet.
  // Google place fields are only written when the client actually re-picked a
  // venue (place_id present), so existing city/state/geo isn't clobbered.
  if (formData.has("venue_name")) {
    const venueName = clean(formData.get("venue_name"));
    const venueAddress = clean(formData.get("venue_address"));
    const placeId = clean(formData.get("venue_place_id"));
    const num = (v: FormDataEntryValue | null) => {
      const n = parseFloat((v ?? "").toString());
      return Number.isFinite(n) ? n : null;
    };
    const geo = placeId
      ? {
          city: clean(formData.get("venue_city")),
          state: clean(formData.get("venue_state")),
          zip: clean(formData.get("venue_zip")),
          lat: num(formData.get("venue_lat")),
          lng: num(formData.get("venue_lng")),
          google_place_id: placeId,
        }
      : {};
    if (event.venue_id) {
      await supabase.from("venues").update({ name: venueName ?? "", address: venueAddress, ...geo }).eq("id", event.venue_id);
    } else if (venueName) {
      const { data: newVenue } = await supabase
        .from("venues")
        .insert({ name: venueName, address: venueAddress, ...geo })
        .select("id")
        .single();
      if (newVenue) await supabase.from("events").update({ venue_id: newVenue.id }).eq("id", eventId);
    }
  }

  // Event timing — setup time is internal (not on the client form), so leave it untouched
  const newDate = clean(formData.get("event_date"));
  await supabase
    .from("events")
    .update({
      event_date: newDate,
      start_time: clean(formData.get("start_time")),
      end_time: clean(formData.get("end_time")),
      updated_at: new Date().toISOString(),
    })
    .eq("id", eventId);

  // ---- 2) (re)build the payment schedule -----------------------------------
  // No-payment journeys (venue partner) skip the schedule entirely.
  const bundle = await loadEventBundle(supabase, eventId); // fresh totals after edits
  const total = bundle?.total ?? 0;
  const deposit = Number(event.deposit_value ?? 0);
  // venue-paid event (Villa Toscana / Booked EV): the venue pays us, so no client
  // schedule — and no client-visible payment plan/reminders
  const takesPayment = journeyType.step_payment && bundle?.financialsHidden !== true;

  // Don't let a client book/sign before the quote is priced. A $0 total on a
  // payment journey means pricing isn't finished — proceeding would generate a
  // $0 agreement with an empty payment plan and tell them they owe nothing.
  // (No-payment / venue-partner journeys legitimately have no total and bill the
  // client elsewhere, so they're exempt.)
  if (takesPayment && total <= 0) {
    redirect(`/proposal/${token}?error=unpriced`);
  }

  let terms: "days_before" | "net_days_after" = "days_before";
  let termsDays = 30;
  if (takesPayment && event.package_id) {
    const { data: pkg } = await supabase
      .from("packages")
      .select("payment_terms, payment_terms_days")
      .eq("id", event.package_id)
      .maybeSingle();
    if (pkg) {
      terms = (pkg.payment_terms as typeof terms) ?? "days_before";
      termsDays = pkg.payment_terms_days ?? 30;
    }
  }

  // office decides → use the event's billing terms; client decides → use their pick
  let plan: SchedulePlan;
  if (journey.chooser === "office") {
    plan = officePlan(event.billing_terms as BillingTerms | null, event.billing_terms_count ?? 2);
  } else {
    plan = parseSchedulePlan(formData.get("plan")) ?? { kind: "full" };
  }

  // Never disturb already-paid installments; only (re)build the unpaid portion.
  // Skipped for no-payment journeys — the venue bills the client, not us.
  if (takesPayment) {
    await writeSchedulePreservingPaid(supabase, eventId, { total, deposit, eventDate: newDate, terms, termsDays, plan });
  }

  // auto-name the event now that the couple's info is in ("Alex & Sam's Wedding")
  await autoNameEvent(supabase, eventId);

  // fire any "proposal confirmed" automations (configured per event type)
  await runAutomations(supabase, eventId, "proposal_confirmed");

  // ---- 4) generate the agreement, then send them to sign -------------------
  // A journey's own agreement (e.g. the Venue Partner Agreement) wins over the
  // per-event-type contract and the built-in default.
  // Resolve the agreement template: journey override → per-type/global proposal
  // contract → a lookup for an active booking-agreement contract. No hardcoded id
  // (which could be absent in a fresh tenant); if nothing resolves, tell the client
  // clearly instead of dead-ending.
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
}
