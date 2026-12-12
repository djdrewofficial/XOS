import { effectivePayer, resolveLinePayer } from "./resolve";
import type { BalanceByPayer, Payer, PayerSource, ResolveContext } from "./types";

const round2 = (n: number) => Math.round(n * 100) / 100;

export type ChargeLineInput = {
  kind: "package" | "addon" | "fees" | "discount";
  amount: number;
  storedPayer?: Payer | null;
  payerSource?: PayerSource | null;
  itemId?: string | null;
  billingPartnerId?: string | null;
};

export type PaymentInput = {
  amount: number;
  status: string;
  deletedAt?: string | null;
  storedPayer?: Payer | null;
  payerSource?: PayerSource | null;
  method?: string | null;
  billingPartnerId?: string | null;
};

/**
 * Infer payment payer when untagged (read-time / dry-run heuristics).
 * Check → venue on a partner event; electronic → client; else null (review).
 */
export function inferPaymentPayer(input: {
  method: string | null | undefined;
  hasBillingPartner: boolean;
}): Payer | null {
  const m = (input.method ?? "").trim().toLowerCase();
  if (m === "check" && input.hasBillingPartner) return "venue";
  if (["zelle", "paypal", "stripe", "card", "credit card", "credit_card"].includes(m)) return "client";
  return null;
}

function key(payer: Payer, partnerId: string | null): string {
  return `${payer}::${partnerId ?? ""}`;
}

/** Split charges and approved payments into client / venue balances. */
export function balancesByPayer(input: {
  ctx: ResolveContext;
  lines: ChargeLineInput[];
  payments: PaymentInput[];
  /** When true, untagged payments use inferPaymentPayer; otherwise default client. */
  inferUntaggedPayments?: boolean;
}): BalanceByPayer[] {
  const map = new Map<string, BalanceByPayer>();
  const ensure = (payer: Payer, partnerId: string | null): BalanceByPayer => {
    const k = key(payer, partnerId);
    let row = map.get(k);
    if (!row) {
      row = { payer, billingPartnerId: partnerId, charges: 0, paid: 0, balance: 0 };
      map.set(k, row);
    }
    return row;
  };

  for (const line of input.lines) {
    if (line.kind === "discount") {
      const row = ensure("client", null);
      row.charges = round2(row.charges - Math.abs(line.amount));
      continue;
    }
    const lineKind = line.kind === "fees" ? "fees" : line.kind;
    const resolved =
      line.storedPayer || line.payerSource
        ? effectivePayer({
            storedPayer: line.storedPayer,
            payerSource: line.payerSource,
            ctx: input.ctx,
            lineKind,
            itemId: line.itemId,
          })
        : resolveLinePayer(input.ctx, lineKind, line.itemId ?? null);
    const partnerId =
      line.billingPartnerId ?? (resolved.payer === "venue" ? resolved.billingPartnerId : null);
    const row = ensure(resolved.payer, partnerId);
    row.charges = round2(row.charges + line.amount);
  }

  const hasPartner = input.ctx.partners.some(
    (p) => p.is_active && p.venue_id && p.venue_id === input.ctx.venueId,
  );

  for (const pay of input.payments) {
    if (pay.status !== "approved" || pay.deletedAt) continue;
    let payer: Payer = "client";
    let partnerId: string | null = pay.billingPartnerId ?? null;
    if (pay.storedPayer === "client" || pay.storedPayer === "venue") {
      payer = pay.storedPayer;
    } else if (input.inferUntaggedPayments) {
      const inferred = inferPaymentPayer({ method: pay.method, hasBillingPartner: hasPartner });
      if (inferred) payer = inferred;
    }
    if (payer === "venue" && !partnerId) {
      partnerId =
        input.ctx.partners.find((p) => p.is_active && p.venue_id === input.ctx.venueId)?.id ?? null;
    }
    const row = ensure(payer, payer === "venue" ? partnerId : null);
    row.paid = round2(row.paid + Number(pay.amount));
  }

  for (const row of map.values()) {
    row.balance = round2(row.charges - row.paid);
  }
  return [...map.values()].sort((a, b) => a.payer.localeCompare(b.payer));
}

export function clientBalance(rows: BalanceByPayer[]): number {
  return round2(rows.filter((r) => r.payer === "client").reduce((s, r) => s + r.balance, 0));
}

export function venueBalance(rows: BalanceByPayer[]): number {
  return round2(rows.filter((r) => r.payer === "venue").reduce((s, r) => s + r.balance, 0));
}

export function clientCharges(rows: BalanceByPayer[]): number {
  return round2(rows.filter((r) => r.payer === "client").reduce((s, r) => s + r.charges, 0));
}

export function clientPaid(rows: BalanceByPayer[]): number {
  return round2(rows.filter((r) => r.payer === "client").reduce((s, r) => s + r.paid, 0));
}
