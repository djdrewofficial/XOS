import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DRY_RUN_SECTION_LABELS, mapSqlDryRunRows, summarizeDryRunPayers } from "./dryRun.ts";

describe("payer_model dry-run report mapping", () => {
  it("maps SQL rows, counts sections, and summarises proposed payers", () => {
    const report = mapSqlDryRunRows([
      { section: "venue_paid_package", event_id: "e1", event_name: "A", detail: "Toscana Xpress Package", proposed_payer: "venue", amount: "1400.00" },
      { section: "venue_paid_addon_client", event_id: "e1", event_name: "A", detail: "Dancing on the Clouds", proposed_payer: "client", amount: 450 },
      { section: "check_payment_venue", event_id: "e1", event_name: "A", detail: "Check", proposed_payer: "venue", amount: 1400 },
      { section: "cash_review", event_id: "e1", event_name: "A", detail: "Cash", proposed_payer: null, amount: 100 },
    ]);
    assert.equal(report.counts.venue_paid_package, 1);
    assert.equal(report.counts.cash_review, 1);
    assert.equal(report.rows[0].amount, 1400);
    assert.deepEqual(summarizeDryRunPayers(report.rows), { venue: 2, client: 1, review: 1 });
  });

  it("has a label for every section the SQL function emits", () => {
    for (const s of [
      "venue_paid_package",
      "venue_paid_fees_client",
      "venue_paid_addon_client",
      "check_payment_venue",
      "electronic_payment_client",
      "cash_review",
      "check_review_no_partner",
      "odd_venue_review",
      "partner_venue_unflagged_review",
      "venue_paid_schedule_review",
    ]) {
      assert.ok(DRY_RUN_SECTION_LABELS[s], s);
    }
  });
});
