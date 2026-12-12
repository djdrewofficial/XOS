import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ACTIVITY_PAGE_SIZE,
  activityIlikePattern,
  activityPageCount,
  activityRange,
  activityWhenRange,
  clampActivityPage,
  parseActivityFilter,
} from "./activity.ts";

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
    assert.equal(parseActivityFilter({ when: "2026-13-45" }).when, "");
    assert.equal(parseActivityFilter({ page: "0" }).page, 1);
    assert.equal(parseActivityFilter({ page: "-3" }).page, 1);
    assert.equal(parseActivityFilter({ page: "nope" }).page, 1);
    assert.equal(parseActivityFilter({ what: "x".repeat(5000) }).what.length, 200);
  });

  it("matches the What text literally (no wildcard or filter-syntax passthrough)", () => {
    assert.equal(activityIlikePattern("sent contract"), "%sent contract%");
    assert.equal(activityIlikePattern("100%"), "%100\\%%");
    assert.equal(activityIlikePattern("a_b"), "%a\\_b%");
    assert.equal(activityIlikePattern("c:\\x"), "%c:\\\\x%");
    assert.ok(!activityIlikePattern("a*b").slice(1, -1).includes("*"));
    // PostgREST filter syntax stays plain text inside the value (ilike is a single
    // column filter, not an or=() string, so commas/parens cannot add conditions).
    assert.equal(activityIlikePattern("x,or(id.eq.1)"), "%x,or(id.eq.1)%");
  });
});

describe("activity paging", () => {
  it("pages newest-first with a stable range", () => {
    assert.deepEqual(activityRange(1), { from: 0, to: ACTIVITY_PAGE_SIZE - 1 });
    assert.deepEqual(activityRange(2, 2), { from: 2, to: 3 });
    assert.deepEqual(activityRange(0, 10), { from: 0, to: 9 });
    assert.equal(activityPageCount(0), 1);
    assert.equal(activityPageCount(ACTIVITY_PAGE_SIZE), 1);
    assert.equal(activityPageCount(ACTIVITY_PAGE_SIZE + 1), 2);
  });

  it("clamps a stale page past the end to the last real page", () => {
    assert.equal(clampActivityPage(9, 120, 50), 3);
    assert.equal(clampActivityPage(2, 0, 50), 1);
    assert.equal(clampActivityPage(2, 75, 50), 2);
    assert.equal(clampActivityPage(-1, 75, 50), 1);
  });
});

describe("activity When range (company timezone)", () => {
  it("rejects malformed days", () => {
    assert.equal(activityWhenRange("bad"), null);
  });

  it("covers the local New York day in summer (EDT, UTC-4)", () => {
    assert.deepEqual(activityWhenRange("2026-06-01", "America/New_York"), {
      from: "2026-06-01T04:00:00.000Z",
      to: "2026-06-02T04:00:00.000Z",
    });
  });

  it("covers the local New York day in winter (EST, UTC-5)", () => {
    assert.deepEqual(activityWhenRange("2026-12-11", "America/New_York"), {
      from: "2026-12-11T05:00:00.000Z",
      to: "2026-12-12T05:00:00.000Z",
    });
  });

  it("handles the DST switch day (23-hour day)", () => {
    const r = activityWhenRange("2026-03-08", "America/New_York")!;
    assert.equal(r.from, "2026-03-08T05:00:00.000Z");
    assert.equal(r.to, "2026-03-09T04:00:00.000Z");
  });

  it("an 11pm local entry lands on its local day, not the next UTC day", () => {
    const r = activityWhenRange("2026-06-01", "America/New_York")!;
    const lateNight = "2026-06-02T03:00:00.000Z"; // 11pm EDT on June 1
    assert.ok(lateNight >= r.from && lateNight < r.to);
  });

  it("falls back to New York for an invalid timezone and supports UTC", () => {
    assert.deepEqual(activityWhenRange("2026-06-01", "Not/AZone"), activityWhenRange("2026-06-01", "America/New_York"));
    assert.deepEqual(activityWhenRange("2026-06-01", "UTC"), {
      from: "2026-06-01T00:00:00.000Z",
      to: "2026-06-02T00:00:00.000Z",
    });
  });
});
