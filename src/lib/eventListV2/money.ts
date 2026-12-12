/**
 * Events list Money column.
 *
 * Phase 5 (Who pays): when payer_model_enabled is on, the cell uses the
 * client balance only — venue receivables never show as overdue. When the
 * flag is off, behavior matches today's event_financials_hidden.
 */
import { eventFinancialsHidden } from "@/lib/signingRequirements";

export type ListMoneyKind = "venue_paid" | "client_paid" | "hidden" | "empty";

export type ListMoneyDisplay = {
  kind: ListMoneyKind;
  /** Human label for the cell. */
  label: string;
  /** Amber emphasis for client balance due. Always false for venue-side money. */
  emphasize: boolean;
  paid: number;
  total: number;
  balance: number;
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function moneyShort(n: number): string {
  return n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: n % 1 === 0 ? 0 : 2,
  });
}

export type ListMoneyInput = {
  /** Field staff / money-free list: hide amounts entirely. */
  moneyFree?: boolean;
  paid: number;
  total: number;
  hide_financials?: boolean | null;
  package?: { hide_financials?: boolean | null } | null;
  status?: { hide_financials?: boolean | null } | null;
  event_type?: { hide_financials?: boolean | null } | null;
  /**
   * When company_settings.payer_model_enabled is on, pass the couple's
   * charges / paid / balance. Venue amounts must not be included.
   */
  payerModelEnabled?: boolean;
  clientPaid?: number;
  clientTotal?: number;
  clientBalance?: number;
};

/** Pure formatter for the list Money column. */
export function listMoneyColumn(input: ListMoneyInput): ListMoneyDisplay {
  if (input.moneyFree) {
    return { kind: "hidden", label: "", emphasize: false, paid: 0, total: 0, balance: 0 };
  }

  if (input.payerModelEnabled) {
    const paid = round2(Number(input.clientPaid ?? input.paid) || 0);
    const total = round2(Number(input.clientTotal ?? input.total) || 0);
    const balance = round2(
      input.clientBalance != null ? Number(input.clientBalance) : total - paid,
    );

    if (total <= 0.009 && paid <= 0.009) {
      return { kind: "empty", label: "$0", emphasize: false, paid, total, balance };
    }
    if (balance <= 0.009) {
      return { kind: "client_paid", label: "Paid in full", emphasize: false, paid, total, balance: 0 };
    }
    return {
      kind: "client_paid",
      label: moneyShort(balance),
      emphasize: true,
      paid,
      total,
      balance,
    };
  }

  const paid = round2(Number(input.paid) || 0);
  const total = round2(Number(input.total) || 0);
  const balance = round2(total - paid);

  const venuePaid = eventFinancialsHidden({
    hide_financials: input.hide_financials,
    package: input.package,
    status: input.status,
    event_type: input.event_type,
  });

  if (venuePaid) {
    return {
      kind: "venue_paid",
      label: `${moneyShort(paid)} of ${moneyShort(total)}`,
      emphasize: false,
      paid,
      total,
      balance,
    };
  }

  if (total <= 0.009 && paid <= 0.009) {
    return { kind: "empty", label: "$0", emphasize: false, paid, total, balance };
  }

  if (balance <= 0.009) {
    return {
      kind: "client_paid",
      label: "Paid in full",
      emphasize: false,
      paid,
      total,
      balance: 0,
    };
  }

  return {
    kind: "client_paid",
    label: moneyShort(balance),
    emphasize: true,
    paid,
    total,
    balance,
  };
}

/** True when a client-paid event still owes money (Balance due view). Venue never. */
export function hasClientBalanceDue(input: ListMoneyInput): boolean {
  if (input.moneyFree) return false;
  const display = listMoneyColumn(input);
  return display.kind === "client_paid" && display.balance > 0.009;
}
