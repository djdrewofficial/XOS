import type { SupabaseClient } from "@supabase/supabase-js";
import { splitEventMoney, type EventMoneySplit } from "./eventMoney";
import { loadPayerResolveContext } from "./loadContext";
import type { Payer, PayerSource, ResolveContext } from "./types";

const num = (v: unknown): number => (typeof v === "number" ? v : v ? Number(v) : 0) || 0;

export type PayerAddonLine = {
  id: string;
  addonId: string;
  quantity: number;
  unit: number;
  amount: number;
  descriptionOverride: string | null;
  payer: Payer;
};

export type PayerPaymentRow = {
  id: string;
  amount: number;
  status: string | null;
  paid_at: string | null;
  method: string | null;
  reason: string | null;
  scheduled_payment_id: string | null;
  payer: Payer;
};

export type EventPayerMoney = {
  ctx: ResolveContext;
  split: EventMoneySplit;
  packageAmount: number;
  packagePayer: Payer;
  travelFee: number;
  overtimeFee: number;
  setupFee: number;
  feesPayer: Payer;
  discountAmount: number;
  addons: PayerAddonLine[];
  /** Non-deleted payments, any status, with their effective payer. */
  payments: PayerPaymentRow[];
};

/** Load an event's lines + payments and split them client / venue. Null when the flag is off or the event is missing.
    Call with a service-role client (or office staff): it reads payer columns and rules. */
export async function loadEventPayerMoney(sb: SupabaseClient, eventId: string): Promise<EventPayerMoney | null> {
  const { enabled, ctx } = await loadPayerResolveContext(sb, eventId);
  if (!enabled || !ctx) return null;

  const [evRes, addonRes, payRes] = await Promise.all([
    sb
      .from("events")
      .select(
        "id, package_id, package_price_override, package_price_locked, package_payer, package_payer_source, package_billing_partner_id, " +
          "fees_payer, fees_payer_source, fees_billing_partner_id, overtime_fee, travel_fee, discount1_amount, discount2_amount, " +
          "package:packages(default_price), venue:venues(setup_fee)",
      )
      .eq("id", eventId)
      .maybeSingle(),
    sb
      .from("event_addons")
      .select("id, addon_id, quantity, price_override, price_locked, description_override, payer, payer_source, billing_partner_id, addon:addons(default_price)")
      .eq("event_id", eventId)
      .order("id"),
    sb
      .from("payments")
      .select("id, amount, status, paid_at, method, reason, scheduled_payment_id, payer, billing_partner_id")
      .eq("event_id", eventId)
      .is("deleted_at", null)
      .order("paid_at", { ascending: true }),
  ]);
  if (evRes.error) throw new Error(evRes.error.message);
  if (addonRes.error) throw new Error(addonRes.error.message);
  if (payRes.error) throw new Error(payRes.error.message);
  const ev = evRes.data as unknown as Record<string, unknown> | null;
  if (!ev) return null;

  const one = <T,>(v: unknown): T | null => (Array.isArray(v) ? ((v[0] as T) ?? null) : ((v as T) ?? null));
  const pkg = one<{ default_price?: number | null }>(ev.package);
  const venue = one<{ setup_fee?: number | null }>(ev.venue);
  // ?? (not ||) so a $0 comp override sticks. Mirrors eventTotal / feeSummary.
  const packageAmount = num(ev.package_price_override ?? ev.package_price_locked ?? pkg?.default_price ?? 0);
  const travelFee = num(ev.travel_fee);
  const overtimeFee = num(ev.overtime_fee);
  const setupFee = num(venue?.setup_fee);
  const discountAmount = num(ev.discount1_amount) + num(ev.discount2_amount);

  type AddonRow = {
    id: string;
    addon_id: string;
    quantity: number | null;
    price_override: number | null;
    price_locked: number | null;
    description_override: string | null;
    payer: Payer | null;
    payer_source: PayerSource | null;
    billing_partner_id: string | null;
    addon: unknown;
  };
  const addonRows = (addonRes.data ?? []) as unknown as AddonRow[];
  const addonCalc = addonRows.map((a) => {
    const unit = num(a.price_override ?? a.price_locked ?? one<{ default_price?: number | null }>(a.addon)?.default_price ?? 0);
    const quantity = a.quantity ?? 1;
    return { row: a, unit, quantity, amount: unit * quantity };
  });

  type PayRow = {
    id: string;
    amount: number;
    status: string | null;
    paid_at: string | null;
    method: string | null;
    reason: string | null;
    scheduled_payment_id: string | null;
    payer: Payer | null;
    billing_partner_id: string | null;
  };
  const payRows = (payRes.data ?? []) as unknown as PayRow[];

  const split = splitEventMoney({
    ctx,
    lines: [
      {
        key: "package",
        kind: "package",
        itemId: (ev.package_id as string | null) ?? null,
        amount: packageAmount,
        storedPayer: (ev.package_payer as Payer | null) ?? null,
        payerSource: (ev.package_payer_source as PayerSource | null) ?? null,
        billingPartnerId: (ev.package_billing_partner_id as string | null) ?? null,
      },
      {
        key: "fees",
        kind: "fees",
        itemId: null,
        amount: travelFee + overtimeFee + setupFee,
        storedPayer: (ev.fees_payer as Payer | null) ?? null,
        payerSource: (ev.fees_payer_source as PayerSource | null) ?? null,
        billingPartnerId: (ev.fees_billing_partner_id as string | null) ?? null,
      },
      ...addonCalc.map((a) => ({
        key: `addon:${a.row.id}`,
        kind: "addon" as const,
        itemId: a.row.addon_id,
        amount: a.amount,
        storedPayer: a.row.payer,
        payerSource: a.row.payer_source,
        billingPartnerId: a.row.billing_partner_id,
      })),
    ],
    discountAmount,
    payments: payRows.map((p) => ({
      key: p.id,
      amount: num(p.amount),
      status: p.status,
      storedPayer: p.payer,
      method: p.method,
      billingPartnerId: p.billing_partner_id,
    })),
  });

  return {
    ctx,
    split,
    packageAmount,
    packagePayer: split.linePayers.get("package") ?? "client",
    travelFee,
    overtimeFee,
    setupFee,
    feesPayer: split.linePayers.get("fees") ?? "client",
    discountAmount,
    addons: addonCalc.map((a) => ({
      id: a.row.id,
      addonId: a.row.addon_id,
      quantity: a.quantity,
      unit: a.unit,
      amount: a.amount,
      descriptionOverride: a.row.description_override,
      payer: split.linePayers.get(`addon:${a.row.id}`) ?? "client",
    })),
    payments: payRows.map((p) => ({
      id: p.id,
      amount: num(p.amount),
      status: p.status,
      paid_at: p.paid_at,
      method: p.method,
      reason: p.reason,
      scheduled_payment_id: p.scheduled_payment_id,
      payer: split.paymentPayers.get(p.id) ?? "client",
    })),
  };
}
