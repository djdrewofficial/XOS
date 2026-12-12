import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hasClientBalanceDue, listMoneyColumn } from "./money.ts";

describe("listMoneyColumn", () => {
  it("shows neutral $X of $Y for venue-paid and never emphasizes", () => {
    const d = listMoneyColumn({
      paid: 450,
      total: 1850,
      status: { hide_financials: true },
    });
    assert.equal(d.kind, "venue_paid");
    assert.equal(d.label, "$450 of $1,850");
    assert.equal(d.emphasize, false);
    assert.equal(hasClientBalanceDue({ paid: 450, total: 1850, status: { hide_financials: true } }), false);
  });

  it("shows Paid in full for client-paid zero balance", () => {
    const d = listMoneyColumn({ paid: 2450, total: 2450 });
    assert.equal(d.kind, "client_paid");
    assert.equal(d.label, "Paid in full");
    assert.equal(d.emphasize, false);
  });

  it("shows amber balance for client-paid amount due", () => {
    const d = listMoneyColumn({ paid: 500, total: 2000 });
    assert.equal(d.kind, "client_paid");
    assert.equal(d.label, "$1,500");
    assert.equal(d.emphasize, true);
    assert.equal(hasClientBalanceDue({ paid: 500, total: 2000 }), true);
  });

  it("honors explicit per-event hide_financials false over status flag", () => {
    const d = listMoneyColumn({
      paid: 0,
      total: 1000,
      hide_financials: false,
      status: { hide_financials: true },
    });
    assert.equal(d.kind, "client_paid");
    assert.equal(d.emphasize, true);
  });

  it("hides money for field staff", () => {
    const d = listMoneyColumn({ moneyFree: true, paid: 100, total: 500 });
    assert.equal(d.kind, "hidden");
    assert.equal(d.label, "");
  });

  it("with payer model on, uses client balance only (never venue overdue)", () => {
    const d = listMoneyColumn({
      payerModelEnabled: true,
      paid: 450,
      total: 1850,
      clientPaid: 450,
      clientTotal: 450,
      clientBalance: 0,
      status: { hide_financials: true },
    });
    assert.equal(d.kind, "client_paid");
    assert.equal(d.label, "Paid in full");
    assert.equal(d.emphasize, false);
    assert.equal(
      hasClientBalanceDue({
        payerModelEnabled: true,
        paid: 450,
        total: 1850,
        clientPaid: 450,
        clientTotal: 450,
        clientBalance: 0,
        status: { hide_financials: true },
      }),
      false,
    );
  });

  it("with payer model on, amber-emphasizes a client add-on balance", () => {
    const d = listMoneyColumn({
      payerModelEnabled: true,
      paid: 0,
      total: 1850,
      clientPaid: 0,
      clientTotal: 450,
      clientBalance: 450,
    });
    assert.equal(d.kind, "client_paid");
    assert.equal(d.label, "$450");
    assert.equal(d.emphasize, true);
  });
});
