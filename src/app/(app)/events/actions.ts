"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getOrCreateShortLink } from "@/lib/shortLinks";
import { parseSchedulePlan } from "@/lib/paymentSchedule";
import { loadEventBundle } from "@/lib/documentRender";
import { autoNameEvent } from "@/lib/eventName";
import { runAutomations } from "@/lib/automations";
import {
  executeBookingHelper,
  previewHelperEmails,
  previewHelperRecipients,
  previewHelperSms,
  previewHelperStaffRecipients,
  type HelperEmailPreview,
  type HelperRecipientOverride,
  type HelperSmsOverride,
  type HelperSmsPrompt,
  type HelperStaffRecipientPreview,
  type HelperStepRecipientPreview,
} from "@/lib/bookingHelperRun";
import {
  addScheduledPaymentPlan,
  confirmPaymentRecord,
  recordPayment,
  restorePaymentRecord,
  saveRemainingScheduleRows,
  softRemovePayment,
  updatePaymentRecord,
} from "@/lib/paymentOps";
import { archiveEventRecord, assertEventDeletable, unarchiveEventRecord } from "@/lib/eventLifecycle";
import { updateEventFinancialsRecord } from "@/lib/eventFinancials";
import { changeEventPackage, previewPackageChange } from "@/lib/changePackage";
import { dispatchNotification } from "@/lib/notify";
import { findOrCreateClient } from "@/lib/clients";
import { reseedEventPlanning, assignAddonSections } from "@/lib/planning";
import { requireModule, getMe } from "@/lib/auth";
import { loadEventPageV2Flag } from "@/lib/eventPageV2/flag";
import { canViewCrewWages } from "@/lib/crewGear/wages";
import { helperAllowedForFieldStaff, helperAllowedForRole } from "@/lib/helperAccess";
import { inviteClientToXos } from "@/lib/accounts";
import { requireOffice, requireEventTouch } from "@/lib/fieldStaff";
import { applyPackageSelection, assignAddonEquipment, createEventCore, eventInputFromForm } from "@/lib/eventCreate";

/* Field staff (employee / marketing tier) only work their assigned events and
   never touch money. The DB enforces that for user-session writes once 00218 is
   applied, but the service-role (createAdminClient) paths below bypass RLS, so
   they — and every money / booking / staffing action — check explicitly. */
async function officeOnly(): Promise<void> {
  requireOffice(await getMe());
}
async function assignedOrOffice(eventId: string): Promise<void> {
  const supabase = await createClient();
  await requireEventTouch(supabase, await getMe(supabase), eventId);
}

function clean(v: FormDataEntryValue | null): string | null {
  const s = (v ?? "").toString().trim();
  return s === "" ? null : s;
}
function num(v: FormDataEntryValue | null): number {
  const n = parseFloat((v ?? "0").toString());
  return Number.isFinite(n) ? n : 0;
}

/** Money screens besides the event page. revalidatePath("/payments") does not
    cover /payments/scheduled and the other subpages. */
function revalidateMoney(eventId: string) {
  revalidatePath(`/events/${eventId}`);
  revalidatePath("/events");
  revalidatePath("/");
  revalidatePath("/payments");
  revalidatePath("/payments/scheduled");
  revalidatePath("/payments/outstanding");
  revalidatePath("/payments/summary");
  revalidatePath("/payments/monthly");
}

async function actorName(supabase: Awaited<ReturnType<typeof createClient>>): Promise<string> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return "system";
  const { data: emp } = await supabase
    .from("employees")
    .select("first_name, last_name")
    .eq("auth_user_id", user.id)
    .maybeSingle();
  const base = emp ? `${emp.first_name} ${emp.last_name}`.trim() : (user.email ?? "user");
  // Label notes so a Log-in-as session cannot look like the employee themselves.
  try {
    const { getActiveImpersonation } = await import("@/lib/impersonationServer");
    const active = await getActiveImpersonation();
    if (active) return `${base} ${active.auditTag}`;
  } catch {
    // ignore
  }
  return base;
}

type Tier = "master_admin" | "admin" | "salesperson" | "employee";

/** Current signed-in user's permission tier via getMe. Lookup failures and
    missing/inactive employee rows deny (never invent master_admin). Owner
    break-glass without an employee row still resolves inside getMe. */
async function currentTier(supabase: Awaited<ReturnType<typeof createClient>>): Promise<Tier | null> {
  const me = await getMe(supabase);
  if (!me || me.accountType !== "staff") return null;
  return me.role as Tier;
}

/** Throw unless the current user holds one of the allowed tiers. */
async function requireTier(
  supabase: Awaited<ReturnType<typeof createClient>>,
  allowed: Tier[]
): Promise<void> {
  const tier = await currentTier(supabase);
  if (!tier || !allowed.includes(tier)) throw new Error("Not authorized.");
}

function eventPayload(formData: FormData) {
  return {
    name: clean(formData.get("name")) ?? "",
    client_id: clean(formData.get("client_id")),
    event_type_id: clean(formData.get("event_type_id")),
    status_id: clean(formData.get("status_id")),
    inquiry_source_id: clean(formData.get("inquiry_source_id")),
    event_date: clean(formData.get("event_date")),
    setup_time: clean(formData.get("setup_time")),
    start_time: clean(formData.get("start_time")),
    end_time: clean(formData.get("end_time")),
    guest_count: formData.get("guest_count") ? num(formData.get("guest_count")) : null,
    venue_id: clean(formData.get("venue_id")),
    package_id: clean(formData.get("package_id")),
    package_price_override: clean(formData.get("package_price_override"))
      ? num(formData.get("package_price_override"))
      : null,
    overtime_fee: num(formData.get("overtime_fee")),
    travel_fee: num(formData.get("travel_fee")),
    discount1_amount: num(formData.get("discount1_amount")),
    discount2_amount: num(formData.get("discount2_amount")),
    deposit_value: num(formData.get("deposit_value")),
    initial_contact_date: clean(formData.get("initial_contact_date")),
    contract_sent_date: clean(formData.get("contract_sent_date")),
    contract_due_date: clean(formData.get("contract_due_date")),
    contract_signed_date: clean(formData.get("contract_signed_date")),
    decision_maker_name: clean(formData.get("decision_maker_name")),
    decision_maker_phone: clean(formData.get("decision_maker_phone")),
    decision_maker_email: clean(formData.get("decision_maker_email")),
    internal_notes: clean(formData.get("internal_notes")),
    hide_financials: ((): boolean | null => {
      const v = clean(formData.get("hide_financials"));
      return v === "true" ? true : v === "false" ? false : null;
    })(),
    custom_fields: {
      gdrive_timeline: clean(formData.get("cf_gdrive_timeline")) ?? "",
      gdrive_folder: clean(formData.get("cf_gdrive_folder")) ?? "",
      vibo_link: clean(formData.get("cf_vibo_link")) ?? "",
      photobooth_gallery: clean(formData.get("cf_photobooth_gallery")) ?? "",
    },
  };
}

export async function createEvent(formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const payload = eventPayload(formData);
  // Every event needs a billable client — downstream naming, automations, and
  // the proposal/pay flow all assume one. The tabbed onboarding path enforces a
  // primary client via its own guard; this closes the simple create path too so
  // no code path can produce an orphan (clientless) event.
  if (!payload.client_id) throw new Error("Select a client before creating the event.");
  const { data, error } = await supabase
    .from("events")
    .insert(payload)
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  if (payload.package_id) {
    await applyPackageSelection(
      supabase,
      data.id,
      payload.package_id,
      payload.event_date,
      payload.package_price_override != null
    );
  }
  revalidatePath("/events");
  redirect(`/events/${data.id}`);
}

function parseJson<T>(v: FormDataEntryValue | null, fallback: T): T {
  try {
    const s = (v ?? "").toString();
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
}

/* Reference data the New Event form needs — fetched on demand so the form can
   open in a modal from anywhere (mirrors what /events/new loads server-side). */
export async function loadNewEventFormData() {
  await requireModule("events", "view", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const [
    { data: roles },
    { data: types },
    { data: statuses },
    { data: sources },
    { data: packages },
    { data: addons },
    { data: employees },
    { data: dateDefs },
  ] = await Promise.all([
    supabase.from("client_role_definitions").select("id, name").eq("is_active", true).order("sort_order"),
    supabase.from("event_types").select("id, name").eq("is_active", true).order("name"),
    supabase.from("event_statuses").select("id, name").eq("is_active", true).order("sort_order"),
    supabase.from("inquiry_sources").select("id, name").eq("is_active", true).order("name"),
    supabase.from("packages").select("id, name, default_price, deposit_value, allowed_splits").eq("is_active", true).order("display_order"),
    supabase.from("addons").select("id, name, default_price").eq("is_active", true).order("display_order"),
    supabase.from("employees").select("id, first_name, last_name").eq("is_active", true).order("first_name"),
    supabase.from("custom_date_definitions").select("id, name").eq("is_active", true).order("sort_order"),
  ]);
  return {
    roles: (roles ?? []) as { id: string; name: string }[],
    eventTypes: (types ?? []) as { id: string; name: string }[],
    statuses: (statuses ?? []) as { id: string; name: string }[],
    inquirySources: (sources ?? []) as { id: string; name: string }[],
    packages: (packages ?? []) as { id: string; name: string; default_price: number; deposit_value: number; allowed_splits: number[] | null }[],
    addons: (addons ?? []) as { id: string; name: string; default_price: number }[],
    employees: (employees ?? []) as { id: string; first_name: string; last_name: string }[],
    customDateDefs: (dateDefs ?? []) as { id: string; name: string }[],
  };
}

export async function createEventOnboarding(formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const eventId = await createEventCore(supabase, eventInputFromForm(formData));
  revalidatePath("/events");
  redirect(`/events/${eventId}`);
}

export async function updateEvent(id: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const { data: before } = await supabase
    .from("events")
    .select("package_id, deposit_value, package_price_override")
    .eq("id", id)
    .single();
  const payload = eventPayload(formData);
  const packageChanged =
    !!payload.package_id && payload.package_id !== before?.package_id;
  // Legacy /events/[id]/edit form pre-fills the old override. On package change,
  // clear stale/empty overrides but honor a newly typed custom price.
  let manualOverride = payload.package_price_override != null;
  if (packageChanged) {
    const { resolveEditFormPackageOverride } = await import("@/lib/changePackageLogic");
    payload.package_price_override = resolveEditFormPackageOverride({
      previousOverride: before?.package_price_override as number | null | undefined,
      submittedOverride: payload.package_price_override,
    });
    manualOverride = payload.package_price_override != null;
    (payload as Record<string, unknown>).package_description_override = null;
  }
  const { error } = await supabase.from("events").update(payload).eq("id", id);
  if (error) throw new Error(error.message);
  if (packageChanged && payload.package_id) {
    const { data: pays } = await supabase
      .from("payments")
      .select("status")
      .eq("event_id", id)
      .is("deleted_at", null);
    const hasApprovedPayments = (pays ?? []).some((p) => p.status !== "pending");
    const { shouldApplyDepositDefault } = await import("@/lib/changePackageLogic");
    const skipDeposit = !shouldApplyDepositDefault({
      hasApprovedPayments,
      currentDeposit: Number(before?.deposit_value ?? 0),
    });
    await applyPackageSelection(
      supabase,
      id,
      payload.package_id,
      payload.event_date,
      manualOverride,
      { skipDeposit },
    );
  }
  revalidatePath(`/events/${id}`);
  revalidatePath("/events");
  redirect(`/events/${id}`);
}

export async function setEventStatus(id: string, statusId: string): Promise<{ changedAt: string }> {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const changedAt = new Date().toISOString();
  const { error } = await supabase.from("events").update({ status_id: statusId }).eq("id", id);
  if (error) throw new Error(error.message);
  await runAutomations(supabase, id, "status_changed", { statusId });
  revalidatePath(`/events/${id}`);
  revalidatePath("/events");
  revalidatePath("/");
  return { changedAt };
}

/** Put back the status a menu click just replaced. Does not run status
    automations (that would send the previous status's messages again), and
    refuses when the change already queued or ran anything else. */
export async function undoEventStatusChange(
  id: string,
  input: { fromStatusId: string; toStatusId: string; sinceIso: string; helperId?: string | null },
): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const sinceMs = Date.parse(input.sinceIso);
  if (!Number.isFinite(sinceMs)) return { ok: false, error: "Undo isn't available for this change." };
  // a few seconds of slack for app-server vs database clock skew; erring early only blocks Undo
  const since = new Date(sinceMs - 5000).toISOString();
  const admin = createAdminClient();
  const { data: ev } = await admin.from("events").select("status_id").eq("id", id).maybeSingle();
  if (!ev) return { ok: false, error: "Event not found." };
  if (ev.status_id !== input.toStatusId) {
    return { ok: false, error: "The status changed again since, so Undo is off. Change it from the menu." };
  }
  let runs = admin.from("booking_helper_runs").select("id", { count: "exact", head: true }).eq("event_id", id).gte("run_at", since);
  if (input.helperId) runs = runs.neq("helper_id", input.helperId);
  const [emails, texts, appNotes, otherRuns, autoMileage] = await Promise.all([
    admin.from("email_log").select("id", { count: "exact", head: true }).eq("event_id", id).gte("created_at", since),
    admin.from("sms_log").select("id", { count: "exact", head: true }).eq("event_id", id).gte("created_at", since),
    admin.from("app_notification_log").select("id", { count: "exact", head: true }).eq("event_id", id).gte("queued_at", since),
    runs,
    admin.from("expenses").select("id", { count: "exact", head: true }).eq("event_id", id).eq("is_auto_mileage", true).gte("created_at", since),
  ]);
  const checks = [emails, texts, appNotes, otherRuns, autoMileage];
  if (checks.some((r) => r.error && !/does not exist|schema cache/i.test(r.error.message))) {
    return { ok: false, error: "Couldn't confirm nothing else happened, so Undo is off. Change it from the menu." };
  }
  if (checks.some((r) => (r.count ?? 0) > 0)) {
    return {
      ok: false,
      error: "This status change also sent or ran something, so Undo is off. Change it from the menu if needed.",
    };
  }
  const supabase = await createClient();
  const { error } = await supabase
    .from("events")
    .update({ status_id: input.fromStatusId })
    .eq("id", id)
    .eq("status_id", input.toStatusId);
  if (error) return { ok: false, error: error.message };
  revalidatePath(`/events/${id}`);
  revalidatePath("/events");
  revalidatePath("/");
  return { ok: true };
}

/** Pause/resume automated CLIENT communications (email + SMS) for one event — used
    when the event is being run in parallel with another system (e.g. DJEP). Staff
    notifications are unaffected; the outbox drains enforce this per event. */
export async function setEventCommsPaused(id: string, paused: boolean) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const { error } = await supabase.from("events").update({ comms_paused: paused }).eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${id}`);
}

export async function addPayment(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const payerRaw = clean(formData.get("payer"));
  const payer = payerRaw === "client" || payerRaw === "venue" ? payerRaw : null;
  const billingPartnerId = clean(formData.get("billing_partner_id"));
  await recordPayment(supabase, {
    eventId,
    amount: num(formData.get("amount")),
    method: clean(formData.get("method")) ?? "other",
    reason: clean(formData.get("reason")),
    paidAt: clean(formData.get("paid_at")),
    notes: clean(formData.get("notes")),
    payer,
    billingPartnerId: payer === "venue" ? billingPartnerId : null,
  });
  revalidateMoney(eventId);
}

/** Record a venue check from the Money tab (office staff). Requires Who pays on. */
export async function recordVenueCheckForEvent(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const { loadPayerModelFlag } = await import("@/lib/payer/loadContext");
  if (!(await loadPayerModelFlag(supabase))) {
    throw new Error("Turn on Who pays (Settings → Billing partners) before recording venue checks.");
  }
  const billingPartnerId = clean(formData.get("billing_partner_id"));
  if (!billingPartnerId) throw new Error("Missing billing partner.");
  await recordPayment(supabase, {
    eventId,
    amount: num(formData.get("amount")),
    method: clean(formData.get("method")) ?? "check",
    reason: clean(formData.get("reason")) ?? "Venue check",
    paidAt: clean(formData.get("paid_at")),
    notes: clean(formData.get("notes")),
    payer: "venue",
    billingPartnerId,
  });
  revalidateMoney(eventId);
}

/** Fix a recorded payment — wrong amount, date, method, reason or a missing note.
    Card/PayPal amounts are what the processor captured, so those stay fixed. */
export async function updatePayment(paymentId: string, eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const amountRaw = clean(formData.get("amount"));
  await updatePaymentRecord(supabase, {
    paymentId,
    eventId,
    amount: amountRaw == null ? null : num(formData.get("amount")),
    method: clean(formData.get("method")) ?? "other",
    reason: clean(formData.get("reason")),
    paidAt: clean(formData.get("paid_at")),
    notes: clean(formData.get("notes")),
  });
  revalidateMoney(eventId);
}

/** Rewrite the UNPAID part of the payment schedule after the event total changed.
    Paid installments (see scheduleLock) can't be touched; the remaining ones must
    add up to the new total minus what's already paid. */
export async function saveRemainingSchedule(
  eventId: string,
  rows: { id: string | null; amount: number; due_date: string | null }[],
) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  await saveRemainingScheduleRows(supabase, eventId, rows);
  revalidateMoney(eventId);
}

/** "Keep schedule as is" — silence the update-payments prompt until the total changes again. */
export async function acknowledgeScheduleTotal(eventId: string) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const bundle = await loadEventBundle(supabase, eventId);
  if (!bundle) return;
  const { error } = await supabase.from("events").update({ schedule_ack_total: bundle.total }).eq("id", eventId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

/* Confirm a pending payment (e.g. a client-reported Zelle claim) once the money
   has actually landed: flip it to approved, link it to the earliest unpaid
   scheduled payment, and fire payment_received automations. */
export async function confirmPayment(paymentId: string, eventId: string, formData?: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  await confirmPaymentRecord(supabase, {
    paymentId,
    eventId,
    note: formData ? clean(formData.get("note")) : null,
  });
  revalidateMoney(eventId);
}

/* Remove a payment row — used to reject a false/duplicate Zelle claim, or undo
   a mistaken entry. SOFT delete: stamps deleted_at/deleted_by so it stops counting
   toward the balance immediately but can be restored from the "Recently removed"
   list (money records must be recoverable, never hard-deleted). */
export async function removePayment(paymentId: string, eventId: string) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const { data: emp } = user
    ? await supabase.from("employees").select("first_name, last_name, stage_name").eq("auth_user_id", user.id).maybeSingle()
    : { data: null };
  const by = emp
    ? emp.stage_name || `${emp.first_name ?? ""} ${emp.last_name ?? ""}`.trim() || null
    : user?.email ?? null;
  await softRemovePayment(supabase, { paymentId, eventId, deletedBy: by ?? "staff" });
  revalidateMoney(eventId);
}

/* Restore a soft-deleted payment from the "Recently removed" list. */
export async function restorePayment(paymentId: string, eventId: string) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  await restorePaymentRecord(supabase, { paymentId, eventId });
  revalidateMoney(eventId);
}

/* Mint (or reuse) a short link for this event's proposal — a tidy
   xos.xpressdjs.com/p/<code> URL that redirects to /proposal/<pay_token>, for
   staff to copy and send to a client. */
export async function getProposalShortLink(eventId: string): Promise<{ url: string } | { error: string }> {
  await requireModule("events", "view", { mode: "throw" });
  await officeOnly();
  const admin = createAdminClient();
  const { data: ev } = await admin.from("events").select("pay_token").eq("id", eventId).maybeSingle();
  if (!ev?.pay_token) return { error: "This event has no proposal link yet." };
  try {
    const url = await getOrCreateShortLink(admin, {
      eventId,
      kind: "proposal",
      // Land on the email-content cover page, which then continues into /proposal.
      targetPath: `/offer/${ev.pay_token}`,
    });
    return { url };
  } catch {
    return { error: "Couldn't generate the link — please try again." };
  }
}

export async function addScheduledPayments(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const plan =
    parseSchedulePlan(formData.get("plan")) ??
    parseSchedulePlan(formData.get("count"));
  if (!plan) throw new Error("Pick Full payment due or a deposit + installment split.");
  await addScheduledPaymentPlan(supabase, {
    eventId,
    plan,
    total: num(formData.get("total")),
    deposit: num(formData.get("deposit")),
    eventDate: clean(formData.get("event_date")),
  });
  revalidateMoney(eventId);
}

/** Office-set billing terms for event types where the office (not the client)
    decides the plan. Read by the public /proposal page when chooser = 'office'. */
export async function updateBillingTerms(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const terms = clean(formData.get("billing_terms"));
  const count = Math.max(1, Math.round(num(formData.get("billing_terms_count"))) || 2);
  const { error } = await supabase
    .from("events")
    .update({ billing_terms: terms, billing_terms_count: count })
    .eq("id", eventId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

/** What the prompted texts on this helper would say for this event. */
export async function getHelperSmsPrompts(eventId: string, helperId: string): Promise<HelperSmsPrompt[]> {
  await requireModule("events", "edit", { mode: "throw" });
  await assignedOrOffice(eventId);
  return previewHelperSms(createAdminClient(), eventId, helperId);
}

/** Resolved email/SMS recipients for the helper confirm dialog. */
export async function getHelperRecipientPreview(
  eventId: string,
  helperId: string,
): Promise<HelperStepRecipientPreview[]> {
  await requireModule("events", "edit", { mode: "throw" });
  await assignedOrOffice(eventId);
  return previewHelperRecipients(createAdminClient(), eventId, helperId);
}

/** The rendered previews below go through the service-role client, so only
    someone who could run this helper may read them (same role rules as
    executeBookingHelper). */
async function requireHelperRunnable(helperId: string): Promise<void> {
  const me = await getMe();
  const { data: h } = await createAdminClient()
    .from("booking_helpers")
    .select("title, allowed_roles")
    .eq("id", helperId)
    .maybeSingle();
  if (!h) throw new Error("Helper not found.");
  if (!helperAllowedForRole(h, me?.role) || (me?.fieldStaff === true && !helperAllowedForFieldStaff(h, me?.role))) {
    throw new Error(`Your role can't run "${h.title}".`);
  }
}

/** Assigned crew / salesperson who would get staff email or SMS steps. */
export async function getHelperStaffRecipientPreview(
  eventId: string,
  helperId: string,
): Promise<HelperStaffRecipientPreview[]> {
  await requireModule("events", "edit", { mode: "throw" });
  await assignedOrOffice(eventId);
  await requireHelperRunnable(helperId);
  return previewHelperStaffRecipients(createAdminClient(), eventId, helperId);
}

/** Rendered email subject + plain excerpt for the confirm dialog. */
export async function getHelperEmailPreview(
  eventId: string,
  helperId: string,
): Promise<HelperEmailPreview[]> {
  await requireModule("events", "edit", { mode: "throw" });
  await assignedOrOffice(eventId);
  await requireHelperRunnable(helperId);
  return previewHelperEmails(createAdminClient(), eventId, helperId);
}

export async function runBookingHelper(
  eventId: string,
  helperId: string,
  // per-action decisions for SMS actions flagged "prompt to send" — skip the text
  // (already texted from a personal phone) or send an edited body
  smsOverrides?: Record<string, HelperSmsOverride>,
  /** Per-action contact checkboxes from the confirm dialog. */
  recipientOverrides?: Record<string, HelperRecipientOverride>,
): Promise<{ startedAt: string }> {
  await requireModule("events", "edit", { mode: "throw" });
  const { assertNotImpersonating } = await import("@/lib/impersonationServer");
  await assertNotImpersonating();
  await assignedOrOffice(eventId);
  const startedAt = new Date().toISOString();
  // Service-role client: run_booking_helper is not executable by a signed-in
  // client (migration 00166). Staff access is gated by requireModule above.
  // executeBookingHelper drains this event's outbox with the service-role client,
  // which field staff need (00218 hides the money rows the drain enriches with).
  const me = await getMe();
  await executeBookingHelper(createAdminClient(), {
    eventId,
    helperId,
    smsOverrides,
    recipientOverrides,
    actorRole: me?.role ?? null,
    actorFieldStaff: me?.fieldStaff === true,
    enforceRole: true,
  });
  revalidatePath(`/events/${eventId}`);
  revalidatePath("/events");
  return { startedAt };
}

export async function assignStaff(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const employeeId = clean(formData.get("employee_id"));
  if (!employeeId) return;
  const { data: emp } = await supabase.from("employees").select("hourly_rate").eq("id", employeeId).maybeSingle();
  // v2 non-owners get no pay inputs; ignore any pay sent and use the employee default.
  const allowPay = await canSetCrewPay(supabase);
  let payType = (allowPay ? clean(formData.get("pay_type")) : null) as "flat" | "hourly" | null;
  const flatWage = allowPay ? num(formData.get("flat_wage")) : 0;
  if (payType !== "flat" && payType !== "hourly") {
    // Default hourly when the employee has an hourly rate and no flat wage was entered.
    payType = emp?.hourly_rate != null && Number(emp.hourly_rate) > 0 && flatWage === 0 ? "hourly" : "flat";
  }
  const overrideRaw = allowPay ? clean(formData.get("hourly_rate_override")) : null;
  const { error } = await supabase.from("event_staff").insert({
    event_id: eventId,
    employee_id: employeeId,
    role: clean(formData.get("role")) ?? "DJ",
    pay_type: payType,
    flat_wage: payType === "flat" ? flatWage : 0,
    hourly_rate_override: payType === "hourly" && overrideRaw != null ? num(overrideRaw) : null,
  });
  if (error) throw new Error(error.message);
  await dispatchNotification(supabase, "staff_assigned", { eventId, employeeIds: [employeeId] });
  revalidatePath(`/events/${eventId}`);
  revalidatePath("/");
}

export async function removeStaff(eventId: string, staffId: string) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const { error } = await supabase.from("event_staff").delete().eq("id", staffId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
  revalidatePath("/");
}

export async function markStaff(
  eventId: string,
  staffId: string,
  field: "notified_at" | "confirmed_at" | "checked_in_at" | "checked_out_at"
) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const { error } = await supabase
    .from("event_staff")
    .update({ [field]: new Date().toISOString() })
    .eq("id", staffId);
  if (error) throw new Error(error.message);
  if (field === "confirmed_at") await dispatchNotification(supabase, "staff_confirmed", { eventId });
  revalidatePath(`/events/${eventId}`);
}

/* Staff self-service: a signed-in employee checks themselves in/out of their own
   assignment (verified by auth_user_id → employee_id → event_staff.employee_id). */
export async function selfCheckInOut(eventStaffId: string, field: "checked_in_at" | "checked_out_at") {
  // own-row self-service (verified below): view access is enough
  await requireModule("events", "view", { mode: "throw" });
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in.");
  const { data: emp } = await supabase.from("employees").select("id").eq("auth_user_id", user.id).maybeSingle();
  const { data: row } = await supabase
    .from("event_staff")
    .select("id, employee_id, event_id")
    .eq("id", eventStaffId)
    .maybeSingle();
  if (!emp || !row || row.employee_id !== emp.id) throw new Error("Not authorized.");
  const { error } = await supabase.from("event_staff").update({ [field]: new Date().toISOString() }).eq("id", eventStaffId);
  if (error) throw new Error(error.message);
  revalidatePath("/");
  if (row.event_id) revalidatePath(`/events/${row.event_id}`);
}

/* Staff request a correction to their recorded times — admins approve on /payroll. */
export async function requestTimesheetChange(eventStaffId: string, formData: FormData) {
  // own-row self-service (verified below): view access is enough
  await requireModule("events", "view", { mode: "throw" });
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in.");
  const { data: emp } = await supabase.from("employees").select("id").eq("auth_user_id", user.id).maybeSingle();
  const { data: row } = await supabase.from("event_staff").select("id, employee_id").eq("id", eventStaffId).maybeSingle();
  if (!emp || !row || row.employee_id !== emp.id) throw new Error("Not authorized.");
  const ci = clean(formData.get("check_in"));
  const co = clean(formData.get("check_out"));
  const { error } = await supabase.from("timesheet_change_requests").insert({
    event_staff_id: eventStaffId,
    requested_check_in: ci ? new Date(ci).toISOString() : null,
    requested_check_out: co ? new Date(co).toISOString() : null,
    reason: clean(formData.get("reason")),
  });
  if (error) throw new Error(error.message);
  await dispatchNotification(supabase, "timesheet_submitted", {});
  revalidatePath("/");
  revalidatePath("/payroll");
}

export async function addEventEquipment(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await assignedOrOffice(eventId);
  const supabase = await createClient();
  const ref = clean(formData.get("equipment_ref")); // "item:<id>" or "system:<id>"
  if (!ref) return;
  const [kind, refId] = ref.split(":");
  const { error } = await supabase.from("event_equipment").insert({
    event_id: eventId,
    item_id: kind === "item" ? refId : null,
    system_id: kind === "system" ? refId : null,
    quantity: Math.max(1, Math.round(num(formData.get("quantity")) || 1)),
    notes: clean(formData.get("notes")),
  });
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function removeEventEquipment(eventId: string, rowId: string) {
  await requireModule("events", "edit", { mode: "throw" });
  await assignedOrOffice(eventId);
  const supabase = await createClient();
  const { error } = await supabase.from("event_equipment").delete().eq("id", rowId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function toggleEquipmentPacked(eventId: string, rowId: string, packed: boolean) {
  await requireModule("events", "edit", { mode: "throw" });
  await assignedOrOffice(eventId);
  const supabase = await createClient();
  const { error } = await supabase.from("event_equipment").update({ packed }).eq("id", rowId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function markEquipment(
  eventId: string,
  rowId: string,
  field: "checked_out_at" | "checked_in_at"
) {
  await requireModule("events", "edit", { mode: "throw" });
  await assignedOrOffice(eventId);
  const supabase = await createClient();
  const { error } = await supabase
    .from("event_equipment")
    .update({ [field]: new Date().toISOString() })
    .eq("id", rowId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function updateEquipmentNotes(eventId: string, rowId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await assignedOrOffice(eventId);
  const supabase = await createClient();
  const { error } = await supabase
    .from("event_equipment")
    .update({ notes: clean(formData.get("notes")) })
    .eq("id", rowId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function addLogisticsNote(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await assignedOrOffice(eventId);
  const supabase = await createClient();
  const body = clean(formData.get("body"));
  if (!body) return;
  const { error } = await supabase.from("event_notes").insert({
    event_id: eventId,
    body,
    kind: "logistics",
    author_name: await actorName(supabase),
  });
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

// ─────────────────────── Event files (uploads + labels) ───────────────────────

const MAX_UPLOAD = 50 * 1024 * 1024; // 50 MB (project storage limit)

/** Upload a file to the event's private files, optionally labeled. Music, photos,
    PDFs — anything. Stored in the `event-files` bucket via the admin client. */
export async function uploadEventFile(eventId: string, _prev: unknown, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await assignedOrOffice(eventId);
  const file = formData.get("file") as File | null;
  if (!file || file.size === 0) return { ok: false as const, error: "Choose a file first." };
  if (file.size > MAX_UPLOAD) return { ok: false as const, error: "File is too large (max 50MB)." };
  const labelId = clean(formData.get("label_id"));

  const admin = createAdminClient();
  const ext = (file.name.split(".").pop() || "bin").replace(/[^a-zA-Z0-9]/g, "").slice(0, 6) || "bin";
  const path = `${eventId}/${crypto.randomUUID()}.${ext}`;
  const { error: upErr } = await admin.storage
    .from("event-files")
    .upload(path, Buffer.from(await file.arrayBuffer()), { contentType: file.type || "application/octet-stream", upsert: true });
  if (upErr) return { ok: false as const, error: upErr.message };

  const { error } = await admin.from("event_files").insert({
    event_id: eventId,
    name: file.name || `File.${ext}`,
    path,
    content_type: file.type || "application/octet-stream",
    size_bytes: file.size,
    source: "upload",
    label_id: labelId,
  });
  if (error) return { ok: false as const, error: error.message };
  revalidatePath(`/events/${eventId}`);
  return { ok: true as const };
}

/** Plain-form wrapper around uploadEventFile (returns void so it can be a `<form action>`
    directly — used by the Planning/Notes hub's Vibo/timeline PDF upload). */
export async function uploadEventFileForm(eventId: string, formData: FormData) {
  await uploadEventFile(eventId, null, formData);
}

/** Change (or clear) a file's label. */
export async function setEventFileLabel(eventId: string, fileId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const admin = createAdminClient();
  const { error } = await admin
    .from("event_files")
    .update({ label_id: clean(formData.get("label_id")) })
    .eq("id", fileId)
    .eq("event_id", eventId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

/** Remove a file (storage object + row). */
export async function deleteEventFile(eventId: string, fileId: string) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const admin = createAdminClient();
  const { data: f } = await admin.from("event_files").select("path").eq("id", fileId).eq("event_id", eventId).maybeSingle();
  if (f?.path) await admin.storage.from("event-files").remove([f.path]);
  const { error } = await admin.from("event_files").delete().eq("id", fileId).eq("event_id", eventId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function addEventVendor(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await assignedOrOffice(eventId);
  const supabase = await createClient();
  const vendorId = clean(formData.get("vendor_id"));
  if (!vendorId) return;
  const { error } = await supabase.from("event_vendors").insert({
    event_id: eventId,
    vendor_id: vendorId,
    role: clean(formData.get("role")) ?? "Vendor",
    notes: clean(formData.get("notes")),
  });
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function removeEventVendor(eventId: string, eventVendorId: string) {
  await requireModule("events", "edit", { mode: "throw" });
  await assignedOrOffice(eventId);
  const supabase = await createClient();
  const { error } = await supabase.from("event_vendors").delete().eq("id", eventVendorId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function updateStaffDetails(eventId: string, staffId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const payType = (clean(formData.get("pay_type")) === "hourly" ? "hourly" : "flat") as "flat" | "hourly";
  const overrideRaw = clean(formData.get("hourly_rate_override"));
  // The v2 drawer omits pay for non-owners; leave pay as is rather than zeroing it.
  const pay =
    formData.has("pay_type") && (await canSetCrewPay(supabase))
      ? {
          pay_type: payType,
          flat_wage: payType === "flat" ? num(formData.get("flat_wage")) : num(formData.get("flat_wage")),
          hourly_rate_override: overrideRaw != null ? num(formData.get("hourly_rate_override")) : null,
        }
      : {};
  const { error } = await supabase
    .from("event_staff")
    .update({
      role: clean(formData.get("role")) ?? "DJ",
      ...pay,
      start_time: clean(formData.get("start_time")),
      end_time: clean(formData.get("end_time")),
      notes: clean(formData.get("notes")),
    })
    .eq("id", staffId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

/** With event_page_v2 on, crew pay is owner/admin only (read and write). */
async function canSetCrewPay(supabase: Awaited<ReturnType<typeof createClient>>): Promise<boolean> {
  if (!(await loadEventPageV2Flag(supabase))) return true;
  return canViewCrewWages(await getMe(supabase));
}

export async function toggleStaffPortal(eventId: string, staffId: string, visible: boolean) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const { error } = await supabase
    .from("event_staff")
    .update({ portal_visible: visible })
    .eq("id", staffId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function deleteEvent(eventId: string) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  // hard delete is master_admin only — everyone else archives instead
  await requireTier(supabase, ["master_admin"]);

  // Never orphan money history. payments.event_id is ON DELETE SET NULL, so a hard
  // delete would strand every payment row (event link gone → unattributable, drops
  // out of all per-event views). If the event has ANY payment record — approved,
  // pending, or already soft-deleted — refuse the delete and steer to archive,
  // which hides the event and stops automations while keeping the money records
  // attributable. Count via the service-role client so RLS can't hide rows and let
  // the guard fail open.
  await assertEventDeletable(createAdminClient(), eventId);

  const { error } = await supabase.from("events").delete().eq("id", eventId);
  if (error) throw new Error(error.message);
  revalidatePath("/events");
  redirect("/events");
}

/* Archive an event: keep its data but mark it archived, which stops all
   automations (runAutomations no-ops on archived events) and drops it out of
   the active Events list / dashboard. Also cancels any still-queued automated
   emails/SMS so nothing already in the outbox fires. */
export async function archiveEvent(eventId: string) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  await requireTier(supabase, ["master_admin", "admin", "salesperson"]);
  await archiveEventRecord(supabase, eventId, await actorName(supabase));

  revalidatePath(`/events/${eventId}`);
  revalidatePath("/events");
  redirect("/events");
}

export async function unarchiveEvent(eventId: string) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  await requireTier(supabase, ["master_admin", "admin", "salesperson"]);
  await unarchiveEventRecord(supabase, eventId, await actorName(supabase));

  revalidatePath(`/events/${eventId}`);
  revalidatePath("/events");
}

export async function addEventClient(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const clientId = clean(formData.get("client_id"));
  if (!clientId) return;
  const { error } = await createAdminClient().rpc("mcp_add_event_client", {
    p_event_id: eventId,
    p_client_id: clientId,
    p_role: clean(formData.get("role")) ?? "Client",
  });
  if (error) {
    if (/mcp_add_event_client|schema cache|could not find/i.test(error.message)) {
      throw new Error("Adding a client needs migration 00221. Nothing was added.");
    }
    throw new Error(error.message);
  }
  await autoNameEvent(supabase, eventId);
  revalidatePath(`/events/${eventId}`);
}

export async function createClientAndAttach(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const firstName = clean(formData.get("first_name"));
  if (!firstName) return;
  // dedupe by email — reuse an existing client instead of creating a twin
  const found = await findOrCreateClient(supabase, {
    first_name: firstName,
    last_name: clean(formData.get("last_name")) ?? "",
    cell_phone: clean(formData.get("cell_phone")),
    email: clean(formData.get("email")),
  });

  const { error } = await createAdminClient().rpc("mcp_add_event_client", {
    p_event_id: eventId,
    p_client_id: found.id,
    p_role: clean(formData.get("role")) ?? "Client",
  });
  if (error) {
    if (/mcp_add_event_client|schema cache|could not find/i.test(error.message)) {
      throw new Error("Adding a client needs migration 00221. Nothing was added.");
    }
    throw new Error(error.message);
  }
  await autoNameEvent(supabase, eventId);
  revalidatePath(`/events/${eventId}`);
}

export async function removeEventClient(eventId: string, eventClientId: string) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const admin = createAdminClient();
  const { error } = await admin.rpc("mcp_remove_event_client", {
    p_event_id: eventId,
    p_event_client_id: eventClientId,
  });
  if (error) {
    if (/mcp_remove_event_client|schema cache|could not find/i.test(error.message)) {
      throw new Error("Removing a client needs migration 00220. Nothing was deleted.");
    }
    throw new Error(error.message);
  }
  revalidatePath(`/events/${eventId}`);
}

export async function setPrimaryEventClient(eventId: string, eventClientId: string) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const { error } = await createAdminClient().rpc("mcp_set_primary_client", {
    p_event_id: eventId,
    p_event_client_id: eventClientId,
  });
  if (error) {
    if (/mcp_set_primary_client|schema cache|could not find/i.test(error.message)) {
      throw new Error("Choosing the primary client needs migration 00221. Nothing was changed.");
    }
    throw new Error(error.message);
  }
  revalidatePath(`/events/${eventId}`);
}

export async function toggleContractHolder(eventId: string, eventClientId: string, value: boolean) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const { error } = await createAdminClient().rpc("mcp_toggle_contract_holder", {
    p_event_id: eventId,
    p_event_client_id: eventClientId,
    p_value: value,
  });
  if (error) {
    if (/mcp_toggle_contract_holder|schema cache|could not find/i.test(error.message)) {
      throw new Error("Updating the contract holder needs migration 00221. Nothing was changed.");
    }
    throw new Error(error.message);
  }
  revalidatePath(`/events/${eventId}`);
}

/** "Invite to XOS": onboard this event's client to the planning portal — creates
    their login if needed and emails the editable Client Invite template with a
    set/reset-password link. */
export async function inviteEventClientToXos(eventId: string, clientId: string): Promise<{ ok: boolean; error?: string }> {
  const supabase = await createClient();
  await requireModule("events", "edit", { mode: "throw", supabase });
  await officeOnly();
  const { data: c } = await supabase.from("clients").select("email, first_name").eq("id", clientId).maybeSingle();
  if (!c?.email) return { ok: false, error: "Add an email to this client first." };
  const res = await inviteClientToXos({ clientId, eventId, email: c.email, name: c.first_name });
  if (res.ok) revalidatePath(`/events/${eventId}`);
  return res;
}

export async function addClientNote(eventId: string, clientId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const body = clean(formData.get("body"));
  if (!body) return;
  const { error } = await supabase.from("client_notes").insert({
    client_id: clientId,
    body,
    author_name: await actorName(supabase),
  });
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
  revalidatePath(`/clients/${clientId}`);
}

export async function addEventAddon(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const addonId = clean(formData.get("addon_id"));
  if (!addonId) return;
  // only store an override when the price actually differs from the catalog default
  let priceOverride: number | null = null;
  if (clean(formData.get("price_override"))) {
    const entered = num(formData.get("price_override"));
    const { data: addon } = await supabase.from("addons").select("default_price").eq("id", addonId).single();
    if (!addon || Number(addon.default_price) !== entered) priceOverride = entered;
  }
  const { error } = await supabase.from("event_addons").insert({
    event_id: eventId,
    addon_id: addonId,
    quantity: Math.max(1, Math.round(num(formData.get("quantity")) || 1)),
    price_override: priceOverride,
  });
  if (error) throw new Error(error.message);
  await assignAddonEquipment(supabase, eventId, addonId);
  await assignAddonSections(eventId, addonId);
  revalidatePath(`/events/${eventId}`);
}

/** This event's wording for its package (blank / unchanged = the catalog description). */
export async function updateEventPackageDescription(eventId: string, baseDescription: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const text = (formData.get("description") ?? "").toString().replace(/\r\n/g, "\n").trim();
  const override = text && text !== baseDescription.replace(/\r\n/g, "\n").trim() ? text : null;
  const { error } = await supabase.from("events").update({ package_description_override: override }).eq("id", eventId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

/** Edit an add-on already on the event: quantity, this event's price, and its wording. */
export async function updateEventAddon(
  eventId: string,
  eventAddonId: string,
  base: { price: number; description: string },
  formData: FormData
) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const update: Record<string, unknown> = {
    quantity: Math.max(1, Math.round(num(formData.get("quantity")) || 1)),
  };
  // price: blank or the locked/catalog price → no override
  const priceRaw = clean(formData.get("price"));
  const price = priceRaw != null ? num(formData.get("price")) : null;
  update.price_override = price != null && price !== base.price ? price : null;
  // wording: blank or unchanged → back to the catalog description
  const text = (formData.get("description") ?? "").toString().replace(/\r\n/g, "\n").trim();
  update.description_override = text && text !== base.description.replace(/\r\n/g, "\n").trim() ? text : null;
  const { error } = await supabase.from("event_addons").update(update).eq("id", eventAddonId).eq("event_id", eventId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function removeEventAddon(eventId: string, eventAddonId: string) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const { error } = await supabase.from("event_addons").delete().eq("id", eventAddonId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function addExpense(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  let categoryId = clean(formData.get("category_id"));
  const newCategory = clean(formData.get("new_category"));
  if (newCategory) {
    const { data: cat, error: catError } = await supabase
      .from("expense_categories")
      .upsert({ name: newCategory }, { onConflict: "name" })
      .select("id")
      .single();
    if (catError) throw new Error(catError.message);
    categoryId = cat.id;
  }
  const { error } = await supabase.from("expenses").insert({
    event_id: eventId,
    category_id: categoryId,
    payee: clean(formData.get("payee")),
    payment_method: clean(formData.get("payment_method")),
    description: clean(formData.get("description")),
    amount: num(formData.get("amount")),
    expense_date: clean(formData.get("expense_date")) ?? undefined,
  });
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function deleteExpense(eventId: string, expenseId: string) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const { error } = await supabase.from("expenses").delete().eq("id", expenseId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function addTrip(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  let vehicleId: string | null = null;
  const vehicleName = clean(formData.get("vehicle"));
  if (vehicleName) {
    const { data: v, error: vError } = await supabase
      .from("vehicles")
      .upsert({ name: vehicleName }, { onConflict: "name" })
      .select("id")
      .single();
    if (vError) throw new Error(vError.message);
    vehicleId = v.id;
  }
  const { error } = await supabase.from("event_trips").insert({
    event_id: eventId,
    vehicle_id: vehicleId,
    trip_date: clean(formData.get("trip_date")) ?? undefined,
    miles: num(formData.get("miles")),
    notes: clean(formData.get("notes")),
  });
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function deleteTrip(eventId: string, tripId: string) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const { error } = await supabase.from("event_trips").delete().eq("id", tripId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function addEventNote(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await assignedOrOffice(eventId);
  const supabase = await createClient();
  const body = clean(formData.get("body"));
  if (!body) return;
  const { error } = await supabase.from("event_notes").insert({
    event_id: eventId,
    body,
    kind: "internal",
    author_name: await actorName(supabase),
  });
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function addContractNote(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const body = clean(formData.get("body"));
  if (!body) return;
  const { error } = await supabase.from("event_notes").insert({
    event_id: eventId,
    body,
    kind: "contract",
    author_name: await actorName(supabase),
  });
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function updateEventNote(eventId: string, noteId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  const supabase = await createClient();
  const body = clean(formData.get("body"));
  if (!body) return;
  const { error } = await supabase
    .from("event_notes")
    .update({ body })
    .eq("id", noteId)
    .eq("event_id", eventId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function deleteEventNote(eventId: string, noteId: string) {
  await requireModule("events", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { error } = await supabase
    .from("event_notes")
    .delete()
    .eq("id", noteId)
    .eq("event_id", eventId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function updateEventDetails(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const patch: Record<string, unknown> = {
    name: clean(formData.get("name")) ?? "",
    event_type_id: clean(formData.get("event_type_id")),
    event_date: clean(formData.get("event_date")),
    setup_time: clean(formData.get("setup_time")),
    start_time: clean(formData.get("start_time")),
    end_time: clean(formData.get("end_time")),
    guest_count: formData.get("guest_count") ? num(formData.get("guest_count")) : null,
  };
  // Overview "Edit details" drawer also sets venue; classic Details form omits venue_id.
  if (formData.has("venue_id")) {
    const venueId = clean(formData.get("venue_id"));
    const { data: current, error: curErr } = await supabase
      .from("events")
      .select("venue_id")
      .eq("id", eventId)
      .maybeSingle();
    if (curErr) throw new Error(curErr.message);
    if ((current?.venue_id ?? null) !== venueId) {
      patch.venue_id = venueId;
      // A room belongs to its venue (same reset as updateEventVenue).
      patch.venue_room_id = null;
    }
  }
  const { error } = await supabase.from("events").update(patch).eq("id", eventId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
  revalidatePath("/events");
  revalidatePath("/");
}

export async function updateEventVenue(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  let venueId = clean(formData.get("venue_id"));

  // "Create New Venue" from Google → make the venue, then attach it
  const nv = parseJson<{
    name?: string;
    address?: string | null;
    city?: string | null;
    state?: string | null;
    zip?: string | null;
    lat?: number | null;
    lng?: number | null;
    place_id?: string | null;
  } | null>(formData.get("new_venue_json"), null);
  if (!venueId && nv?.name) {
    const { data: v, error: vErr } = await supabase
      .from("venues")
      .insert({
        name: nv.name,
        address: nv.address ?? null,
        city: nv.city ?? null,
        state: nv.state ?? null,
        zip: nv.zip ?? null,
        lat: nv.lat ?? null,
        lng: nv.lng ?? null,
        google_place_id: nv.place_id ?? null,
      })
      .select("id")
      .single();
    if (vErr) throw new Error(vErr.message);
    venueId = v.id;
  }

  const { error } = await supabase
    .from("events")
    .update({ venue_id: venueId, venue_room_id: clean(formData.get("venue_room_id")) })
    .eq("id", eventId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
  revalidatePath("/events");
}

export async function updateEventLinks(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const { selectEventRow } = await import("@/lib/eventSource");
  const { data: event } = await selectEventRow<{ custom_fields?: Record<string, string> | null }>(
    supabase,
    eventId,
    "custom_fields",
  );
  const cf = { ...((event?.custom_fields as Record<string, string>) ?? {}) };
  cf.vibo_link = clean(formData.get("vibo_link")) ?? "";
  cf.gdrive_timeline = clean(formData.get("gdrive_timeline")) ?? "";
  cf.gdrive_folder = clean(formData.get("gdrive_folder")) ?? "";
  cf.photobooth_gallery = clean(formData.get("photobooth_gallery")) ?? "";
  // UPDATE of revoked columns is fine without SELECT; do not .select() secrets back.
  const { error } = await supabase.from("events").update({ custom_fields: cf }).eq("id", eventId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

/** Assign / switch the XOS Planner template for an event. Picking a template
    RE-SEEDS the planner from it (clears the event's current planner sections). */
export async function setEventPlanningTemplate(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const templateId = clean(formData.get("planning_template_id"));
  const supabase = await createClient();
  if (!templateId) {
    await supabase.from("events").update({ planning_template_id: null }).eq("id", eventId);
  } else {
    await reseedEventPlanning(eventId, templateId);
  }
  revalidatePath(`/events/${eventId}`);
}

/** Event page v2: pick XOS Planner or Vibo as the planning source for this event.
    Does not seed or clear planner rows. Null clears the override (derive again). */
export async function setEventPlanningSource(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const raw = clean(formData.get("planning_source"));
  const value = raw === "xos" || raw === "vibo" ? raw : null;
  const supabase = await createClient();
  const { error } = await supabase.from("events").update({ planning_source: value }).eq("id", eventId);
  if (error) {
    // Column missing until migration 00265 is applied.
    if (/planning_source|PGRST204|42703/i.test(error.message) || error.code === "PGRST204" || error.code === "42703") {
      throw new Error("One-time setup needed: apply migration 00265_planning_source.sql, then try again.");
    }
    throw new Error(error.message);
  }
  revalidatePath(`/events/${eventId}`);
}

export async function updateEventFinancials(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  // Package changes belong on Change Package. Edit Fees may still submit the
  // current package_id (hidden) so we never treat a pre-filled override as a
  // new custom price when the package id itself did not change via this form.
  const overrideSubmitted = clean(formData.get("package_price_override")) != null;
  const overtimeHourlyRaw = clean(formData.get("overtime_hourly"));
  const nn = (name: string) => Math.max(0, num(formData.get(name)));
  const { data: current } = await supabase.from("events").select("package_id").eq("id", eventId).maybeSingle();
  const submittedPackageId = clean(formData.get("package_id")) ?? current?.package_id ?? null;
  await updateEventFinancialsRecord(supabase, eventId, {
    packageId: submittedPackageId,
    packagePriceOverride: overrideSubmitted ? nn("package_price_override") : null,
    overrideSubmitted,
    deposit: nn("deposit_value"),
    overtime: nn("overtime_fee"),
    travel: nn("travel_fee"),
    discount1: nn("discount1_amount"),
    discount2: nn("discount2_amount"),
    overtimeHourlyProvided: true,
    overtimeHourly: overtimeHourlyRaw != null ? nn("overtime_hourly") : null,
  });
  revalidateMoney(eventId);
}

/** Preview old vs new package pricing + removable defaults for the Change Package dialog. */
export async function previewEventPackageChange(eventId: string, newPackageId: string) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  return previewPackageChange(supabase, eventId, newPackageId);
}

/** Confirmed Change Package from the Package & Add-Ons card. */
export async function changeEventPackageAction(
  eventId: string,
  input: {
    newPackageId: string;
    customPrice?: number | null;
    removeEventAddonIds: string[];
    removeEventEquipmentIds: string[];
  },
): Promise<
  | { ok: true; agreementNotice: boolean; agreementLabels: string[]; message: string }
  | { ok: false; error: string }
> {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  try {
    const result = await changeEventPackage(supabase, {
      eventId,
      newPackageId: input.newPackageId,
      customPrice: input.customPrice ?? null,
      removeEventAddonIds: input.removeEventAddonIds,
      removeEventEquipmentIds: input.removeEventEquipmentIds,
      actor: await actorName(supabase),
    });
    revalidateMoney(eventId);
    const message = result.hasSignedOrSentAgreement
      ? `Package changed to ${result.newPackageName}. A new Booking Agreement or addendum must be generated and sent — signed documents were not changed.`
      : `Package changed to ${result.newPackageName}.`;
    return {
      ok: true,
      agreementNotice: result.hasSignedOrSentAgreement,
      agreementLabels: result.agreementLabels,
      message,
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not change the package." };
  }
}

export async function updateBookingInfo(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const { data: before } = await supabase.from("events").select("status_id").eq("id", eventId).maybeSingle();
  const statusId = clean(formData.get("status_id"));
  const { error } = await supabase
    .from("events")
    .update({
      status_id: statusId,
      inquiry_source_id: clean(formData.get("inquiry_source_id")),
      salesperson_id: clean(formData.get("salesperson_id")),
      point_of_contact_employee_id: clean(formData.get("point_of_contact_employee_id")),
    })
    .eq("id", eventId);
  if (error) throw new Error(error.message);
  if (statusId && statusId !== before?.status_id) {
    await runAutomations(supabase, eventId, "status_changed", { statusId });
  }
  revalidatePath(`/events/${eventId}`);
  revalidatePath("/events");
  revalidatePath("/");
}

export async function updateBookingDates(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const { error } = await supabase
    .from("events")
    .update({
      initial_contact_date: clean(formData.get("initial_contact_date")),
      contract_sent_date: clean(formData.get("contract_sent_date")),
      contract_due_date: clean(formData.get("contract_due_date")),
      booked_date: clean(formData.get("booked_date")),
    })
    .eq("id", eventId);
  if (error) throw new Error(error.message);

  // custom date fields arrive as custom_<definitionId>. One delete and one
  // upsert, not a round trip per field.
  const clearIds: string[] = [];
  const upserts: { event_id: string; definition_id: string; value: string }[] = [];
  for (const [key, raw] of formData.entries()) {
    if (!key.startsWith("custom_")) continue;
    const definitionId = key.slice(7);
    if (!definitionId) continue;
    const value = (raw ?? "").toString().trim();
    if (value === "") clearIds.push(definitionId);
    else upserts.push({ event_id: eventId, definition_id: definitionId, value });
  }
  if (clearIds.length) {
    const { error: delErr } = await supabase
      .from("event_custom_dates")
      .delete()
      .eq("event_id", eventId)
      .in("definition_id", clearIds);
    if (delErr) throw new Error(delErr.message);
  }
  if (upserts.length) {
    const { error: upErr } = await supabase
      .from("event_custom_dates")
      .upsert(upserts, { onConflict: "event_id,definition_id" });
    if (upErr) throw new Error(upErr.message);
  }
  revalidatePath(`/events/${eventId}`);
  revalidatePath("/events");
  revalidatePath("/");
}

export async function addCustomDateField(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const name = clean(formData.get("name"));
  if (!name) return;
  const { error } = await supabase.from("custom_date_definitions").insert({ name });
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}
