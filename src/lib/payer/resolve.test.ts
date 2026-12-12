import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { effectivePayer, overrideConflictsWithRule, resolveLinePayer } from "./resolve.ts";
import type { BillingPartner, BillingPayerRule, ResolveContext } from "./types.ts";

const VENUE = "ed69948b-54d6-4371-a36a-f20e5f496a0a";
const CAT = "f70e6042-f9e0-4146-a0be-2bb882cd8f49";
const UNCAT_PKG = "06788a47-21e8-4c45-95e4-cb4bc3d4a5b1";
const CAT_PKG = "1bcdc372-8504-46a0-ba5b-d746d69e403e";
const PARTNER = "aaaaaaaa-0000-0000-0000-000000000001";
const RULE_CAT = "bbbbbbbb-0000-0000-0000-000000000001";
const RULE_UNCAT = "bbbbbbbb-0000-0000-0000-000000000002";
const RULE_ADDON = "bbbbbbbb-0000-0000-0000-000000000003";

const partner: BillingPartner = {
  id: PARTNER,
  kind: "venue",
  name: "Villa Toscana Miami",
  venue_id: VENUE,
  terms_days: 0,
  due_basis: "after_event",
  is_active: true,
};

const rules: BillingPayerRule[] = [
  {
    id: RULE_CAT,
    billing_partner_id: PARTNER,
    venue_id: VENUE,
    inquiry_source_id: null,
    line_kind: "package",
    package_id: null,
    package_category_id: CAT,
    addon_id: null,
    addon_category_id: null,
    payer: "venue",
    priority: 10,
    effective_from: null,
    effective_to: null,
    is_active: true,
    notes: "seed:villa-category-packages",
  },
  {
    id: RULE_UNCAT,
    billing_partner_id: PARTNER,
    venue_id: VENUE,
    inquiry_source_id: null,
    line_kind: "package",
    package_id: UNCAT_PKG,
    package_category_id: null,
    addon_id: null,
    addon_category_id: null,
    payer: "venue",
    priority: 15,
    effective_from: null,
    effective_to: null,
    is_active: true,
    notes: "seed:villa-uncategorized-toscana-xpress",
  },
  {
    id: RULE_ADDON,
    billing_partner_id: PARTNER,
    venue_id: VENUE,
    inquiry_source_id: null,
    line_kind: "addon",
    package_id: null,
    package_category_id: null,
    addon_id: null,
    addon_category_id: null,
    payer: "client",
    priority: 50,
    effective_from: null,
    effective_to: null,
    is_active: true,
    notes: "seed:villa-addons-client",
  },
];

function ctx(partial: Partial<ResolveContext> = {}): ResolveContext {
  return {
    eventId: "eeeeeeee-0000-0000-0000-000000000001",
    venueId: VENUE,
    inquirySourceId: null,
    eventDate: "2026-12-13",
    packageId: UNCAT_PKG,
    packageCategoryId: null,
    payerMode: "auto",
    rules,
    partners: [partner],
    ...partial,
  };
}

describe("resolveLinePayer", () => {
  it("tags the uncategorized Toscana Xpress package as venue", () => {
    const r = resolveLinePayer(ctx(), "package", UNCAT_PKG);
    assert.equal(r.payer, "venue");
    assert.equal(r.ruleId, RULE_UNCAT);
    assert.equal(r.billingPartnerId, PARTNER);
  });

  it("tags a categorized Villa Toscana package as venue via category", () => {
    const r = resolveLinePayer(
      ctx({ packageId: CAT_PKG, packageCategoryId: CAT }),
      "package",
      CAT_PKG,
    );
    assert.equal(r.payer, "venue");
    assert.equal(r.ruleId, RULE_CAT);
  });

  it("tags add-ons as client at Villa", () => {
    const r = resolveLinePayer(ctx({ addonCategoryId: null }), "addon", "addon-1");
    assert.equal(r.payer, "client");
    assert.equal(r.ruleId, RULE_ADDON);
  });

  it("defaults to client with no matching rule", () => {
    const r = resolveLinePayer(
      ctx({ venueId: "other-venue", packageCategoryId: null, packageId: "x" }),
      "package",
      "x",
    );
    assert.equal(r.payer, "client");
    assert.equal(r.ruleId, null);
  });

  it("honors event payer_mode venue_all", () => {
    const r = resolveLinePayer(ctx({ payerMode: "venue_all" }), "addon", "a");
    assert.equal(r.payer, "venue");
  });
});

describe("effectivePayer overrides", () => {
  it("lets a manual venue override win over the client add-on rule", () => {
    const r = effectivePayer({
      storedPayer: "venue",
      payerSource: "override",
      ctx: ctx(),
      lineKind: "addon",
      itemId: "addon-clouds",
    });
    assert.equal(r.payer, "venue");
    assert.equal(r.source, "override");
  });

  it("resolves untagged lines via rules at read time", () => {
    const r = effectivePayer({
      storedPayer: null,
      payerSource: null,
      ctx: ctx(),
      lineKind: "package",
      itemId: UNCAT_PKG,
    });
    assert.equal(r.payer, "venue");
    assert.equal(r.source, "rule");
  });

  it("detects MCP override conflicts", () => {
    assert.equal(overrideConflictsWithRule("client", "venue"), true);
    assert.equal(overrideConflictsWithRule("client", "client"), false);
  });
});
