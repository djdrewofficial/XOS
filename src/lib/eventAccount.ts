import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PlannerRole } from "@/lib/planning";
import { splitSchedule } from "@/lib/scheduleLock";
import { sanitizeEmailHtml } from "@/lib/sanitizeEmailHtml";
import { loadPayerModelFlag } from "@/lib/payer/loadContext";
import { loadEventPayerMoney } from "@/lib/payer/eventMoneyServer";
import { coupleVisibleLines, eventDateIsPast, shouldHideAllFinancials } from "@/lib/payer/visibility";
import { loadCompanyTodayYmd } from "@/lib/companyTimezone";
import type { Payer } from "@/lib/payer/types";

/* Client-facing "My Event" data for the planner: package + add-ons + financials
   (mirrors the mobile app's loadAccount price logic — override → locked → live
   default; pending payments excluded from balance) plus the emails and texts
   we've sent them. Server-only; read via the admin client after a role gate. */

const num = (v: unknown): number => (typeof v === "number" ? v : v ? Number(v) : 0) || 0;

export type AccountAddon = {
  name: string;
  detail: string | null;
  /** Null for a venue-paid line under the payer model (show includedBy instead). */
  price: number | null;
  qty: number;
  includedBy?: string | null;
  payer?: Payer;
};
export type AccountPayment = { id: string; amount: number; paidAt: string | null; method: string | null; reason: string | null; pending: boolean };
export type AccountSchedule = { id: string; label: string | null; dueDate: string | null; amount: number; seq: number; paid: boolean };

export type EventAccount = {
  financialsVisible: boolean;
  payToken: string | null;
  feePct: number;
  paypalEnabled: boolean;
  zelle: { displayName: string; handle: string | null; memo: string } | null;
  packageName: string | null;
  packageDescription: string | null;
  includedHours: number | null;
  /** Null when the package is venue-paid under the payer model. */
  packagePrice: number | null;
  packageIncludedBy?: string | null;
  addons: AccountAddon[];
  travelFee: number;
  overtimeFee: number;
  travelIncludedBy?: string | null;
  overtimeIncludedBy?: string | null;
  discounts: { label: string; amount: number }[];
  total: number;
  paid: number;
  balance: number;
  billingTerms: string | null;
  payments: AccountPayment[];
  schedule: AccountSchedule[];
};

export type SentEmail = { id: string; subject: string | null; to: string | null; status: string | null; sentAt: string | null; openedAt: string | null; bodyHtml: string | null };
export type SentText = { id: string; body: string | null; to: string | null; status: string | null; sentAt: string | null };

// Hide anything that didn't actually reach the client.
const failed = (s: string | null) => /fail|bounce|error|complain|undeliver|reject|spam|invalid/i.test(s ?? "");
// HighLevel tacks a "Sent via HighLevel" footer onto texts — not for the couple.
const stripHL = (b: string | null) => ((b ?? "").replace(/\(?\s*sent via highlevel\.?\s*\)?/gi, "").trim() || null);

export async function loadEventAccount(admin: SupabaseClient, eventId: string, role: PlannerRole): Promise<EventAccount | null> {
  const { data: ev } = await admin.from("events").select("*").eq("id", eventId).maybeSingle();
  if (!ev) return null;

  // one rule everywhere: per-event flag → venue-paid package / Booked EV status / type
  const [{ data: hiddenFlag }, payerModelEnabled, todayYmd] = await Promise.all([
    admin.rpc("event_financials_hidden", { p_event_id: eventId }),
    loadPayerModelFlag(admin),
    loadCompanyTodayYmd(admin),
  ]);
  const hidden = hiddenFlag === true;
  // Past events never offer online pay (same gate as loadPayInfo); balances still show.
  const payClosed = eventDateIsPast((ev.event_date as string | null) ?? null, todayYmd);
  if (payerModelEnabled) {
    const byPayer = await loadEventAccountByPayer(admin, ev as Record<string, unknown>, role, hidden, payClosed);
    if (byPayer) return byPayer;
  }
  // Staff always see; hosts never see money on a venue-paid event.
  const financialsVisible = role === "staff" || !hidden;

  const { data: eAddons } = await admin.from("event_addons").select("addon_id, quantity, price_override, price_locked, description_override").eq("event_id", eventId);
  const { data: pset } = financialsVisible ? await admin.from("payment_settings").select("*").eq("id", true).maybeSingle() : { data: null };
  const ps = (pset ?? {}) as Record<string, unknown>;
  const onlineOn = ps.online_pay_enabled !== false;
  const paypalEnabled = onlineOn && ps.paypal_pay_enabled !== false;
  const feePct = Number(ps.paypal_fee_pct ?? 4);
  const zelle = onlineOn && ps.zelle_pay_enabled !== false && ps.zelle_handle
    ? { displayName: (ps.zelle_display_name as string) ?? "Xpress Entertainment", handle: (ps.zelle_handle as string) ?? null, memo: (ps.zelle_memo as string) ?? "Include your event date in the memo" }
    : null;
  const pays = financialsVisible
    ? (await admin.from("payments").select("id, amount, status, paid_at, method, reason, scheduled_payment_id").eq("event_id", eventId).is("deleted_at", null).order("paid_at", { ascending: true })).data
    : null;
  const sched = financialsVisible
    ? (await admin.from("scheduled_payments").select("id, seq, due_date, amount, label").eq("event_id", eventId).order("seq", { ascending: true })).data
    : null;

  let packageName: string | null = null, packageDescription: string | null = null, includedHours: number | null = null, pkgDefault = 0;
  if (ev.package_id) {
    const { data: pkg } = await admin.from("packages").select("name, client_facing_name, description, included_hours, default_price").eq("id", ev.package_id).maybeSingle();
    if (pkg) {
      packageName = pkg.client_facing_name || pkg.name;
      packageDescription = (ev.package_description_override as string | null) || pkg.description || null;
      includedHours = pkg.included_hours ?? null;
      pkgDefault = num(pkg.default_price);
    }
  }
  // ?? (not ||) so a legitimate $0 comp override is honored — || treats 0 as
  // falsy and would fall through to the catalog price. Coalesce the RAW values
  // before num() so null (unset) falls through but 0 (comped) sticks. Mirrors
  // eventTotal / feeSummary.
  const packagePrice = financialsVisible ? num(ev.package_price_override ?? ev.package_price_locked ?? pkgDefault) : 0;

  const addonIds = (eAddons ?? []).map((a) => a.addon_id).filter(Boolean);
  const meta = new Map<string, { name: string; description: string | null; default_price: number }>();
  if (addonIds.length) {
    const { data: m } = await admin.from("addons").select("id, name, client_facing_name, description, default_price").in("id", addonIds);
    for (const x of m ?? []) meta.set(x.id, { name: x.client_facing_name || x.name, description: x.description ?? null, default_price: num(x.default_price) });
  }
  const addons: AccountAddon[] = (eAddons ?? []).map((a) => {
    const mm = meta.get(a.addon_id);
    // ?? (not ||) so a $0 comped/free add-on price is honored, matching feeSummary.
    const unit = num(a.price_override ?? a.price_locked ?? mm?.default_price ?? 0);
    const qty = a.quantity ?? 1;
    return { name: mm?.name ?? "Add-on", detail: a.description_override || mm?.description || null, price: financialsVisible ? unit * qty : 0, qty };
  });

  const travelFee = financialsVisible ? num(ev.travel_fee) : 0;
  const overtimeFee = financialsVisible ? num(ev.overtime_fee) : 0;
  // Venue setup fee — the admin view and the /pay page both include this; without
  // it the couple's "My Event" balance was lower than what they actually owe.
  let venueSetupFee = 0;
  if (financialsVisible && ev.venue_id) {
    const { data: ven } = await admin.from("venues").select("setup_fee").eq("id", ev.venue_id).maybeSingle();
    venueSetupFee = num(ven?.setup_fee);
  }
  const discounts = financialsVisible
    ? [
        { label: ev.discount1_label || "Discount", amount: num(ev.discount1_amount) },
        { label: ev.discount2_label || "Discount", amount: num(ev.discount2_amount) },
      ].filter((d) => d.amount > 0)
    : [];

  const addonsTotal = addons.reduce((s, a) => s + (a.price ?? 0), 0);
  const discountTotal = discounts.reduce((s, d) => s + d.amount, 0);
  const total = packagePrice + addonsTotal + travelFee + overtimeFee + venueSetupFee - discountTotal;

  const payments: AccountPayment[] = (pays ?? []).map((p) => ({
    id: p.id, amount: num(p.amount), paidAt: p.paid_at, method: p.method, reason: p.reason, pending: p.status === "pending",
  }));
  const paid = payments.filter((p) => !p.pending).reduce((s, p) => s + p.amount, 0);
  const balance = total - paid;
  // Net actual approved payment amounts (linked or unlinked) against the schedule.
  const schedRows = (sched ?? []).map((s) => ({
    id: s.id as string,
    seq: Number(s.seq ?? 0),
    amount: num(s.amount),
    due_date: (s.due_date as string) ?? null,
    label: (s.label as string) ?? null,
  }));
  const approvedRefs = (pays ?? [])
    .filter((p) => p.status === "approved")
    .map((p) => ({ amount: num(p.amount), scheduled_payment_id: (p.scheduled_payment_id as string | null) ?? null }));
  const lockedIds = new Set(splitSchedule(schedRows, approvedRefs, "seq").locked.map((r) => r.id));
  const schedule: AccountSchedule[] = schedRows.map((s) => ({
    id: s.id,
    label: s.label,
    dueDate: s.due_date,
    amount: s.amount,
    seq: s.seq,
    paid: lockedIds.has(s.id),
  }));

  return {
    financialsVisible, payToken: financialsVisible && !payClosed ? ((ev.pay_token as string) ?? null) : null, feePct, paypalEnabled, zelle,
    packageName, packageDescription, includedHours, packagePrice, addons, travelFee, overtimeFee,
    discounts, total, paid, balance, billingTerms: financialsVisible ? ev.billing_terms ?? null : null, payments, schedule,
  };
}

/* payer_model_enabled: the couple sees their own lines with prices, venue-paid
   lines as "Included by <venue>", and only their own payments / balance. */
async function loadEventAccountByPayer(
  admin: SupabaseClient,
  ev: Record<string, unknown>,
  role: PlannerRole,
  legacyHidden: boolean,
  payClosed: boolean,
): Promise<EventAccount | null> {
  const eventId = ev.id as string;
  const [money, pkgRes, venueRes, schedRes] = await Promise.all([
    loadEventPayerMoney(admin, eventId),
    ev.package_id
      ? admin.from("packages").select("name, client_facing_name, description, included_hours").eq("id", ev.package_id as string).maybeSingle()
      : Promise.resolve({ data: null }),
    ev.venue_id ? admin.from("venues").select("name").eq("id", ev.venue_id as string).maybeSingle() : Promise.resolve({ data: null }),
    admin.from("scheduled_payments").select("id, seq, due_date, amount, label, payer").eq("event_id", eventId).order("seq", { ascending: true }),
  ]);
  if (!money) return null;
  const { split } = money;

  const pkg = pkgRes.data as { name: string; client_facing_name: string | null; description: string | null; included_hours: number | null } | null;
  const packageName = pkg ? pkg.client_facing_name || pkg.name : null;
  const packageDescription = pkg ? ((ev.package_description_override as string | null) || pkg.description || null) : null;
  const includedHours = pkg?.included_hours ?? null;
  const venueName = ((venueRes.data as { name?: string | null } | null)?.name ?? null) as string | null;

  const addonIds = money.addons.map((a) => a.addonId);
  const meta = new Map<string, { name: string; description: string | null }>();
  if (addonIds.length) {
    const { data: m } = await admin.from("addons").select("id, name, client_facing_name, description").in("id", addonIds);
    for (const x of m ?? []) meta.set(x.id, { name: x.client_facing_name || x.name, description: x.description ?? null });
  }

  const hideAll = shouldHideAllFinancials({ payerModelEnabled: true, legacyHidden, clientCharges: split.clientCharges });
  const financialsVisible = role === "staff" || !hideAll;

  const addonLines = money.addons.map((a) => ({
    id: a.id,
    name: meta.get(a.addonId)?.name ?? "Add-on",
    detail: a.descriptionOverride || meta.get(a.addonId)?.description || null,
    qty: a.quantity,
    price: a.amount,
    payer: a.payer,
  }));

  if (!financialsVisible) {
    return {
      financialsVisible: false, payToken: null, feePct: 4, paypalEnabled: false, zelle: null,
      packageName, packageDescription, includedHours, packagePrice: 0,
      addons: addonLines.map((a) => ({ name: a.name, detail: a.detail, price: 0, qty: a.qty })),
      travelFee: 0, overtimeFee: 0, discounts: [], total: 0, paid: 0, balance: 0, billingTerms: null, payments: [], schedule: [],
    };
  }

  const { data: pset } = await admin.from("payment_settings").select("*").eq("id", true).maybeSingle();
  const ps = (pset ?? {}) as Record<string, unknown>;
  const onlineOn = ps.online_pay_enabled !== false;
  const paypalEnabled = onlineOn && ps.paypal_pay_enabled !== false;
  const feePct = Number(ps.paypal_fee_pct ?? 4);
  const zelle = onlineOn && ps.zelle_pay_enabled !== false && ps.zelle_handle
    ? { displayName: (ps.zelle_display_name as string) ?? "Xpress Entertainment", handle: (ps.zelle_handle as string) ?? null, memo: (ps.zelle_memo as string) ?? "Include your event date in the memo" }
    : null;

  const visible = coupleVisibleLines(
    [{ id: "package", name: packageName ?? "Package", price: money.packageAmount, payer: money.packagePayer }, ...addonLines],
    venueName,
  );
  const pkgVis = visible[0];
  const addonVis = visible.slice(1);
  const feesAreClient = money.feesPayer === "client";
  const included = venueName?.trim() ? `Included by ${venueName.trim()}` : "Included by venue";

  const discounts = [
    { label: (ev.discount1_label as string) || "Discount", amount: num(ev.discount1_amount) },
    { label: (ev.discount2_label as string) || "Discount", amount: num(ev.discount2_amount) },
  ].filter((d) => d.amount > 0);

  const clientPays = money.payments.filter((p) => p.payer === "client");
  const payments: AccountPayment[] = clientPays.map((p) => ({
    id: p.id, amount: p.amount, paidAt: p.paid_at, method: p.method, reason: p.reason, pending: p.status === "pending",
  }));

  // Untagged schedule rows on a venue-paid event are the venue's until someone tags them.
  const schedRows = ((schedRes.data ?? []) as Array<{ id: string; seq: number | null; due_date: string | null; amount: number | null; label: string | null; payer?: string | null }>)
    .filter((s) => (s.payer ?? (legacyHidden ? "venue" : "client")) === "client")
    .map((s) => ({ id: s.id, seq: Number(s.seq ?? 0), amount: num(s.amount), due_date: s.due_date ?? null, label: s.label ?? null }));
  const approvedRefs = clientPays
    .filter((p) => p.status === "approved")
    .map((p) => ({ amount: p.amount, scheduled_payment_id: p.scheduled_payment_id }));
  const lockedIds = new Set(splitSchedule(schedRows, approvedRefs, "seq").locked.map((r) => r.id));
  const schedule: AccountSchedule[] = schedRows.map((s) => ({
    id: s.id, label: s.label, dueDate: s.due_date, amount: s.amount, seq: s.seq, paid: lockedIds.has(s.id),
  }));

  return {
    financialsVisible: true,
    payToken: payClosed ? null : ((ev.pay_token as string) ?? null),
    feePct,
    paypalEnabled,
    zelle,
    packageName,
    packageDescription,
    includedHours,
    packagePrice: pkgVis.price,
    packageIncludedBy: pkgVis.includedBy,
    addons: addonVis.map((a) => ({ name: a.name, detail: a.detail, price: a.price, qty: a.qty, includedBy: a.includedBy, payer: a.payer })),
    travelFee: feesAreClient ? money.travelFee : 0,
    overtimeFee: feesAreClient ? money.overtimeFee : 0,
    travelIncludedBy: !feesAreClient && money.travelFee > 0 ? included : null,
    overtimeIncludedBy: !feesAreClient && money.overtimeFee > 0 ? included : null,
    discounts,
    total: split.clientCharges,
    paid: split.clientPaid,
    balance: split.clientBalance,
    billingTerms: (ev.billing_terms as string | null) ?? null,
    payments,
    schedule,
  };
}

export async function loadClientMessages(admin: SupabaseClient, eventId: string): Promise<{ emails: SentEmail[]; texts: SentText[] }> {
  const [{ data: em }, { data: sms }] = await Promise.all([
    admin.from("email_log").select("id, subject, to_address, status, sent_at, created_at, opened_at, body_html").eq("event_id", eventId).order("created_at", { ascending: false }).limit(50),
    admin.from("sms_log").select("id, body, to_number, status, sent_at, created_at").eq("event_id", eventId).order("created_at", { ascending: false }).limit(50),
  ]);
  return {
    emails: (em ?? [])
      .filter((e) => !failed(e.status))
      .slice(0, 30)
      // Sanitize before it reaches the portal — merge tags splice client-supplied
      // fields into this HTML, and MyEventTab renders it via dangerouslySetInnerHTML.
      .map((e) => ({ id: e.id, subject: e.subject, to: e.to_address, status: e.status, sentAt: e.sent_at ?? e.created_at, openedAt: e.opened_at, bodyHtml: sanitizeEmailHtml(e.body_html) })),
    texts: (sms ?? [])
      .filter((s) => !failed(s.status) && s.status !== "suppressed")
      .slice(0, 30)
      .map((s) => ({ id: s.id, body: stripHL(s.body), to: s.to_number, status: s.status, sentAt: s.sent_at ?? s.created_at }))
      .filter((s) => s.body),
  };
}
