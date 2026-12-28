/** Payroll payment ledger helpers — active vs voided amounts, remaining balance,
 *  and guards that keep payment history intact when correcting payables. */

export type PayrollPaymentAmount = {
  amount: number | string | null | undefined;
  voided_at?: string | null;
};

/** Sum non-voided payment amounts (voided rows stay for audit but don't count). */
export function activePayrollPaidTotal(payments: PayrollPaymentAmount[] | null | undefined): number {
  let total = 0;
  for (const p of payments ?? []) {
    if (p.voided_at) continue;
    const n = Number(p.amount);
    if (Number.isFinite(n)) total += n;
  }
  return Math.round(total * 100) / 100;
}

/** Unpaid remainder on a payable; never negative. */
export function payrollRemaining(
  amountOwed: number | string | null | undefined,
  payments: PayrollPaymentAmount[] | null | undefined,
): number {
  const owed = Number(amountOwed) || 0;
  const remaining = Math.round((owed - activePayrollPaidTotal(payments)) * 100) / 100;
  return remaining > 0 ? remaining : 0;
}

/** True when any payment row exists (including voided) — blocks payable deletion. */
export function payableHasPaymentHistory(payments: { id?: string }[] | null | undefined): boolean {
  return (payments ?? []).length > 0;
}

/**
 * Cap a requested payment at the unpaid remainder.
 * Returns null when nothing remains to record (fully covered or zero/negative request).
 */
export function cappedPayrollPaymentAmount(
  amountOwed: number | string | null | undefined,
  payments: PayrollPaymentAmount[] | null | undefined,
  requested: number | null | undefined,
): number | null {
  const remaining = payrollRemaining(amountOwed, payments);
  if (remaining <= 0) return null;
  const want = requested == null ? remaining : Number(requested);
  if (!Number.isFinite(want) || want <= 0) return null;
  return Math.min(want, remaining);
}

export function assertPayableRemovable(paymentCount: number): void {
  if (paymentCount > 0) {
    throw new Error(
      "This payable has payment history and cannot be removed. Void or adjust the payments instead.",
    );
  }
}
