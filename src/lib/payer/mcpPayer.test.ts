import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addonLinePayload,
  buildPurchaseOrderPayload,
  gateMcpPayerOverride,
  ignorePayerArgsWhenFlagOff,
  parsePayerArg,
} from "./mcpPayer";
import type { BalanceByPayer } from "./types";

describe("gateMcpPayerOverride", () => {
  it("flag-off ignores payer (no apply, no error)", () => {
    const g = gateMcpPayerOverride({
      enabled: false,
      requested: "client",
      rulePayer: "venue",
      reason: null,
      confirm: false,
    });
    assert.equal(g.apply, false);
    assert.equal(g.error, null);
    assert.equal(g.isOverride, false);
  });

  it("no requested payer is a no-op", () => {
    const g = gateMcpPayerOverride({
      enabled: true,
      requested: null,
      rulePayer: "venue",
      reason: null,
      confirm: false,
    });
    assert.equal(g.apply, false);
    assert.equal(g.error, null);
  });

  it("matching rule applies without confirm", () => {
    const g = gateMcpPayerOverride({
      enabled: true,
      requested: "venue",
      rulePayer: "venue",
      reason: null,
      confirm: false,
    });
    assert.equal(g.apply, true);
    assert.equal(g.isOverride, false);
    assert.equal(g.source, "rule");
    assert.equal(g.error, null);
  });

  it("override conflicts require confirm", () => {
    const blocked = gateMcpPayerOverride({
      enabled: true,
      requested: "client",
      rulePayer: "venue",
      reason: "client asked to pay",
      confirm: false,
    });
    assert.equal(blocked.apply, false);
    assert.equal(blocked.isOverride, true);
    assert.match(String(blocked.error), /confirm:true/);

    const noReason = gateMcpPayerOverride({
      enabled: true,
      requested: "client",
      rulePayer: "venue",
      reason: "",
      confirm: true,
    });
    assert.equal(noReason.apply, false);
    assert.match(String(noReason.error), /payer_reason/);

    const ok = gateMcpPayerOverride({
      enabled: true,
      requested: "client",
      rulePayer: "venue",
      reason: "client asked to pay",
      confirm: true,
    });
    assert.equal(ok.apply, true);
    assert.equal(ok.isOverride, true);
    assert.equal(ok.source, "override");
    assert.equal(ok.payer, "client");
    assert.equal(ok.error, null);
  });
});

describe("ignorePayerArgsWhenFlagOff", () => {
  it("flag-off strips payer fields", () => {
    const cleaned = ignorePayerArgsWhenFlagOff(false, {
      event_id: "e1",
      addon_id: "a1",
      payer: "venue",
      payer_reason: "x",
      billing_partner_id: "bp",
      confirm: true,
      quantity: 2,
    });
    assert.equal(cleaned.event_id, "e1");
    assert.equal(cleaned.quantity, 2);
    assert.equal("payer" in cleaned, false);
    assert.equal("payer_reason" in cleaned, false);
    assert.equal("billing_partner_id" in cleaned, false);
    assert.equal("confirm" in cleaned, false);
  });

  it("flag-on leaves args alone", () => {
    const args = { payer: "venue", payer_reason: "x" };
    assert.deepEqual(ignorePayerArgsWhenFlagOff(true, args), args);
  });
});

describe("buildPurchaseOrderPayload", () => {
  it("builds PO tool return shape with balances", () => {
    const balances: BalanceByPayer[] = [
      { payer: "client", billingPartnerId: null, charges: 100, paid: 25, balance: 75 },
      { payer: "venue", billingPartnerId: "bp1", charges: 2450, paid: 0, balance: 2450 },
    ];
    const payload = buildPurchaseOrderPayload({
      billingOrderId: "bo1",
      poNumber: "PO-100",
      eventId: "e1",
      lines: [
        {
          kind: "package",
          package_id: "pkg1",
          price: 2450,
          payer: "venue",
          payer_source: "rule",
          rule: "seed:villa-category-packages",
          billing_partner_id: "bp1",
        },
        {
          kind: "addon",
          event_addon_id: "ea1",
          addon_id: "ad1",
          quantity: 1,
          price: 100,
          payer: "client",
          payer_source: "rule",
          rule: "seed:villa-addons-client",
          billing_partner_id: null,
        },
      ],
      balances,
    });

    assert.equal(payload.ok, true);
    assert.equal(payload.billing_order_id, "bo1");
    assert.equal(payload.po_number, "PO-100");
    assert.equal(payload.event_id, "e1");
    assert.equal(payload.lines.length, 2);
    assert.equal(payload.lines[0]!.payer, "venue");
    assert.equal(payload.lines[0]!.rule, "seed:villa-category-packages");
    assert.equal(payload.lines[1]!.payer, "client");
    assert.equal(payload.balances.client, 75);
    assert.equal(payload.balances.venue, 2450);
    assert.equal(payload.balances.by_payer.length, 2);
  });
});

describe("addonLinePayload + parsePayerArg", () => {
  it("shapes add-on tool return", () => {
    const row = addonLinePayload({
      eventAddonId: "ea1",
      addonId: "ad1",
      quantity: 2,
      price: 50,
      resolved: {
        payer: "venue",
        billingPartnerId: "bp1",
        ruleId: "r1",
        ruleNotes: "matched rule",
        source: "override",
      },
    });
    assert.deepEqual(row, {
      ok: true,
      event_addon_id: "ea1",
      addon_id: "ad1",
      quantity: 2,
      price: 50,
      payer: "venue",
      payer_source: "override",
      rule: "matched rule",
      billing_partner_id: "bp1",
    });
  });

  it("parses payer args", () => {
    assert.equal(parsePayerArg("client"), "client");
    assert.equal(parsePayerArg("venue"), "venue");
    assert.equal(parsePayerArg("other"), null);
    assert.equal(parsePayerArg(null), null);
  });
});
