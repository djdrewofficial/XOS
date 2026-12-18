import type { SupabaseClient } from "@supabase/supabase-js";
import { splitSchedule } from "@/lib/scheduleLock";
import { eventTotal, type XEvent } from "@/lib/types";
import { companyLocalDate, DEFAULT_COMPANY_TZ, loadCompanyTodayYmd } from "@/lib/companyTimezone";
import { loadPayerModelFlag } from "@/lib/payer/loadContext";
import { loadEventPayerMoney } from "@/lib/payer/eventMoneyServer";
import { clientMayPayOnline, eventDateIsPast } from "@/lib/payer/visibility";

/* What a public pay page (and the create-order endpoint) needs: the event
   behind a pay_token and what's owed. Total math mirrors the event page:
   eventTotal (package + fees − discounts) + add-ons + venue setup fee. */

export type PaySettings = {
  onlinePayEnabled: boolean;
  paypalEnabled: boolean;
  paypalFeePct: number;
  zelleEnabled: boolean;
  zelleDisplayName: string;
  zelleHandle: string | null;
  zelleMemo: string;
  welcomeHeading: string;
  welcomeBody: string; // HTML, may contain merge tags
  confetti: boolean;
};

export type PayInstallment = {
  id: string;
  seq: number;
  label: string | null;
  dueDate: string | null;
  amount: number;
  paid: boolean; // an approved payment is linked to this scheduled payment
};

export type PayInfo = {
  eventId: string;
  eventName: string | null;
  eventDate: string | null;
  firstName: string | null;
  lastName: string | null;
  clientEmail: string | null;
  total: number;
  priced: boolean; // total > 0 — distinguishes "nothing owed" from "not priced yet"
  paid: number;
  balance: number;
  suggested: number; // prefill: the next uncovered scheduled payment, capped at balance
  installments: PayInstallment[]; // the event's payment schedule, with paid flags
  settings: PaySettings;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Adds the PayPal surcharge for a displayed/charged amount. */
export function withFee(base: number, feePct: number): number {
  return round2(base * (1 + feePct / 100));
}

/** Venue-paid event (Villa Toscana / Booked EV) behind this pay token — the client
    pays the venue, never us, and must never see our numbers. */
export async function payTokenFinancialsHidden(supabase: SupabaseClient, token: string): Promise<boolean> {
  // pay_token is revoked from authenticated after 00269; public pay pages use admin.
  const { createAdminClient } = await import("@/lib/supabase/admin");
  const admin = createAdminClient();
  const { data: event } = await admin.from("events").select("id").eq("pay_token", token).maybeSingle();
  if (!event) return false;
  const { data } = await supabase.rpc("event_financials_hidden", { p_event_id: event.id });
  return data === true;
}

/** Event behind this pay token is dated before today (company timezone), so
    loadPayInfo refused it — pages say online pay is closed, not "invalid link". */
export async function payTokenEventPast(supabase: SupabaseClient, token: string): Promise<boolean> {
  const { createAdminClient } = await import("@/lib/supabase/admin");
  const admin = createAdminClient();
  const { data: event } = await admin.from("events").select("event_date").eq("pay_token", token).maybeSingle();
  const eventDate = (event?.event_date as string | null) ?? null;
  if (!eventDate) return false;
  return eventDateIsPast(eventDate, await loadCompanyTodayYmd(supabase));
}

/** Null for an unknown token, a past event date, AND for a venue-paid event — so the pay/welcome pages
    and every pay API (PayPal create/capture, Zelle claim) refuse those events.
    With payer_model_enabled a venue-paid event stays open while the couple owes
    their own lines, and every number is the couple's side only. */
export async function loadPayInfo(supabase: SupabaseClient, token: string): Promise<PayInfo | null> {
  // Filter/select on pay_token requires service role after 00269 column revokes.
  const { createAdminClient } = await import("@/lib/supabase/admin");
  const admin = createAdminClient();
  const { data: event } = await admin
    .from("events")
    .select(
      "*, client:clients(first_name, last_name, email), package:packages(default_price), venue:venues(setup_fee)"
    )
    .eq("pay_token", token)
    .maybeSingle();
  if (!event) return null;
  const [{ data: hidden }, payerModelEnabled, { data: company }] = await Promise.all([
    supabase.rpc("event_financials_hidden", { p_event_id: event.id }),
    loadPayerModelFlag(supabase),
    supabase.from("company_settings").select("timezone").eq("id", true).maybeSingle(),
  ]);
  const tz = (company?.timezone as string | null) || DEFAULT_COMPANY_TZ;
  const todayYmd = companyLocalDate(tz);
  const past = eventDateIsPast((event.event_date as string | null) ?? null, todayYmd);
  // Past events never open for online pay (staff can still record payments in-app).
  if (past) return null;
  const legacyHidden = hidden === true;
  if (legacyHidden && !payerModelEnabled) return null;
  const byPayer = payerModelEnabled ? await loadEventPayerMoney(supabase, event.id) : null;
  if (legacyHidden && !byPayer) return null;
  if (
    byPayer &&
    !clientMayPayOnline({
      payerModelEnabled: true,
      legacyHidden,
      clientBalance: byPayer.split.clientBalance,
      eventDatePast: past,
    })
  ) {
    return null;
  }

  const [{ data: addons }, { data: payments }, { data: scheduled }, { data: pset }, { data: jset }] =
    await Promise.all([
      supabase
        .from("event_addons")
        .select("quantity, price_override, price_locked, addon:addons(default_price)")
        .eq("event_id", event.id),
      // only confirmed (approved) payments reduce the balance — a pending Zelle
      // claim is recorded but must not lower what the client still owes
      supabase.from("payments").select("amount, scheduled_payment_id").eq("event_id", event.id).eq("status", "approved").is("deleted_at", null),
      supabase.from("scheduled_payments").select("id, seq, amount, due_date, label").eq("event_id", event.id).order("seq"),
      supabase.from("payment_settings").select("*").eq("id", true).maybeSingle(),
      supabase.from("journey_settings").select("*").eq("id", true).maybeSingle(),
    ]);

  const addonsTotal = (addons ?? []).reduce((s, a) => {
    const unit = a.price_override ?? a.price_locked ?? (a.addon as { default_price?: number } | null)?.default_price ?? 0;
    return s + Number(a.quantity) * Number(unit);
  }, 0);
  const venueSetup = Number((event.venue as { setup_fee?: number } | null)?.setup_fee ?? 0);

  const total = byPayer ? byPayer.split.clientCharges : eventTotal(event as unknown as XEvent) + addonsTotal + venueSetup;
  const paid = byPayer ? byPayer.split.clientPaid : (payments ?? []).reduce((s, p) => s + Number(p.amount), 0);
  const balance = Math.max(0, total - paid);

  // Payer model: only the couple's schedule rows and payments. Untagged rows on a
  // venue-paid event are the venue's until someone tags them.
  let schedSource = scheduled ?? [];
  if (byPayer) {
    const { data: tagged } = await supabase.from("scheduled_payments").select("id, payer").eq("event_id", event.id);
    const payerOf = new Map((tagged ?? []).map((t) => [t.id as string, (t.payer as string | null) ?? null]));
    schedSource = schedSource.filter((s) => (payerOf.get(s.id as string) ?? (legacyHidden ? "venue" : "client")) === "client");
  }
  const refSource = byPayer
    ? byPayer.payments.filter((p) => p.payer === "client" && p.status === "approved")
    : (payments ?? []);

  const schedRows = schedSource.map((s) => ({
    id: s.id as string,
    seq: Number(s.seq ?? 0),
    amount: Number(s.amount ?? 0),
    due_date: (s.due_date as string) ?? null,
    label: (s.label as string) ?? null,
  }));
  const approvedRefs = refSource.map((p) => ({
    amount: Number(p.amount ?? 0),
    scheduled_payment_id: (p.scheduled_payment_id as string | null) ?? null,
  }));
  // Net actual approved payment amounts (including unlinked) against the schedule.
  const { locked, open } = splitSchedule(schedRows, approvedRefs, "seq");
  const lockedIds = new Set(locked.map((r) => r.id));
  const nextSched = open[0] ?? null;
  const suggested = Math.min(balance, Number(nextSched?.amount ?? balance)) || balance;

  const installments: PayInstallment[] = schedRows.map((s) => ({
    id: s.id,
    seq: s.seq,
    label: s.label,
    dueDate: s.due_date,
    amount: round2(s.amount),
    paid: lockedIds.has(s.id),
  }));

  const client = event.client as { first_name?: string; last_name?: string; email?: string } | null;
  const ps = (pset ?? {}) as Record<string, unknown>;
  const js = (jset ?? {}) as Record<string, unknown>;
  const settings: PaySettings = {
    onlinePayEnabled: ps.online_pay_enabled !== false,
    paypalEnabled: ps.paypal_pay_enabled !== false,
    paypalFeePct: Number(ps.paypal_fee_pct ?? 4),
    zelleEnabled: ps.zelle_pay_enabled !== false,
    zelleDisplayName: (ps.zelle_display_name as string) ?? "Xpress Entertainment",
    zelleHandle: (ps.zelle_handle as string) ?? null,
    zelleMemo: (ps.zelle_memo as string) ?? "Include your event date in the memo",
    welcomeHeading: (js.welcome_heading as string) ?? "Welcome to the Xpress Entertainment family! 🎉",
    welcomeBody: (js.welcome_body as string) ?? "",
    confetti: js.confetti !== false,
  };

  return {
    eventId: event.id as string,
    eventName: (event.name as string) ?? null,
    eventDate: (event.event_date as string) ?? null,
    firstName: client?.first_name ?? null,
    lastName: client?.last_name ?? null,
    clientEmail: client?.email ?? null,
    total: round2(total),
    priced: round2(total) > 0,
    paid: round2(paid),
    balance: round2(balance),
    suggested: round2(suggested),
    installments,
    settings,
  };
}
