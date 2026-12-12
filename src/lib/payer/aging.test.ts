import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ageBucketFor, buildReceivableRow, dueOnAfterEvent, summarizeAging } from "./aging.ts";

describe("receivables aging", () => {
  it("due after event with net 0 is the event date", () => {
    assert.equal(dueOnAfterEvent("2026-12-13", 0), "2026-12-13");
    assert.equal(dueOnAfterEvent("2026-12-13", 30), "2027-01-12");
  });

  it("buckets open balances by days past due", () => {
    assert.equal(ageBucketFor({ openBalance: 100, dueOn: "2026-12-20", today: "2026-12-10" }).bucket, "not_due");
    assert.equal(ageBucketFor({ openBalance: 100, dueOn: "2026-11-20", today: "2026-12-10" }).bucket, "1_30");
    assert.equal(ageBucketFor({ openBalance: 100, dueOn: "2026-10-26", today: "2026-12-10" }).bucket, "31_60");
    assert.equal(ageBucketFor({ openBalance: 100, dueOn: "2026-08-01", today: "2026-12-10" }).bucket, "60_plus");
    assert.equal(ageBucketFor({ openBalance: 0, dueOn: "2026-08-01", today: "2026-12-10" }).bucket, "paid");
  });

  it("summarizes partner receivables", () => {
    const rows = [
      buildReceivableRow({
        billingPartnerId: "p",
        partnerName: "Villa Toscana Miami",
        eventId: "e1",
        eventName: "A",
        eventDate: "2026-08-01",
        termsDays: 0,
        amount: 1400,
        paid: 0,
        today: "2026-12-10",
      }),
      buildReceivableRow({
        billingPartnerId: "p",
        partnerName: "Villa Toscana Miami",
        eventId: "e2",
        eventName: "B",
        eventDate: "2026-12-20",
        termsDays: 0,
        amount: 500,
        paid: 0,
        today: "2026-12-10",
      }),
    ];
    const s = summarizeAging(rows);
    assert.equal(s["60_plus"], 1400);
    assert.equal(s.not_due, 500);
  });
});
