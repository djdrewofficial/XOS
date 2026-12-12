import { effectivePayer, partnerForVenue } from "./resolve";
import type { BalanceByPayer, Payer, PayerSource, ResolveContext } from "./types";

/* One split of an event's money into client / venue, used by every reader
   (event page, Events list, couple My Event, pay page, MCP). Mirrors
   public.event_balances_by_payer:
   - a line's stored payer wins, otherwise the payer rules decide;
   - discounts come off the client side, and any part larger than the client's
     own charges comes off the venue side, so client + venue = the event total;
   - a payment's stored payer wins; an untagged Check is the venue's only when
     the event has venue-paid charges; every other untagged payment is the
     client's. */

const round2 = (n: number) => Math.round(n * 100) / 100;

export type PaymentMethodKind = "check" | "cash" | "electronic" | "other";

/** Same buckets as public.xos_payment_method_kind. */
export function paymentMethodKind(method: string | null | undefined): PaymentMethodKind {
  const m = (method ?? "").trim().toLowerCase();
  if (m.startsWith("check")) return "check";
  if (m.startsWith("cash")) return "cash";
  if (/^(zelle|paypal|stripe|credit|debit|card|apple pay|google pay|venmo|cash app|ach)/.test(m)) return "electronic";
  return "other";
}

export type EventMoneyLine = {
  key: string;
  kind: "package" | "fees" | "addon";
  /** Package id for the package line, catalog add-on id for add-on lines. */
  itemId: string | null;
  amount: number;
  storedPayer?: Payer | null;
  payerSource?: PayerSource | null;
  billingPartnerId?: string | null;
};

export type EventMoneyPayment = {
  key: string;
  amount: number;
  status: string | null;
  deletedAt?: string | null;
  storedPayer?: Payer | null;
  method: string | null;
  billingPartnerId?: string | null;
};

export type EventMoneySplit = {
  linePayers: Map<string, Payer>;
  /** Every payment passed in (any status), so pending ones can be filtered too. */
  paymentPayers: Map<string, Payer>;
  rows: BalanceByPayer[];
  clientCharges: number;
  clientPaid: number;
  clientBalance: number;
  venueCharges: number;
  venuePaid: number;
  venueBalance: number;
};

export function splitEventMoney(input: {
  ctx: ResolveContext;
  lines: EventMoneyLine[];
  discountAmount: number;
  payments: EventMoneyPayment[];
}): EventMoneySplit {
  const defaultPartner = partnerForVenue(input.ctx.partners, input.ctx.venueId)?.id ?? null;
  const rows = new Map<string, BalanceByPayer>();
  const row = (payer: Payer, partnerId: string | null) => {
    const k = `${payer}::${partnerId ?? ""}`;
    let r = rows.get(k);
    if (!r) {
      r = { payer, billingPartnerId: partnerId, charges: 0, paid: 0, balance: 0 };
      rows.set(k, r);
    }
    return r;
  };

  const linePayers = new Map<string, Payer>();
  let clientGross = 0;
  let firstVenueRow: BalanceByPayer | null = null;
  for (const line of input.lines) {
    const resolved = effectivePayer({
      storedPayer: line.storedPayer ?? null,
      payerSource: line.payerSource ?? null,
      ctx: input.ctx,
      lineKind: line.kind,
      itemId: line.itemId,
    });
    linePayers.set(line.key, resolved.payer);
    const amount = Number(line.amount) || 0;
    if (resolved.payer === "client") {
      clientGross += amount;
      const r = row("client", null);
      r.charges += amount;
    } else {
      const r = row("venue", line.billingPartnerId ?? resolved.billingPartnerId ?? defaultPartner);
      r.charges += amount;
      firstVenueRow ??= r;
    }
  }

  const discount = Math.abs(Number(input.discountAmount) || 0);
  if (discount > 0) {
    const clientPart = Math.min(discount, Math.max(0, clientGross));
    row("client", null).charges -= clientPart;
    const rest = discount - clientPart;
    if (rest > 0) {
      (firstVenueRow ?? row("client", null)).charges -= rest;
    }
  }

  const venueCharged = [...rows.values()].some((r) => r.payer === "venue" && r.charges > 0.009);
  const paymentPayers = new Map<string, Payer>();
  for (const pay of input.payments) {
    const payer: Payer =
      pay.storedPayer === "client" || pay.storedPayer === "venue"
        ? pay.storedPayer
        : venueCharged && paymentMethodKind(pay.method) === "check"
          ? "venue"
          : "client";
    paymentPayers.set(pay.key, payer);
    if (pay.status !== "approved" || pay.deletedAt) continue;
    const r = row(payer, payer === "venue" ? (pay.billingPartnerId ?? defaultPartner) : null);
    r.paid += Number(pay.amount) || 0;
  }

  const out = [...rows.values()].map((r) => ({
    ...r,
    charges: round2(r.charges),
    paid: round2(r.paid),
    balance: round2(r.charges - r.paid),
  }));
  out.sort((a, b) => a.payer.localeCompare(b.payer) || (a.billingPartnerId ?? "").localeCompare(b.billingPartnerId ?? ""));

  const sum = (payer: Payer, k: "charges" | "paid" | "balance") =>
    round2(out.filter((r) => r.payer === payer).reduce((s, r) => s + r[k], 0));
  return {
    linePayers,
    paymentPayers,
    rows: out,
    clientCharges: sum("client", "charges"),
    clientPaid: sum("client", "paid"),
    clientBalance: sum("client", "balance"),
    venueCharges: sum("venue", "charges"),
    venuePaid: sum("venue", "paid"),
    venueBalance: sum("venue", "balance"),
  };
}
