import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { paymentMethodKind, splitEventMoney, type EventMoneyLine, type EventMoneyPayment } from "./eventMoney.ts";
import type { BillingPartner, BillingPayerRule, ResolveContext } from "./types.ts";

const VENUE = "ed69948b-54d6-4371-a36a-f20e5f496a0a";
const VILLA_CAT = "f70e6042-f9e0-4146-a0be-2bb882cd8f49";
const UNCAT = "06788a47-21e8-4c45-95e4-cb4bc3d4a5b1";
const XPERIENCE = "006a8d46-0000-0000-0000-000000000000";
const PARTNER = "aaaaaaaa-0000-0000-0000-000000000001";

const partners: BillingPartner[] = [
  { id: PARTNER, kind: "venue", name: "Villa Toscana Miami", venue_id: VENUE, terms_days: 0, due_basis: "after_event", is_active: true },
];
const rule = (r: Partial<BillingPayerRule>): BillingPayerRule => ({
  id: r.id ?? "r",
  billing_partner_id: PARTNER,
  venue_id: VENUE,
  inquiry_source_id: null,
  line_kind: "any",
  package_id: null,
  package_category_id: null,
  addon_id: null,
  addon_category_id: null,
  payer: "venue",
  priority: 100,
  effective_from: null,
  effective_to: null,
  is_active: true,
  notes: null,
  ...r,
});
const rules = [
  rule({ id: "cat", line_kind: "package", package_category_id: VILLA_CAT, payer: "venue", priority: 10 }),
  rule({ id: "uncat", line_kind: "package", package_id: UNCAT, payer: "venue", priority: 15 }),
  rule({ id: "addons", line_kind: "addon", payer: "client", priority: 50 }),
  rule({ id: "fees", line_kind: "fees", payer: "client", priority: 60 }),
];
const villa = (packageId: string, packageCategoryId: string | null): ResolveContext => ({
  eventId: "e1",
  venueId: VENUE,
  inquirySourceId: null,
  eventDate: "2026-12-13",
  packageId,
  packageCategoryId,
  rules,
  partners,
});
const pkg = (amount: number, itemId: string, extra: Partial<EventMoneyLine> = {}): EventMoneyLine => ({ key: "package", kind: "package", itemId, amount, ...extra });
const fees = (amount: number): EventMoneyLine => ({ key: "fees", kind: "fees", itemId: null, amount });
const addon = (key: string, amount: number, extra: Partial<EventMoneyLine> = {}): EventMoneyLine => ({ key, kind: "addon", itemId: "led", amount, ...extra });
const pay = (key: string, amount: number, method: string, extra: Partial<EventMoneyPayment> = {}): EventMoneyPayment => ({ key, amount, method, status: "approved", ...extra });

describe("paymentMethodKind (mirrors xos_payment_method_kind)", () => {
  it("buckets every spelling seen in production", () => {
    for (const m of ["Zelle", "zelle", "Zelle - Xpess Acct", "Zelle - Drew Acct", "PayPal", "paypal", "PayPal Invoice", "Stripe.Com", "Stripe.Com - Apple Pay", "Credit Card"]) {
      assert.equal(paymentMethodKind(m), "electronic", m);
    }
    assert.equal(paymentMethodKind("Check"), "check");
    assert.equal(paymentMethodKind("check #1042"), "check");
    assert.equal(paymentMethodKind("Cash"), "cash");
    assert.equal(paymentMethodKind("Other"), "other");
    assert.equal(paymentMethodKind(null), "other");
  });
});

describe("splitEventMoney", () => {
  it("Villa Toscana Packages category → venue; add-on → client; fees → client", () => {
    const s = splitEventMoney({
      ctx: villa(XPERIENCE, VILLA_CAT),
      lines: [pkg(2450, XPERIENCE), fees(150), addon("a1", 450)],
      discountAmount: 0,
      payments: [],
    });
    assert.equal(s.linePayers.get("package"), "venue");
    assert.equal(s.linePayers.get("a1"), "client");
    assert.equal(s.linePayers.get("fees"), "client");
    assert.equal(s.clientCharges, 600);
    assert.equal(s.venueCharges, 2450);
    assert.equal(s.rows.find((r) => r.payer === "venue")?.billingPartnerId, PARTNER);
  });

  it("uncategorized Toscana Xpress Package (06788a47) → venue", () => {
    const s = splitEventMoney({ ctx: villa(UNCAT, null), lines: [pkg(1400, UNCAT), fees(0)], discountAmount: 0, payments: [] });
    assert.equal(s.linePayers.get("package"), "venue");
  });

  it("per-line venue override on an add-on wins over the client rule", () => {
    const s = splitEventMoney({
      ctx: villa(UNCAT, null),
      lines: [pkg(1400, UNCAT), addon("a1", 450, { storedPayer: "venue", payerSource: "override" })],
      discountAmount: 0,
      payments: [],
    });
    assert.equal(s.linePayers.get("a1"), "venue");
    assert.equal(s.venueCharges, 1850);
  });

  it("untagged check → venue only when the event has venue charges; Zelle / PayPal → client", () => {
    const s = splitEventMoney({
      ctx: villa(UNCAT, null),
      lines: [pkg(1400, UNCAT), addon("a1", 450)],
      discountAmount: 0,
      payments: [pay("p1", 1400, "Check"), pay("p2", 200, "Zelle - Xpess Acct"), pay("p3", 250, "PayPal")],
    });
    assert.equal(s.paymentPayers.get("p1"), "venue");
    assert.equal(s.paymentPayers.get("p2"), "client");
    assert.equal(s.venueBalance, 0);
    assert.equal(s.clientBalance, 0);

    const normal = splitEventMoney({
      ctx: { ...villa("std", null), venueId: null },
      lines: [pkg(2000, "std")],
      discountAmount: 0,
      payments: [pay("p1", 500, "Check")],
    });
    assert.equal(normal.paymentPayers.get("p1"), "client");
    assert.equal(normal.clientBalance, 1500);
    assert.equal(normal.venueCharges, 0);
  });

  it("client + venue always equals the classic total (discount spills to venue only past client charges)", () => {
    const cases = [
      { d: 0, addons: [450] },
      { d: 100, addons: [450] },
      { d: 600, addons: [450] },
      { d: 333.33, addons: [0.1, 0.2] },
      { d: 50, addons: [] },
    ];
    for (const c of cases) {
      const lines = [pkg(1400.01, UNCAT), fees(25.5), ...c.addons.map((a, i) => addon(`a${i}`, a))];
      const payments = [pay("p1", 700.005, "Check"), pay("p2", 10.1, "Zelle"), pay("p3", 99, "Cash", { status: "pending" })];
      const s = splitEventMoney({ ctx: villa(UNCAT, null), lines, discountAmount: c.d, payments });
      const classicTotal = lines.reduce((t, l) => t + l.amount, 0) - c.d;
      const classicPaid = 700.005 + 10.1;
      assert.ok(Math.abs(s.clientCharges + s.venueCharges - classicTotal) < 0.011, JSON.stringify(c));
      assert.ok(Math.abs(s.clientBalance + s.venueBalance - (classicTotal - classicPaid)) < 0.021, JSON.stringify(c));
      assert.ok(s.clientCharges >= -0.001, "client charges never negative while venue lines can absorb the discount");
    }
  });

  it("ignores pending and deleted payments in paid, and counts refunds (negative) correctly", () => {
    const s = splitEventMoney({
      ctx: { ...villa("std", null), venueId: null },
      lines: [pkg(1000, "std")],
      discountAmount: 0,
      payments: [
        pay("p1", 1000, "Zelle"),
        pay("p2", -200, "Zelle"),
        pay("p3", 500, "Zelle", { status: "pending" }),
        pay("p4", 500, "Zelle", { deletedAt: "2026-01-01" }),
      ],
    });
    assert.equal(s.clientPaid, 800);
    assert.equal(s.clientBalance, 200);
  });

  it("a stored venue payer on a payment wins even without venue charges", () => {
    const s = splitEventMoney({
      ctx: villa(UNCAT, null),
      lines: [pkg(1400, UNCAT)],
      discountAmount: 0,
      payments: [pay("p1", 300, "Zelle", { storedPayer: "venue", billingPartnerId: PARTNER })],
    });
    assert.equal(s.venuePaid, 300);
    assert.equal(s.clientPaid, 0);
  });

  it("inactive partner's rules are ignored → client", () => {
    const s = splitEventMoney({
      ctx: { ...villa(UNCAT, null), partners: [{ ...partners[0], is_active: false }] },
      lines: [pkg(1400, UNCAT)],
      discountAmount: 0,
      payments: [],
    });
    assert.equal(s.linePayers.get("package"), "client");
  });
});
