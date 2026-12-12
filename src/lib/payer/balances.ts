import { splitEventMoney } from "./eventMoney";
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

/** Split charges and approved payments into client / venue balances (see splitEventMoney). */
export function balancesByPayer(input: {
  ctx: ResolveContext;
  lines: ChargeLineInput[];
  payments: PaymentInput[];
}): BalanceByPayer[] {
  const discountAmount = input.lines
    .filter((l) => l.kind === "discount")
    .reduce((s, l) => s + Math.abs(Number(l.amount) || 0), 0);
  return splitEventMoney({
    ctx: input.ctx,
    lines: input.lines
      .filter((l) => l.kind !== "discount")
      .map((l, i) => ({
        key: `${l.kind}:${i}`,
        kind: l.kind as "package" | "addon" | "fees",
        itemId: l.itemId ?? null,
        amount: l.amount,
        storedPayer: l.storedPayer ?? null,
        payerSource: l.payerSource ?? null,
        billingPartnerId: l.billingPartnerId ?? null,
      })),
    discountAmount,
    payments: input.payments.map((p, i) => ({
      key: String(i),
      amount: p.amount,
      status: p.status,
      deletedAt: p.deletedAt ?? null,
      storedPayer: p.storedPayer ?? null,
      method: p.method ?? null,
      billingPartnerId: p.billingPartnerId ?? null,
    })),
  }).rows;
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
