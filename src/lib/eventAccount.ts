import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PlannerRole } from "@/lib/planning";
import { splitSchedule } from "@/lib/scheduleLock";
import { sanitizeEmailHtml } from "@/lib/sanitizeEmailHtml";
import { readPayerModelFlag } from "@/lib/payer/flag";
import { clientMoneySplit } from "@/lib/payer/listMoney";
import {
  coupleVisibleLines,
  shouldHideAllFinancials,
  type CoupleLine,
} from "@/lib/payer/visibility";
import type { Payer } from "@/lib/payer/types";

/* Client-facing "My Event" data for the planner: package + add-ons + financials
   (mirrors the mobile app's loadAccount price logic — override → locked → live
   default; pending payments excluded from balance) plus the emails and texts
   we've sent them. Server-only; read via the admin client after a role gate. */

const num = (v: unknown): number => (typeof v === "number" ? v : v ? Number(v) : 0) || 0;

export type AccountAddon = {
  name: string;
  detail: string | null;
  /** Null when venue-paid under payer model (show includedBy instead). */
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
  /** Null when venue-paid under payer model. */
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

  const [{ data: hiddenFlag }, flagRes] = await Promise.all([
    admin.rpc("event_financials_hidden", { p_event_id: eventId }),
    admin.from("company_settings").select("payer_model_enabled").eq("id", true).maybeSingle(),
  ]);
  const legacyHidden = hiddenFlag === true;
  const payerModelEnabled = readPayerModelFlag(flagRes.data, flagRes.error);

  // Select * so generated types stay happy before/after payer columns exist.
  const { data: eAddons } = await admin
    .from("event_addons")
    .select("addon_id, quantity, price_override, price_locked, description_override")
    .eq("event_id", eventId);
  const addonPayers = new Map<string, string | null>();
  if (payerModelEnabled && (eAddons?.length ?? 0) > 0) {
    const { data: payerRows } = await admin
      .from("event_addons")
      .select("*")
      .eq("event_id", eventId);
    for (const row of payerRows ?? []) {
      const id = String((row as { addon_id?: string }).addon_id ?? "");
      if (id) addonPayers.set(id, ((row as { payer?: string | null }).payer ?? null) as string | null);
    }
  }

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
  const rawPackagePrice = num(ev.package_price_override ?? ev.package_price_locked ?? pkgDefault);

  const addonIds = (eAddons ?? []).map((a) => a.addon_id).filter(Boolean);
  const meta = new Map<string, { name: string; description: string | null; default_price: number }>();
  if (addonIds.length) {
    const { data: m } = await admin.from("addons").select("id, name, client_facing_name, description, default_price").in("id", addonIds);
    for (const x of m ?? []) meta.set(x.id, { name: x.client_facing_name || x.name, description: x.description ?? null, default_price: num(x.default_price) });
  }

  type AddonRaw = {
    addon_id: string;
    quantity: number | null;
    price_override: number | null;
    price_locked: number | null;
    description_override: string | null;
    payer?: string | null;
  };
  const addonRaws: AddonRaw[] = (eAddons ?? []).map((a) => ({
    addon_id: a.addon_id as string,
    quantity: a.quantity as number | null,
    price_override: a.price_override as number | null,
    price_locked: a.price_locked as number | null,
    description_override: a.description_override as string | null,
    payer: addonPayers.get(String(a.addon_id)) ?? null,
  }));

  let venueName: string | null = null;
  let venueSetupFee = 0;
  if (ev.venue_id) {
    const { data: ven } = await admin.from("venues").select("name, setup_fee").eq("id", ev.venue_id).maybeSingle();
    venueName = (ven?.name as string | null) ?? null;
    venueSetupFee = num(ven?.setup_fee);
  }

  const travelFeeRaw = num(ev.travel_fee);
  const overtimeFeeRaw = num(ev.overtime_fee);
  const feeAmount = travelFeeRaw + overtimeFeeRaw + venueSetupFee;
  const discount1 = num(ev.discount1_amount);
  const discount2 = num(ev.discount2_amount);
  const discountAmount = discount1 + discount2;

  const packagePayer = (ev.package_payer as Payer | null | undefined) ?? null;
  const feesPayer = (ev.fees_payer as Payer | null | undefined) ?? null;

  // When flag off: exact classic path (hide whole money when legacy hidden).
  if (!payerModelEnabled) {
    const financialsVisible = role === "staff" || !legacyHidden;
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

    const packagePrice = financialsVisible ? rawPackagePrice : 0;
    const addons: AccountAddon[] = addonRaws.map((a) => {
      const mm = meta.get(a.addon_id);
      const unit = num(a.price_override ?? a.price_locked ?? mm?.default_price ?? 0);
      const qty = a.quantity ?? 1;
      return { name: mm?.name ?? "Add-on", detail: a.description_override || mm?.description || null, price: financialsVisible ? unit * qty : 0, qty };
    });
    const travelFee = financialsVisible ? travelFeeRaw : 0;
    const overtimeFee = financialsVisible ? overtimeFeeRaw : 0;
    const setup = financialsVisible ? venueSetupFee : 0;
    const discounts = financialsVisible
      ? [
          { label: ev.discount1_label || "Discount", amount: discount1 },
          { label: ev.discount2_label || "Discount", amount: discount2 },
        ].filter((d) => d.amount > 0)
      : [];
    const addonsTotal = addons.reduce((s, a) => s + (a.price ?? 0), 0);
    const discountTotal = discounts.reduce((s, d) => s + d.amount, 0);
    const total = packagePrice + addonsTotal + travelFee + overtimeFee + setup - discountTotal;
    const payments: AccountPayment[] = (pays ?? []).map((p) => ({
      id: p.id, amount: num(p.amount), paidAt: p.paid_at, method: p.method, reason: p.reason, pending: p.status === "pending",
    }));
    const paid = payments.filter((p) => !p.pending).reduce((s, p) => s + p.amount, 0);
    const balance = total - paid;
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
      financialsVisible, payToken: financialsVisible ? ((ev.pay_token as string) ?? null) : null, feePct, paypalEnabled, zelle,
      packageName, packageDescription, includedHours, packagePrice, addons, travelFee, overtimeFee,
      discounts, total, paid, balance, billingTerms: financialsVisible ? ev.billing_terms ?? null : null, payments, schedule,
    };
  }

  // --- payer_model_enabled ---
  const addonLinesForSplit = addonRaws.map((a) => {
    const mm = meta.get(a.addon_id);
    const unit = num(a.price_override ?? a.price_locked ?? mm?.default_price ?? 0);
    const qty = a.quantity ?? 1;
    return {
      amount: unit * qty,
      payer: (a.payer as Payer | null | undefined) ?? null,
      name: mm?.name ?? "Add-on",
      detail: a.description_override || mm?.description || null,
      qty,
      id: a.addon_id,
    };
  });

  const { data: payRows } = await admin
    .from("payments")
    .select("id, amount, status, paid_at, method, reason, scheduled_payment_id, payer")
    .eq("event_id", eventId)
    .is("deleted_at", null)
    .order("paid_at", { ascending: true });

  const split = clientMoneySplit({
    packageAmount: rawPackagePrice,
    packagePayer,
    feeAmount,
    feesPayer,
    discountAmount,
    addons: addonLinesForSplit.map((a) => ({ amount: a.amount, payer: a.payer })),
    payments: (payRows ?? [])
      .filter((p) => p.status === "approved")
      .map((p) => ({
        amount: num(p.amount),
        payer: (p.payer as Payer | null | undefined) ?? null,
        method: p.method,
      })),
    legacyHidden,
  });

  const hideAll = shouldHideAllFinancials({
    payerModelEnabled: true,
    legacyHidden,
    clientCharges: split.clientTotal,
  });
  const financialsVisible = role === "staff" || !hideAll;

  const { data: pset } = financialsVisible ? await admin.from("payment_settings").select("*").eq("id", true).maybeSingle() : { data: null };
  const ps = (pset ?? {}) as Record<string, unknown>;
  const onlineOn = ps.online_pay_enabled !== false;
  const paypalEnabled = onlineOn && ps.paypal_pay_enabled !== false;
  const feePct = Number(ps.paypal_fee_pct ?? 4);
  const zelle = onlineOn && ps.zelle_pay_enabled !== false && ps.zelle_handle
    ? { displayName: (ps.zelle_display_name as string) ?? "Xpress Entertainment", handle: (ps.zelle_handle as string) ?? null, memo: (ps.zelle_memo as string) ?? "Include your event date in the memo" }
    : null;

  if (!financialsVisible) {
    return {
      financialsVisible: false,
      payToken: null,
      feePct,
      paypalEnabled: false,
      zelle: null,
      packageName,
      packageDescription,
      includedHours,
      packagePrice: 0,
      addons: addonLinesForSplit.map((a) => ({ name: a.name, detail: a.detail, price: 0, qty: a.qty })),
      travelFee: 0,
      overtimeFee: 0,
      discounts: [],
      total: 0,
      paid: 0,
      balance: 0,
      billingTerms: null,
      payments: [],
      schedule: [],
    };
  }

  const resolvePayer = (stored: Payer | null | undefined, kind: "package" | "fees" | "addon"): Payer => {
    if (stored === "client" || stored === "venue") return stored;
    if (!legacyHidden) return "client";
    if (kind === "package") return "venue";
    return "client";
  };

  const coupleLines: CoupleLine[] = [
    {
      id: "package",
      name: packageName ?? "Package",
      price: rawPackagePrice,
      payer: resolvePayer(packagePayer, "package"),
    },
    ...addonLinesForSplit.map((a) => ({
      id: a.id,
      name: a.name,
      detail: a.detail,
      qty: a.qty,
      price: a.amount,
      payer: resolvePayer(a.payer, "addon"),
    })),
  ];
  const visible = coupleVisibleLines(coupleLines, venueName);
  const pkgVis = visible.find((l) => l.id === "package")!;
  const addonVis = visible.filter((l) => l.id !== "package");

  const feesAreClient = resolvePayer(feesPayer, "fees") === "client";
  const included = venueName?.trim() ? `Included by ${venueName.trim()}` : "Included by venue";

  const discounts = [
    { label: ev.discount1_label || "Discount", amount: discount1 },
    { label: ev.discount2_label || "Discount", amount: discount2 },
  ].filter((d) => d.amount > 0);

  // Client payments only
  const clientPays = (payRows ?? []).filter((p) => {
    const payer = (p.payer as Payer | null | undefined) ?? (legacyHidden && (p.method ?? "").toLowerCase() === "check" ? "venue" : "client");
    return payer === "client";
  });
  const payments: AccountPayment[] = clientPays.map((p) => ({
    id: p.id,
    amount: num(p.amount),
    paidAt: p.paid_at,
    method: p.method,
    reason: p.reason,
    pending: p.status === "pending",
  }));
  const paid = payments.filter((p) => !p.pending).reduce((s, p) => s + p.amount, 0);

  const { data: sched } = await admin
    .from("scheduled_payments")
    .select("id, seq, due_date, amount, label, payer")
    .eq("event_id", eventId)
    .order("seq", { ascending: true });

  // Prefer client-tagged schedule rows when the column exists; else all rows.
  const schedFiltered = (sched ?? []).filter((s) => {
    const p = (s as { payer?: string | null }).payer;
    return p == null || p === "client";
  });
  const schedRows = schedFiltered.map((s) => ({
    id: s.id as string,
    seq: Number(s.seq ?? 0),
    amount: num(s.amount),
    due_date: (s.due_date as string) ?? null,
    label: (s.label as string) ?? null,
  }));
  const approvedRefs = clientPays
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
    financialsVisible: true,
    payToken: (ev.pay_token as string) ?? null,
    feePct,
    paypalEnabled,
    zelle,
    packageName,
    packageDescription,
    includedHours,
    packagePrice: pkgVis.price,
    packageIncludedBy: pkgVis.includedBy,
    addons: addonVis.map((a) => ({
      name: a.name,
      detail: a.detail,
      price: a.price,
      qty: a.qty,
      includedBy: a.includedBy,
      payer: a.payer,
    })),
    travelFee: feesAreClient ? travelFeeRaw : 0,
    overtimeFee: feesAreClient ? overtimeFeeRaw : 0,
    travelIncludedBy: !feesAreClient && travelFeeRaw > 0 ? included : null,
    overtimeIncludedBy: !feesAreClient && overtimeFeeRaw > 0 ? included : null,
    discounts,
    total: split.clientTotal,
    paid: split.clientPaid,
    balance: split.clientBalance,
    billingTerms: ev.billing_terms ?? null,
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
