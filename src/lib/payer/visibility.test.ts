import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clientMayPayOnline,
  coupleVisibleLines,
  eventDateIsPast,
  shouldSkipPaymentReceipt,
} from "./visibility.ts";

describe("couple visibility", () => {
  it("hides prices on venue lines and labels Included by venue", () => {
    const lines = coupleVisibleLines(
      [
        { id: "pkg", name: "Toscana Xpress Package", price: 1400, payer: "venue" },
        { id: "a1", name: "Dancing on the Clouds", price: 450, payer: "client", qty: 1 },
      ],
      "Villa Toscana Miami",
    );
    assert.equal(lines[0].price, null);
    assert.equal(lines[0].includedBy, "Included by Villa Toscana Miami");
    assert.equal(lines[1].price, 450);
    assert.equal(lines[1].includedBy, null);
  });

  it("allows online pay for client balance even when legacy would hide", () => {
    assert.equal(
      clientMayPayOnline({ payerModelEnabled: true, legacyHidden: true, clientBalance: 450 }),
      true,
    );
    assert.equal(
      clientMayPayOnline({ payerModelEnabled: false, legacyHidden: true, clientBalance: 450 }),
      false,
    );
  });

  it("blocks online pay when the event date is past", () => {
    assert.equal(
      clientMayPayOnline({
        payerModelEnabled: true,
        legacyHidden: false,
        clientBalance: 500,
        eventDatePast: true,
      }),
      false,
    );
    assert.equal(eventDateIsPast("2026-01-01", "2026-12-14"), true);
    assert.equal(eventDateIsPast("2026-12-14", "2026-12-14"), false);
    assert.equal(eventDateIsPast("2026-12-15", "2026-12-14"), false);
    assert.equal(eventDateIsPast(null, "2026-12-14"), false);
  });

  it("skips receipts for venue payments when flag on", () => {
    assert.equal(
      shouldSkipPaymentReceipt({ payerModelEnabled: true, legacyHidden: false, paymentPayer: "venue" }),
      true,
    );
    assert.equal(
      shouldSkipPaymentReceipt({ payerModelEnabled: true, legacyHidden: true, paymentPayer: "client" }),
      false,
    );
  });
});
