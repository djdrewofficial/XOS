import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildDryRunReport, summarizeDryRunPayers } from "./dryRun.ts";

describe("payer_model dry-run report", () => {
  it("classifies package, add-ons, check, electronic, cash, and odd venues", () => {
    const report = buildDryRunReport({
      billingPartnerVenueIds: new Set(["villa"]),
      events: [
        {
          id: "e1",
          name: "Sarah & Gabriel",
          venueId: "villa",
          venueName: "Villa Toscana Miami",
          packageAmount: 1400,
          packagePayer: null,
          addons: [{ id: "a1", name: "Dancing on the Clouds", amount: 450, payer: null }],
          payments: [
            { id: "p1", method: "Check", amount: 1400, payer: null },
            { id: "p2", method: "Zelle", amount: 450, payer: null },
            { id: "p3", method: "Cash", amount: 100, payer: null },
          ],
        },
        {
          id: "e2",
          name: "Odd venue",
          venueId: "other",
          venueName: "Genesis Events",
          packageAmount: 2000,
          packagePayer: null,
          addons: [],
          payments: [],
        },
      ],
    });
    assert.equal(report.counts.venue_paid_package, 2);
    assert.equal(report.counts.venue_paid_addon_client, 1);
    assert.equal(report.counts.check_payment_venue, 1);
    assert.equal(report.counts.electronic_payment_client, 1);
    assert.equal(report.counts.cash_review, 1);
    assert.equal(report.counts.odd_venue_review, 1);
    const sum = summarizeDryRunPayers(report.rows);
    assert.ok(sum.venue >= 2);
    assert.ok(sum.client >= 2);
    assert.ok(sum.review >= 2);
  });
});
