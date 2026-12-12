import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { overrideLogAction, parsePayerArg, resolvePurchaseOrderLines } from "./mcpPayer.ts";
import type { ResolveContext } from "./types.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const office = readFileSync(join(root, "src/lib/mcp/tools/office.ts"), "utf8");
const payerTools = readFileSync(join(root, "src/lib/mcp/tools/payerTools.ts"), "utf8");

const VENUE = "ed69948b-54d6-4371-a36a-f20e5f496a0a";
const PARTNER = "aaaaaaaa-0000-0000-0000-000000000001";
const ctx: ResolveContext = {
  eventId: "e1",
  venueId: VENUE,
  inquirySourceId: null,
  eventDate: "2026-12-13",
  packageId: null,
  packageCategoryId: null,
  partners: [{ id: PARTNER, kind: "venue", name: "Villa Toscana Miami", venue_id: VENUE, terms_days: 0, due_basis: "after_event", is_active: true }],
  rules: [
    {
      id: "r-addons",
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
  ],
};

describe("MCP payer helpers", () => {
  it("parses payer args", () => {
    assert.equal(parsePayerArg("client"), "client");
    assert.equal(parsePayerArg("venue"), "venue");
    assert.equal(parsePayerArg("other"), null);
    assert.equal(parsePayerArg(null), null);
  });

  it("marks PO lines that go against the rule", () => {
    const lines = resolvePurchaseOrderLines(ctx, [
      { kind: "addon", itemId: "clouds", name: "Clouds", quantity: 1, price: 450 },
      { kind: "addon", itemId: "led", name: "LED floor", quantity: 1, price: 2100, requestedPayer: "venue", reason: "Villa BEO" },
      { kind: "addon", itemId: "uplights", name: "Uplights", quantity: 1, price: 300, requestedPayer: "client" },
    ]);
    assert.deepEqual(
      lines.map((l) => [l.payer, l.payer_source, l.needsConfirm]),
      [
        ["client", "rule", false],
        ["venue", "override", true],
        ["client", "rule", false],
      ],
    );
  });

  it("override log text names the line, both payers and the reason", () => {
    assert.equal(overrideLogAction({ lineLabel: "package", from: "venue", to: "client", reason: "Couple pays" }), "Payer on package: venue → client (Couple pays)");
  });
});

describe("MCP payer tool wiring (flag-off safety, no agent self-approval)", () => {
  it("events_add_addon / events_update_financials take no payer args (overrides go through events_set_line_payer)", () => {
    const addAddon = office.slice(office.indexOf('name: "events_add_addon"'), office.indexOf('name: "events_add_addon"') + 1500);
    assert.doesNotMatch(addAddon.slice(addAddon.indexOf("inputSchema")), /payer|confirm: \{/);
    assert.match(addAddon, /return \{ ok: true \};/);
    const fin = office.slice(office.indexOf('name: "events_update_financials"'), office.indexOf('name: "events_assign_staff"'));
    assert.doesNotMatch(fin, /package_payer|fees_payer|confirm: \{/);
  });

  it("payments_add returns the classic shape and lets the server decide the payer", () => {
    const pay = office.slice(office.indexOf('name: "payments_add"'), office.indexOf('name: "payments_add"') + 2500);
    assert.match(pay, /return \{ ok: true \};/);
    assert.match(pay, /decidePaymentPayer/);
    assert.doesNotMatch(pay, /billing_partner_id/);
  });

  it("every payer write tool is human-confirmed and none trusts an agent-supplied confirm flag", () => {
    for (const name of ["events_set_line_payer", "events_add_purchase_order"]) {
      const at = payerTools.indexOf(`name: "${name}"`);
      assert.ok(at > 0, name);
      assert.match(payerTools.slice(at, at + 600), /confirm: true/);
    }
    assert.doesNotMatch(payerTools, /args\.confirm|confirm: \{ type/);
  });

  it("the PO tool replays an existing PO number instead of inserting again, and inserts lines in one batch with rollback", () => {
    const exec = payerTools.slice(payerTools.indexOf('name: "events_add_purchase_order"'));
    assert.match(exec, /const existing = await existingOrder\(admin, eventId, poNumber\);\s+if \(existing\) return orderResult\(admin, eventId, existing, true\);/);
    assert.match(exec, /orderErr\.code === "23505"/);
    assert.match(exec, /from\("event_addons"\)\.insert\(rows\)/);
    assert.match(exec, /from\("billing_orders"\)\.delete\(\)\.eq\("id", order\.id\)/);
  });
});
