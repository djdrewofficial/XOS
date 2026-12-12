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
});
