/** Pre-capture checks for PayPal orders (audit P4).
 *
 * An older approved order must not capture more than the current amount owed.
 * Event id + currency are verified against the stored order (and PayPal) before
 * money moves. Fee split uses the fee_pct frozen on the order at creation. */

export type StoredPaypalOrder = {
  paypal_order_id: string;
  event_id: string;
  base_amount: number;
  fee_amount: number;
  fee_pct: number;
  charged_amount: number;
  currency: string;
  status: string;
};

export type PaypalOrderFreshness =
  | { ok: true }
  | {
      ok: false;
      code: "missing_order" | "wrong_event" | "wrong_currency" | "already_done" | "stale_balance" | "amount_mismatch";
      message: string;
    };

const STALE_MSG =
  "This payment is out of date — the amount owed changed. Please close this window and start a new payment.";

/** Reconcile a stored create-order row against the live pay-page balance and
 *  the capture request's event. Call this before capturePaypalOrder. */
export function assertPaypalOrderFresh(input: {
  order: StoredPaypalOrder | null | undefined;
  /** Event id from the pay_token currently being captured. */
  payEventId: string;
  /** Current amount owed for this payer (loadPayInfo.balance — already
   *  payer-aware when payer_model_enabled). */
  currentBalance: number;
  /** Optional live PayPal order fields for a second check. */
  paypal?: {
    customId?: string | null;
    currencyCode?: string | null;
    amount?: number | null;
  } | null;
}): PaypalOrderFreshness {
  const order = input.order;
  if (!order) {
    return { ok: false, code: "missing_order", message: STALE_MSG };
  }
  if (order.status === "captured" || order.status === "voided" || order.status === "stale_rejected") {
    return {
      ok: false,
      code: "already_done",
      message: order.status === "captured" ? "This payment was already recorded." : STALE_MSG,
    };
  }
  if (order.event_id !== input.payEventId) {
    return { ok: false, code: "wrong_event", message: "Payment does not match this event." };
  }
  if ((order.currency || "USD").toUpperCase() !== "USD") {
    return { ok: false, code: "wrong_currency", message: "Unexpected payment currency." };
  }
  // Stale order: another payment reduced what is owed below this order's base.
  if (order.base_amount > input.currentBalance + 0.01) {
    return { ok: false, code: "stale_balance", message: STALE_MSG };
  }
  if (!(input.currentBalance > 0)) {
    return { ok: false, code: "stale_balance", message: "This event is already paid in full." };
  }

  const pp = input.paypal;
  if (pp) {
    if (pp.customId && pp.customId !== input.payEventId) {
      return { ok: false, code: "wrong_event", message: "Payment does not match this event." };
    }
    if (pp.currencyCode && pp.currencyCode.toUpperCase() !== "USD") {
      return { ok: false, code: "wrong_currency", message: "Unexpected payment currency." };
    }
    if (pp.amount != null && Math.abs(pp.amount - order.charged_amount) > 0.02) {
      return { ok: false, code: "amount_mismatch", message: STALE_MSG };
    }
  }
  return { ok: true };
}

/** Split a gross charge using the fee rate frozen on the order (not current
 *  payment_settings). Falls back to feePct arg when no order row exists. */
export function feePctForRecording(orderFeePct: number | null | undefined, settingsFeePct: number): number {
  if (orderFeePct != null && Number.isFinite(Number(orderFeePct))) return Number(orderFeePct);
  return Number(settingsFeePct) || 0;
}
