import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  activePayrollPaidTotal,
  assertPayableRemovable,
  cappedPayrollPaymentAmount,
  payableHasPaymentHistory,
  payrollRemaining,
} from "./payrollPayments.ts";

describe("payrollPayments helpers (W1/W2)", () => {
  it("sums only non-voided payments", () => {
    assert.equal(
      activePayrollPaidTotal([
        { amount: 100 },
        { amount: 50, voided_at: "2026-06-01T00:00:00Z" },
        { amount: "25.5" },
      ]),
      125.5,
    );
  });

  it("computes remaining and caps mark-paid so totals never exceed amount_owed", () => {
    const payments = [{ amount: 100 }];
    assert.equal(payrollRemaining(150, payments), 50);
    assert.equal(cappedPayrollPaymentAmount(150, payments, 150), 50);
    assert.equal(cappedPayrollPaymentAmount(150, payments, 40), 40);
    assert.equal(cappedPayrollPaymentAmount(150, [{ amount: 150 }], 10), null);
    assert.equal(cappedPayrollPaymentAmount(150, [], null), 150);
  });

  it("blocks payable removal whenever any payment history exists (including voided)", () => {
    assert.equal(payableHasPaymentHistory([{ id: "p1" }]), true);
    assert.equal(payableHasPaymentHistory([]), false);
    assert.throws(() => assertPayableRemovable(1), /payment history/i);
    assert.doesNotThrow(() => assertPayableRemovable(0));
  });

  it("after voiding, remaining returns to full amount_owed (W2 mark-unpaid then mark-paid)", () => {
    const voided = [{ amount: 150, voided_at: "2026-06-15T12:00:00Z" }];
    assert.equal(activePayrollPaidTotal(voided), 0);
    assert.equal(payrollRemaining(150, voided), 150);
    assert.equal(cappedPayrollPaymentAmount(150, voided, 150), 150);
  });
});
