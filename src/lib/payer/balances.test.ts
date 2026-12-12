import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { balancesByPayer, clientBalance, venueBalance } from "./balances.ts";
import type { BillingPartner, BillingPayerRule, ResolveContext } from "./types.ts";

const VENUE = "ed69948b-54d6-4371-a36a-f20e5f496a0a";
const UNCAT = "06788a47-21e8-4c45-95e4-cb4bc3d4a5b1";
const PARTNER = "aaaaaaaa-0000-0000-0000-000000000001";

const partners: BillingPartner[] = [
  {
    id: PARTNER,
    kind: "venue",
    name: "Villa Toscana Miami",
    venue_id: VENUE,
    terms_days: 0,
    due_basis: "after_event",
    is_active: true,
  },
];

const rules: BillingPayerRule[] = [
  {
    id: "r1",
    billing_partner_id: PARTNER,
    venue_id: VENUE,
    inquiry_source_id: null,
    line_kind: "package",
    package_id: UNCAT,
    package_category_id: null,
    addon_id: null,
    addon_category_id: null,
    payer: "venue",
    priority: 15,
    effective_from: null,
    effective_to: null,
    is_active: true,
    notes: "uncat",
  },
  {
    id: "r2",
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
    notes: "addon",
  },
];

const ctx: ResolveContext = {
  eventId: "e1",
  venueId: VENUE,
  inquirySourceId: null,
  eventDate: "2026-12-13",
  packageId: UNCAT,
  packageCategoryId: null,
  rules,
  partners,
};

describe("balancesByPayer", () => {
  it("splits Sarah & Gabriel style: venue package + client add-on + Zelle", () => {
    const rows = balancesByPayer({
      ctx,
      lines: [
        { kind: "package", amount: 1400, itemId: UNCAT },
        { kind: "addon", amount: 450, itemId: "clouds" },
      ],
      payments: [{ amount: 450, status: "approved", method: "Zelle", storedPayer: "client" }],
      inferUntaggedPayments: true,
    });
    assert.equal(clientBalance(rows), 0);
    assert.equal(venueBalance(rows), 1400);
  });

  it("attributes Check payments to venue when inferred", () => {
    const rows = balancesByPayer({
      ctx,
      lines: [{ kind: "package", amount: 1400, itemId: UNCAT }],
      payments: [{ amount: 1400, status: "approved", method: "Check" }],
      inferUntaggedPayments: true,
    });
    assert.equal(venueBalance(rows), 0);
    assert.equal(clientBalance(rows), 0);
  });

  it("keeps discounts on the client side", () => {
    const rows = balancesByPayer({
      ctx: { ...ctx, venueId: null, packageId: "std", packageCategoryId: null, rules: [] },
      lines: [
        { kind: "package", amount: 2000, itemId: "std" },
        { kind: "discount", amount: 200 },
      ],
      payments: [],
    });
    assert.equal(clientBalance(rows), 1800);
  });
});
