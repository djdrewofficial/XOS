import type { Payer } from "./types";

export type CoupleLine = {
  id: string;
  name: string;
  detail?: string | null;
  qty?: number;
  /** Unit or line price before visibility. */
  price: number;
  payer: Payer;
};

export type CoupleVisibleLine = {
  id: string;
  name: string;
  detail: string | null;
  qty: number;
  /** Null when venue-paid (show "Included by …" instead). */
  price: number | null;
  includedBy: string | null;
  payer: Payer;
};

/** Couple-facing lines: client prices stay; venue lines become "Included by <venue>". */
export function coupleVisibleLines(
  lines: CoupleLine[],
  venueName: string | null | undefined,
): CoupleVisibleLine[] {
  const included = venueName?.trim() ? `Included by ${venueName.trim()}` : "Included by venue";
  return lines.map((l) => {
    if (l.payer === "venue") {
      return {
        id: l.id,
        name: l.name,
        detail: l.detail ?? null,
        qty: l.qty ?? 1,
        price: null,
        includedBy: included,
        payer: "venue",
      };
    }
    return {
      id: l.id,
      name: l.name,
      detail: l.detail ?? null,
      qty: l.qty ?? 1,
      price: l.price,
      includedBy: null,
      payer: "client",
    };
  });
}

/** When payer model is on, hide whole-event money only if there is no client charge. */
export function shouldHideAllFinancials(input: {
  payerModelEnabled: boolean;
  legacyHidden: boolean;
  clientCharges: number;
}): boolean {
  if (!input.payerModelEnabled) return input.legacyHidden;
  return input.clientCharges <= 0.009 && input.legacyHidden;
}

/** Pay page / PayPal: a venue-paid event opens only while the couple still owes
    their own lines; every other event keeps today's page (including Paid in full).
    Past event dates (company-local YYYY-MM-DD) never open for online pay. */
export function clientMayPayOnline(input: {
  payerModelEnabled: boolean;
  legacyHidden: boolean;
  clientBalance: number;
  /** When true, the event date is before today in the company timezone. */
  eventDatePast?: boolean;
}): boolean {
  if (input.eventDatePast) return false;
  if (!input.legacyHidden) return true;
  if (!input.payerModelEnabled) return false;
  return input.clientBalance > 0.009;
}

/** True when event_date (YYYY-MM-DD) is strictly before todayYmd. Null date = not past. */
export function eventDateIsPast(
  eventDate: string | null | undefined,
  todayYmd: string,
): boolean {
  const d = (eventDate ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  return d < todayYmd.slice(0, 10);
}

/** Receipts: skip venue-tagged payments when the flag is on. */
export function shouldSkipPaymentReceipt(input: {
  payerModelEnabled: boolean;
  legacyHidden: boolean;
  paymentPayer: Payer | null | undefined;
}): boolean {
  if (!input.payerModelEnabled) return input.legacyHidden;
  return input.paymentPayer === "venue";
}
