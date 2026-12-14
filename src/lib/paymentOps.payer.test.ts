import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { paymentPayerDecision } from "./paymentOps.ts";

const PARTNER = "bp-villa";

describe("paymentPayerDecision (mirrors payments auto-tag trigger)", () => {
  it("tags Check on a venue-charged event as venue/auto", () => {
    assert.deepEqual(
      paymentPayerDecision({
        venueCharges: 1400,
        method: "Check",
        eventPartnerId: PARTNER,
      }),
      { payer: "venue", billing_partner_id: PARTNER, payer_source: "auto" },
    );
    assert.equal(
      paymentPayerDecision({
        venueCharges: 1400,
        method: "check #1042",
        eventPartnerId: PARTNER,
      }).payer_source,
      "auto",
    );
  });

  it("leaves electronic / cash as client/rule even when venue charges exist", () => {
    for (const method of ["Zelle", "PayPal", "Cash", "Stripe"]) {
      assert.deepEqual(
        paymentPayerDecision({ venueCharges: 1400, method, eventPartnerId: PARTNER }),
        { payer: "client", billing_partner_id: null, payer_source: "rule" },
      );
    }
  });

  it("does not auto-tag Check when there are no venue charges", () => {
    assert.deepEqual(
      paymentPayerDecision({ venueCharges: 0, method: "Check", eventPartnerId: PARTNER }),
      { payer: "client", billing_partner_id: null, payer_source: "rule" },
    );
  });

  it("marks an explicit disagreeing payer as override (trigger must not overwrite)", () => {
    assert.deepEqual(
      paymentPayerDecision({
        venueCharges: 1400,
        method: "Check",
        explicitPayer: "client",
        eventPartnerId: PARTNER,
      }),
      { payer: "client", billing_partner_id: null, payer_source: "override" },
    );
  });

  it("keeps venue/auto when the explicit payer matches the Check inference", () => {
    assert.deepEqual(
      paymentPayerDecision({
        venueCharges: 1400,
        method: "Check",
        explicitPayer: "venue",
        eventPartnerId: PARTNER,
      }),
      { payer: "venue", billing_partner_id: PARTNER, payer_source: "auto" },
    );
  });

  it("requires an active billing partner for venue payments", () => {
    assert.throws(
      () =>
        paymentPayerDecision({
          venueCharges: 1400,
          method: "Check",
          eventPartnerId: null,
        }),
      /billing partner/i,
    );
  });
});
