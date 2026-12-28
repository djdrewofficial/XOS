import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertPaypalOrderFresh, feePctForRecording } from "./paypalOrderGuard.ts";
import { splitPaypalCharge } from "./paypalRecord.ts";

const order = {
  paypal_order_id: "ORDER-500",
  event_id: "event-1",
  base_amount: 500,
  fee_amount: 20,
  fee_pct: 4,
  charged_amount: 520,
  currency: "USD",
  status: "created",
};

describe("assertPaypalOrderFresh (audit P4)", () => {
  it("rejects a $500+$20 fee order when the balance is now only $300", () => {
    const result = assertPaypalOrderFresh({
      order,
      payEventId: "event-1",
      currentBalance: 300,
      paypal: { customId: "event-1", currencyCode: "USD", amount: 520 },
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, "stale_balance");
      assert.match(result.message, /out of date|start a new payment/i);
    }
  });

  it("allows capture when the order base is still within the current balance", () => {
    const result = assertPaypalOrderFresh({
      order,
      payEventId: "event-1",
      currentBalance: 500,
      paypal: { customId: "event-1", currencyCode: "USD", amount: 520 },
    });
    assert.deepEqual(result, { ok: true });
  });

  it("rejects event id / currency mismatches before capture", () => {
    assert.equal(
      assertPaypalOrderFresh({
        order,
        payEventId: "other-event",
        currentBalance: 500,
      }).ok,
      false,
    );
    assert.equal(
      assertPaypalOrderFresh({
        order: { ...order, currency: "EUR" },
        payEventId: "event-1",
        currentBalance: 500,
      }).ok,
      false,
    );
    assert.equal(
      assertPaypalOrderFresh({
        order,
        payEventId: "event-1",
        currentBalance: 500,
        paypal: { customId: "event-1", currencyCode: "CAD", amount: 520 },
      }).ok,
      false,
    );
  });

  it("rejects when the stored order row is missing (force a new payment)", () => {
    const result = assertPaypalOrderFresh({
      order: null,
      payEventId: "event-1",
      currentBalance: 500,
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "missing_order");
  });
});

describe("fee split uses order fee_pct, not current settings (audit P4)", () => {
  it("a 4% order stays $500 base / $20 fee even if settings dropped to 3%", () => {
    // Reproduce: $520 gross created at 4%; settings later 3% would wrongly
    // credit $504.85 if we used current settings.
    const wrong = splitPaypalCharge(520, 3);
    assert.equal(wrong.base, 504.85);

    const orderPct = feePctForRecording(4, 3);
    assert.equal(orderPct, 4);
    const right = splitPaypalCharge(520, orderPct);
    assert.equal(right.base, 500);
    assert.equal(right.fee, 20);
  });

  it("falls back to settings only when the order has no frozen fee_pct", () => {
    assert.equal(feePctForRecording(null, 3), 3);
    assert.equal(feePctForRecording(undefined, 4), 4);
  });
});
