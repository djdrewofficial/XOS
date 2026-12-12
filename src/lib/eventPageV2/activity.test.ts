import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ACTIVITY_PAGE_SIZE,
  activityPageCount,
  activityRange,
  activityWhenRange,
  filterActivityLogs,
  pageActivityLogs,
  parseActivityFilter,
} from "./activity.ts";

const logs = [
  { id: "1", created_at: "2026-06-01T12:00:00.000Z", actor: "Drew", action: "Updated status" },
  { id: "2", created_at: "2026-06-01T13:00:00.000Z", actor: "Camila", action: "Sent contract" },
  { id: "3", created_at: "2026-06-02T09:00:00.000Z", actor: "Drew", action: "Added payment" },
  { id: "4", created_at: "2026-06-03T09:00:00.000Z", actor: "System", action: "Email delivered" },
];

describe("activity filters", () => {
  it("parses who/what/when/page with defaults", () => {
    assert.deepEqual(parseActivityFilter({}), { who: "", what: "", when: "", page: 1 });
    assert.deepEqual(parseActivityFilter({ who: " Drew ", what: "pay", when: "2026-06-01", page: "2" }), {
      who: "Drew",
      what: "pay",
      when: "2026-06-01",
      page: 2,
    });
    assert.equal(parseActivityFilter({ when: "not-a-date" }).when, "");
    assert.equal(parseActivityFilter({ page: "0" }).page, 1);
    assert.equal(parseActivityFilter({ page: "nope" }).page, 1);
  });

  it("filters by who, what (case-insensitive), and calendar day", () => {
    assert.equal(filterActivityLogs(logs, { who: "Drew", what: "", when: "" }).length, 2);
    assert.equal(filterActivityLogs(logs, { who: "", what: "contract", when: "" }).length, 1);
    assert.equal(filterActivityLogs(logs, { who: "", what: "", when: "2026-06-01" }).length, 2);
    assert.equal(filterActivityLogs(logs, { who: "Drew", what: "payment", when: "2026-06-02" }).length, 1);
  });

  it("pages newest-first slices with a stable range", () => {
    assert.deepEqual(activityRange(1, 2), { from: 0, to: 1 });
    assert.deepEqual(activityRange(2, 2), { from: 2, to: 3 });
    assert.equal(activityPageCount(0), 1);
    assert.equal(activityPageCount(ACTIVITY_PAGE_SIZE + 1), 2);
    const page1 = pageActivityLogs(logs, 1, 2);
    assert.deepEqual(
      page1.map((l) => l.id),
      ["1", "2"],
    );
  });

  it("builds an inclusive UTC day range for when", () => {
    assert.equal(activityWhenRange("bad"), null);
    assert.deepEqual(activityWhenRange("2026-06-01"), {
      from: "2026-06-01T00:00:00.000Z",
      to: "2026-06-01T23:59:59.999Z",
    });
  });
});
