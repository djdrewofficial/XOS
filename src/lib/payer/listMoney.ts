import { eventFinancialsHidden } from "@/lib/signingRequirements";
import type { Payer } from "./types";

const round2 = (n: number) => Math.round(n * 100) / 100;

export type ListLineForSplit = {
  amount: number;
  payer: Payer | null | undefined;
};

export type ListPaymentForSplit = {
  amount: number;
  payer: Payer | null | undefined;
  method: string | null | undefined;
};

/**
 * Client-side total/paid for the Events list when payer_model_enabled is on.
 * Uses stored tags when present; otherwise falls back to legacy venue-paid
 * heuristics so the list stays correct before the backfill runs.
 */
export function clientMoneySplit(input: {
  packageAmount: number;
  packagePayer: Payer | null | undefined;
  feeAmount: number;
  feesPayer: Payer | null | undefined;
  discountAmount: number;
  addons: ListLineForSplit[];
  payments: ListPaymentForSplit[];
  legacyHidden: boolean;
}): { clientTotal: number; clientPaid: number; clientBalance: number } {
  const packageIsClient = resolveStoredOrLegacy(input.packagePayer, input.legacyHidden, "package");
  const feesAreClient = resolveStoredOrLegacy(input.feesPayer, input.legacyHidden, "fees");

  let clientTotal = 0;
  if (packageIsClient) clientTotal += input.packageAmount;
  if (feesAreClient) clientTotal += input.feeAmount;
  clientTotal -= Math.abs(input.discountAmount);

  for (const a of input.addons) {
    const payer = a.payer ?? (input.legacyHidden ? "client" : "client");
    if (payer === "client") clientTotal += a.amount;
  }

  let clientPaid = 0;
  for (const p of input.payments) {
    const payer =
      p.payer ??
      (input.legacyHidden
        ? inferLegacyPaymentPayer(p.method)
        : "client");
    if (payer === "client") clientPaid += p.amount;
  }

  clientTotal = round2(Math.max(0, clientTotal));
  clientPaid = round2(clientPaid);
  return {
    clientTotal,
    clientPaid,
    clientBalance: round2(clientTotal - clientPaid),
  };
}

function resolveStoredOrLegacy(
  stored: Payer | null | undefined,
  legacyHidden: boolean,
  kind: "package" | "fees",
): boolean {
  if (stored === "client") return true;
  if (stored === "venue") return false;
  if (!legacyHidden) return true;
  // Legacy venue-paid: package → venue, fees → client
  return kind === "fees";
}

function inferLegacyPaymentPayer(method: string | null | undefined): Payer {
  const m = (method ?? "").trim().toLowerCase();
  if (m === "check") return "venue";
  return "client";
}

export function legacyHiddenForList(event: {
  hide_financials?: boolean | null;
  package?: { hide_financials?: boolean | null } | null;
  status?: { hide_financials?: boolean | null } | null;
  event_type?: { hide_financials?: boolean | null } | null;
}): boolean {
  return eventFinancialsHidden(event);
}
