import type { SupabaseClient } from "@supabase/supabase-js";
import { splitSchedule } from "@/lib/scheduleLock";
import { eventTotal, type XEvent } from "@/lib/types";
import { readPayerModelFlag } from "@/lib/payer/flag";
import { clientMoneySplit } from "@/lib/payer/listMoney";
import { clientMayPayOnline } from "@/lib/payer/visibility";
import type { Payer } from "@/lib/payer/types";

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
const num = (v: unknown): number => (typeof v === "number" ? v : v ? Number(v) : 0) || 0;

/** Adds the PayPal surcharge for a displayed/charged amount. */
export function withFee(base: number, feePct: number): number {
  return round2(base * (1 + feePct / 100));
}

/** Venue-paid event (Villa Toscana / Booked EV) behind this pay token — the client
    pays the venue, never us, and must never see our numbers. */
export async function payTokenFinancialsHidden(supabase: SupabaseClient, token: string): Promise<boolean> {
  const { data: event } = await supabase.from("events").select("id").eq("pay_token", token).maybeSingle();
  if (!event) return false;
  const { data } = await supabase.rpc("event_financials_hidden", { p_event_id: event.id });
  return data === true;
}

/** Null for an unknown token AND for a venue-paid event — so the pay/welcome pages
    and every pay API (PayPal create/capture, Zelle claim) refuse those events.
    When payer_model_enabled, allows the event if the couple still owes (client balance > 0). */
export async function loadPayInfo(supabase: SupabaseClient, token: string): Promise<PayInfo | null> {
  const { data: event } = await supabase
    .from("events")
    .select(
      "*, client:clients(first_name, last_name, email), package:packages(default_price), venue:venues(setup_fee)"
    )
    .eq("pay_token", token)
    .maybeSingle();
  if (!event) return null;

  const [{ data: hidden }, flagRes] = await Promise.all([
    supabase.rpc("event_financials_hidden", { p_event_id: event.id }),
    supabase.from("company_settings").select("payer_model_enabled").eq("id", true).maybeSingle(),
  ]);
  const legacyHidden = hidden === true;
  const payerModelEnabled = readPayerModelFlag(flagRes.data, flagRes.error);

  const [{ data: addons }, { data: payments }, { data: scheduled }, { data: pset }, { data: jset }] =
    await Promise.all([
      supabase
        .from("event_addons")
        .select("quantity, price_override, price_locked, addon:addons(default_price)")
        .eq("event_id", event.id),
      // only confirmed (approved) payments reduce the balance — a pending Zelle
      // claim is recorded but must not lower what the client still owes
      supabase
        .from("payments")
        .select("amount, scheduled_payment_id, method")
        .eq("event_id", event.id)
        .eq("status", "approved")
        .is("deleted_at", null),
      supabase
        .from("scheduled_payments")
        .select("id, seq, amount, due_date, label")
        .eq("event_id", event.id)
        .order("seq"),
      supabase.from("payment_settings").select("*").eq("id", true).maybeSingle(),
      supabase.from("journey_settings").select("*").eq("id", true).maybeSingle(),
    ]);

  // Overlay payer columns via * selects when the model is on (keeps generated types green
  // before migration 00261 lands in the typegen).
  type PayerOverlay = { payer?: string | null; method?: string | null; amount?: number; scheduled_payment_id?: string | null; id?: string };
  let addonPayers: Array<Payer | null> = [];
  let paymentOverlays: PayerOverlay[] = [];
  let schedOverlays: PayerOverlay[] = [];
  if (payerModelEnabled) {
    const [{ data: aStar }, { data: pStar }, { data: sStar }] = await Promise.all([
      supabase.from("event_addons").select("*").eq("event_id", event.id),
      supabase
        .from("payments")
        .select("*")
        .eq("event_id", event.id)
        .eq("status", "approved")
        .is("deleted_at", null),
      supabase.from("scheduled_payments").select("*").eq("event_id", event.id).order("seq"),
    ]);
    addonPayers = (aStar ?? []).map((r) => ((r as PayerOverlay).payer as Payer | null | undefined) ?? null);
    paymentOverlays = (pStar ?? []) as PayerOverlay[];
    schedOverlays = (sStar ?? []) as PayerOverlay[];
  }

  const venueSetup = Number((event.venue as { setup_fee?: number } | null)?.setup_fee ?? 0);
  const travelFee = num(event.travel_fee);
  const overtimeFee = num(event.overtime_fee);
  const pkgPrice = num(
    event.package_price_override ??
      event.package_price_locked ??
      (event.package as { default_price?: number } | null)?.default_price ??
      0,
  );
  const discountAmount = num(event.discount1_amount) + num(event.discount2_amount);

  const addonRows = (addons ?? []).map((a, i) => {
    const unit =
      a.price_override ??
      a.price_locked ??
      (a.addon as { default_price?: number } | null)?.default_price ??
      0;
    return {
      amount: Number(a.quantity) * Number(unit),
      payer: addonPayers[i] ?? null,
    };
  });

  let total: number;
  let paid: number;
  let balance: number;

  if (payerModelEnabled) {
    const split = clientMoneySplit({
      packageAmount: pkgPrice,
      packagePayer: (event.package_payer as Payer | null | undefined) ?? null,
      feeAmount: travelFee + overtimeFee + venueSetup,
      feesPayer: (event.fees_payer as Payer | null | undefined) ?? null,
      discountAmount,
      addons: addonRows,
      payments: paymentOverlays.map((p) => ({
        amount: Number(p.amount ?? 0),
        payer: (p.payer as Payer | null | undefined) ?? null,
        method: p.method as string | null,
      })),
      legacyHidden,
    });
    if (
      !clientMayPayOnline({
        payerModelEnabled: true,
        legacyHidden,
        clientBalance: split.clientBalance,
      })
    ) {
      return null;
    }
    total = split.clientTotal;
    paid = split.clientPaid;
    balance = Math.max(0, split.clientBalance);
  } else {
    if (legacyHidden) return null;
    const addonsTotal = addonRows.reduce((s, a) => s + a.amount, 0);
    total = eventTotal(event as unknown as XEvent) + addonsTotal + venueSetup;
    paid = (payments ?? []).reduce((s, p) => s + Number(p.amount), 0);
    balance = Math.max(0, total - paid);
  }

  const clientPayments = payerModelEnabled
    ? paymentOverlays.filter((p) => {
        const payer =
          (p.payer as Payer | null | undefined) ??
          (legacyHidden && String(p.method ?? "").toLowerCase() === "check" ? "venue" : "client");
        return payer === "client";
      })
    : (payments ?? []);

  const schedAll = scheduled ?? [];
  const schedFiltered = payerModelEnabled
    ? schedOverlays.filter((s) => {
        const p = s.payer;
        return p == null || p === "client";
      })
    : schedAll;

  const schedRows = schedFiltered.map((s) => ({
    id: String((s as { id?: string }).id ?? ""),
    seq: Number((s as { seq?: number }).seq ?? 0),
    amount: Number((s as { amount?: number }).amount ?? 0),
    due_date: ((s as { due_date?: string | null }).due_date as string) ?? null,
    label: ((s as { label?: string | null }).label as string) ?? null,
  }));
  const approvedRefs = clientPayments.map((p) => ({
    amount: Number((p as { amount?: number }).amount ?? 0),
    scheduled_payment_id: ((p as { scheduled_payment_id?: string | null }).scheduled_payment_id as string | null) ?? null,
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
