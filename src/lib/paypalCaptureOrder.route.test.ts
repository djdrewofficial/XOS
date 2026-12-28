import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const captureSrc = readFileSync(join(root, "src/app/api/paypal/capture-order/route.ts"), "utf8");
const createSrc = readFileSync(join(root, "src/app/api/paypal/create-order/route.ts"), "utf8");
const proposalSrc = readFileSync(join(root, "src/app/proposal/[token]/actions.ts"), "utf8");
const mig = readFileSync(join(root, "supabase/migrations/00271_proposal_venue_paypal_orders.sql"), "utf8");
const rollback = readFileSync(
  join(root, "supabase/migrations/rollback/00271_proposal_venue_paypal_orders_down.sql"),
  "utf8",
);

describe("capture-order route (audit P4 wiring)", () => {
  it("rechecks freshness via assertPaypalOrderFresh before capturePaypalOrder", () => {
    const freshAt = captureSrc.indexOf("assertPaypalOrderFresh");
    const captureAt = captureSrc.indexOf("capturePaypalOrder(orderId)");
    assert.ok(freshAt > 0, "must import/call assertPaypalOrderFresh");
    assert.ok(captureAt > freshAt, "freshness check must run before capture");
    assert.match(captureSrc, /getPaypalOrder/);
    assert.match(captureSrc, /stale_rejected/);
    assert.match(captureSrc, /fee_pct/);
  });

  it("create-order persists fee_pct on paypal_orders", () => {
    assert.match(createSrc, /paypal_orders/);
    assert.match(createSrc, /fee_pct:\s*feePct/);
    assert.match(createSrc, /base_amount:\s*base/);
    assert.match(createSrc, /charged_amount:\s*charge/);
  });
});

describe("proposal confirm action (audit B1 wiring)", () => {
  it("gates signed/unpriced before venue or event writes", () => {
    // Call sites (not imports): gate runs, then venue plan / timing writes.
    const gateCallAt = proposalSrc.indexOf("proposalConfirmGate({");
    const venuePlanCallAt = proposalSrc.indexOf("planProposalVenueWrite({");
    const eventTimingAt = proposalSrc.indexOf("event timing update");
    assert.ok(gateCallAt > 0, "must call proposalConfirmGate");
    assert.ok(venuePlanCallAt > gateCallAt, "venue write must come after the gate");
    assert.ok(eventTimingAt > gateCallAt, "event update must come after the gate");
    assert.match(proposalSrc, /clientVenueEventPatch/);
    assert.doesNotMatch(proposalSrc, /\.from\("venues"\)\.update/);
  });
});

describe("migration 00271", () => {
  it("adds client_venue_* columns and paypal_orders with fee_pct", () => {
    assert.match(mig, /client_venue_name/);
    assert.match(mig, /create table if not exists public\.paypal_orders/);
    assert.match(mig, /fee_pct numeric/);
    assert.match(mig, /stale_rejected/);
    assert.match(rollback, /drop table if exists public\.paypal_orders/);
    assert.match(rollback, /drop column if exists client_venue_name/);
  });
});
