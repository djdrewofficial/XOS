import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isGearCaseOverdue, nextCalendarDay, noonInZone } from "./overdue.ts";

describe("nextCalendarDay", () => {
  it("rolls month boundaries", () => {
    assert.equal(nextCalendarDay("2026-01-31"), "2026-02-01");
    assert.equal(nextCalendarDay("2026-12-31"), "2027-01-01");
  });
});

describe("isGearCaseOverdue", () => {
  it("is false when still checked in or never checked out", () => {
    assert.equal(
      isGearCaseOverdue({
        eventDate: "2026-06-01",
        checkedOutAt: null,
        checkedInAt: null,
        now: "2026-06-03T18:00:00Z",
      }),
      false,
    );
    assert.equal(
      isGearCaseOverdue({
        eventDate: "2026-06-01",
        checkedOutAt: "2026-06-01T18:00:00Z",
        checkedInAt: "2026-06-02T10:00:00Z",
        now: "2026-06-03T18:00:00Z",
      }),
      false,
    );
  });

  it("becomes overdue at noon the next day (Eastern)", () => {
    const eventDate = "2026-06-01"; // EDT (UTC-4)
    const deadline = noonInZone(nextCalendarDay(eventDate), "America/New_York");
    assert.equal(
      isGearCaseOverdue({
        eventDate,
        checkedOutAt: "2026-06-01T20:00:00Z",
        checkedInAt: null,
        now: new Date(deadline.getTime() - 60_000),
      }),
      false,
    );
    assert.equal(
      isGearCaseOverdue({
        eventDate,
        checkedOutAt: "2026-06-01T20:00:00Z",
        checkedInAt: null,
        now: new Date(deadline.getTime() + 60_000),
      }),
      true,
    );
  });

  it("uses the right offset on DST change days and in winter", () => {
    // Sat 2027-03-13 event → Sun 03-14 (spring forward) noon EDT = 16:00Z
    assert.equal(noonInZone(nextCalendarDay("2027-03-13")).toISOString(), "2027-03-14T16:00:00.000Z");
    // Sat 2027-11-06 event → Sun 11-07 (fall back) noon EST = 17:00Z
    assert.equal(noonInZone(nextCalendarDay("2027-11-06")).toISOString(), "2027-11-07T17:00:00.000Z");
    // Year end rollover in winter
    assert.equal(noonInZone(nextCalendarDay("2026-12-31")).toISOString(), "2027-01-01T17:00:00.000Z");
    // A late-night Saturday checkout (after midnight UTC) is not overdue Sunday morning.
    assert.equal(
      isGearCaseOverdue({
        eventDate: "2027-11-06",
        checkedOutAt: "2027-11-07T03:30:00Z",
        checkedInAt: null,
        now: "2027-11-07T16:59:00Z",
      }),
      false,
    );
  });
});
