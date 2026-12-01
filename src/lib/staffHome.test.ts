import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildDayShiftHandoffPunches,
  findOpenPunch,
  findOpenPunchEventStaffId,
  formatDurationHoursMinutes,
  nyDateTimeToIso,
  nyToday,
  pickClockInAssignment,
  refuseSecondOpenClockIn,
  type PunchRowLite,
  type StaffHomeAssignment,
} from "./staffHome.ts";

function asg(
  over: Partial<StaffHomeAssignment> & Pick<StaffHomeAssignment, "eventStaffId" | "eventId" | "eventDate">,
): StaffHomeAssignment {
  return {
    role: "DJ",
    assignStart: null,
    assignEnd: null,
    eventSetup: null,
    eventStart: "18:00:00",
    eventEnd: "22:00:00",
    eventName: "Gig",
    ...over,
  };
}

describe("nyToday is Eastern", () => {
  it("returns America/New_York calendar date (not server local)", () => {
    // 2026-07-01 03:30 UTC is still 2026-06-30 evening in Eastern (EDT).
    const lateUtc = new Date("2026-07-01T03:30:00Z");
    assert.equal(nyToday(lateUtc), "2026-06-30");
    // Midday Eastern.
    assert.equal(nyToday(new Date("2026-07-01T16:00:00Z")), "2026-07-01");
  });

  it("page.tsx uses staff home for field staff and nyToday path (not widgets todayStr)", () => {
    const page = readFileSync(join(process.cwd(), "src/app/(app)/page.tsx"), "utf8");
    assert.match(page, /me\?\.fieldStaff/);
    assert.match(page, /loadStaffHome|StaffHomeView/);
    assert.doesNotMatch(page, /todayStr/);
    const widgets = readFileSync(join(process.cwd(), "src/components/dashboard/widgets.tsx"), "utf8");
    assert.match(widgets, /function todayStr/);
  });
});

describe("pickClockInAssignment", () => {
  it("picks the first today assignment whose end has not passed", () => {
    const a = asg({
      eventStaffId: "a",
      eventId: "ea",
      eventDate: "2026-07-01",
      eventStart: "10:00:00",
      eventEnd: "12:00:00",
    });
    const b = asg({
      eventStaffId: "b",
      eventId: "eb",
      eventDate: "2026-07-01",
      eventStart: "14:00:00",
      eventEnd: "18:00:00",
    });
    // 13:00 Eastern on July 1 2026 (EDT = UTC-4) → 17:00Z
    const now = new Date("2026-07-01T17:00:00Z");
    const pick = pickClockInAssignment([a, b], now);
    assert.equal(pick?.eventStaffId, "b");
  });

  it("falls back to the last assignment when all have ended", () => {
    const a = asg({
      eventStaffId: "a",
      eventId: "ea",
      eventDate: "2026-07-01",
      eventStart: "10:00:00",
      eventEnd: "12:00:00",
    });
    const b = asg({
      eventStaffId: "b",
      eventId: "eb",
      eventDate: "2026-07-01",
      eventStart: "14:00:00",
      eventEnd: "16:00:00",
    });
    const now = new Date("2026-07-01T23:00:00Z"); // 19:00 Eastern
    assert.equal(pickClockInAssignment([a, b], now)?.eventStaffId, "b");
  });
});

describe("refuseSecondOpenClockIn / open punch", () => {
  it("refuses a second open Clock in while any punch is unmatched", () => {
    const punches: PunchRowLite[] = [
      { event_staff_id: "a", punch_type: "in", punched_at: "2026-07-01T14:00:00Z" },
    ];
    assert.equal(findOpenPunchEventStaffId(punches), "a");
    assert.match(refuseSecondOpenClockIn(punches) ?? "", /already on the clock/i);
  });

  it("allows Clock in when the prior shift is closed", () => {
    const punches: PunchRowLite[] = [
      { event_staff_id: "a", punch_type: "in", punched_at: "2026-07-01T14:00:00Z" },
      { event_staff_id: "a", punch_type: "out", punched_at: "2026-07-01T18:00:00Z" },
    ];
    assert.equal(findOpenPunchEventStaffId(punches), null);
    assert.equal(refuseSecondOpenClockIn(punches), null);
  });

  it("overnight open punch still shows Clock out only (no second in)", () => {
    const punches: PunchRowLite[] = [
      { event_staff_id: "night", punch_type: "in", punched_at: "2026-06-30T23:00:00Z" },
    ];
    assert.equal(findOpenPunchEventStaffId(punches), "night");
    assert.ok(refuseSecondOpenClockIn(punches));
  });

  it("one open Clock in across event and general shift", () => {
    const eventOpen: PunchRowLite[] = [
      { event_staff_id: "a", staff_shift_id: null, punch_type: "in", punched_at: "2026-07-01T14:00:00Z" },
    ];
    assert.deepEqual(findOpenPunch(eventOpen), { kind: "event", eventStaffId: "a" });
    assert.ok(refuseSecondOpenClockIn(eventOpen));

    const shiftOpen: PunchRowLite[] = [
      { event_staff_id: null, staff_shift_id: "s1", punch_type: "in", punched_at: "2026-07-01T14:00:00Z" },
    ];
    assert.deepEqual(findOpenPunch(shiftOpen), { kind: "shift", staffShiftId: "s1" });
    assert.ok(refuseSecondOpenClockIn(shiftOpen));
    assert.equal(findOpenPunchEventStaffId(shiftOpen), null);

    const closedThenShift: PunchRowLite[] = [
      { event_staff_id: "a", punch_type: "in", punched_at: "2026-07-01T10:00:00Z" },
      { event_staff_id: "a", punch_type: "out", punched_at: "2026-07-01T12:00:00Z" },
      { event_staff_id: null, staff_shift_id: "s1", punch_type: "in", punched_at: "2026-07-01T13:00:00Z" },
    ];
    assert.deepEqual(findOpenPunch(closedThenShift), { kind: "shift", staffShiftId: "s1" });
    assert.ok(refuseSecondOpenClockIn(closedThenShift));
  });
});

describe("one-shift day and multi-event handoff", () => {
  it("one event day: no handoff punches; final out stays on the open assignment", () => {
    const a = asg({
      eventStaffId: "a",
      eventId: "ea",
      eventDate: "2026-07-01",
      eventSetup: "16:00:00",
      eventStart: "18:00:00",
      eventEnd: "22:00:00",
    });
    const realIn = nyDateTimeToIso("2026-07-01", "15:30:00")!;
    const realOut = nyDateTimeToIso("2026-07-01", "22:15:00")!;
    const { handoffs, finalOutAssignment } = buildDayShiftHandoffPunches({
      employeeId: "emp",
      openAssignment: a,
      chainCandidates: [a],
      realInAt: realIn,
      realOutAt: realOut,
    });
    assert.equal(handoffs.length, 0);
    assert.equal(finalOutAssignment.eventStaffId, "a");
  });

  it("two events today: one handoff Out/In at next setup when between real in and out", () => {
    const a = asg({
      eventStaffId: "a",
      eventId: "ea",
      eventDate: "2026-07-01",
      eventSetup: "10:00:00",
      eventStart: "11:00:00",
      eventEnd: "13:00:00",
      eventName: "Brunch",
    });
    const b = asg({
      eventStaffId: "b",
      eventId: "eb",
      eventDate: "2026-07-01",
      eventSetup: "15:00:00",
      eventStart: "16:00:00",
      eventEnd: "20:00:00",
      eventName: "Reception",
    });
    const realIn = nyDateTimeToIso("2026-07-01", "09:30:00")!;
    const realOut = nyDateTimeToIso("2026-07-01", "20:30:00")!;
    const { handoffs, finalOutAssignment } = buildDayShiftHandoffPunches({
      employeeId: "emp",
      openAssignment: a,
      chainCandidates: [a, b],
      realInAt: realIn,
      realOutAt: realOut,
    });
    assert.equal(handoffs.length, 2);
    assert.equal(handoffs[0]!.punchType, "out");
    assert.equal(handoffs[0]!.eventStaffId, "a");
    assert.equal(handoffs[1]!.punchType, "in");
    assert.equal(handoffs[1]!.eventStaffId, "b");
    assert.equal(handoffs[0]!.punchedAt, handoffs[1]!.punchedAt);
    assert.equal(handoffs[0]!.punchedAt, nyDateTimeToIso("2026-07-01", "15:00:00"));
    assert.equal(finalOutAssignment.eventStaffId, "b");
  });

  it("three events today: chains Out/In at each setup between real in and out", () => {
    const a = asg({
      eventStaffId: "a",
      eventId: "ea",
      eventDate: "2026-07-01",
      eventSetup: "09:00:00",
      eventStart: "10:00:00",
      eventEnd: "12:00:00",
    });
    const b = asg({
      eventStaffId: "b",
      eventId: "eb",
      eventDate: "2026-07-01",
      eventSetup: "13:00:00",
      eventStart: "14:00:00",
      eventEnd: "16:00:00",
    });
    const c = asg({
      eventStaffId: "c",
      eventId: "ec",
      eventDate: "2026-07-01",
      eventSetup: "18:00:00",
      eventStart: "19:00:00",
      eventEnd: "22:00:00",
    });
    const realIn = nyDateTimeToIso("2026-07-01", "08:30:00")!;
    const realOut = nyDateTimeToIso("2026-07-01", "22:30:00")!;
    const { handoffs, finalOutAssignment } = buildDayShiftHandoffPunches({
      employeeId: "emp",
      openAssignment: a,
      chainCandidates: [c, a, b], // unsorted on purpose
      realInAt: realIn,
      realOutAt: realOut,
    });
    assert.equal(handoffs.length, 4);
    assert.deepEqual(
      handoffs.map((h) => [h.eventStaffId, h.punchType]),
      [
        ["a", "out"],
        ["b", "in"],
        ["b", "out"],
        ["c", "in"],
      ],
    );
    assert.equal(handoffs[0]!.punchedAt, nyDateTimeToIso("2026-07-01", "13:00:00"));
    assert.equal(handoffs[2]!.punchedAt, nyDateTimeToIso("2026-07-01", "18:00:00"));
    assert.equal(finalOutAssignment.eventStaffId, "c");
  });

  it("clock out before next setup leaves later event with no punches", () => {
    const a = asg({
      eventStaffId: "a",
      eventId: "ea",
      eventDate: "2026-07-01",
      eventSetup: "10:00:00",
      eventStart: "11:00:00",
      eventEnd: "13:00:00",
    });
    const b = asg({
      eventStaffId: "b",
      eventId: "eb",
      eventDate: "2026-07-01",
      eventSetup: "16:00:00",
      eventStart: "17:00:00",
      eventEnd: "21:00:00",
    });
    const realIn = nyDateTimeToIso("2026-07-01", "09:45:00")!;
    const realOut = nyDateTimeToIso("2026-07-01", "13:30:00")!; // before B setup
    const { handoffs, finalOutAssignment } = buildDayShiftHandoffPunches({
      employeeId: "emp",
      openAssignment: a,
      chainCandidates: [a, b],
      realInAt: realIn,
      realOutAt: realOut,
    });
    assert.equal(handoffs.length, 0);
    assert.equal(finalOutAssignment.eventStaffId, "a");
  });

  it("uses start time when setup is missing", () => {
    const a = asg({
      eventStaffId: "a",
      eventId: "ea",
      eventDate: "2026-07-01",
      eventSetup: null,
      eventStart: "10:00:00",
      eventEnd: "12:00:00",
    });
    const b = asg({
      eventStaffId: "b",
      eventId: "eb",
      eventDate: "2026-07-01",
      eventSetup: null,
      eventStart: "14:00:00",
      eventEnd: "18:00:00",
    });
    const realIn = nyDateTimeToIso("2026-07-01", "09:00:00")!;
    const realOut = nyDateTimeToIso("2026-07-01", "18:00:00")!;
    const { handoffs } = buildDayShiftHandoffPunches({
      employeeId: "emp",
      openAssignment: a,
      chainCandidates: [a, b],
      realInAt: realIn,
      realOutAt: realOut,
    });
    assert.equal(handoffs.length, 2);
    assert.equal(handoffs[0]!.punchedAt, nyDateTimeToIso("2026-07-01", "14:00:00"));
  });

  it("overnight open, clock out before today's first setup: Out stays on last night", () => {
    const night = asg({
      eventStaffId: "night",
      eventId: "en",
      eventDate: "2026-06-30",
      eventSetup: "18:00:00",
      eventStart: "19:00:00",
      eventEnd: "23:30:00",
      eventName: "Late wedding",
    });
    const today = asg({
      eventStaffId: "today",
      eventId: "et",
      eventDate: "2026-07-01",
      eventSetup: "14:00:00",
      eventStart: "15:00:00",
      eventEnd: "20:00:00",
      eventName: "Afternoon",
    });
    const realIn = nyDateTimeToIso("2026-06-30", "17:45:00")!;
    const realOut = nyDateTimeToIso("2026-07-01", "10:00:00")!; // before today's setup
    const { handoffs, finalOutAssignment } = buildDayShiftHandoffPunches({
      employeeId: "emp",
      openAssignment: night,
      chainCandidates: [night, today],
      realInAt: realIn,
      realOutAt: realOut,
    });
    assert.equal(handoffs.length, 0);
    assert.equal(finalOutAssignment.eventStaffId, "night");
  });

  it("overnight open, clock out after today's first setup: handoff then Out on today", () => {
    const night = asg({
      eventStaffId: "night",
      eventId: "en",
      eventDate: "2026-06-30",
      eventSetup: "18:00:00",
      eventStart: "19:00:00",
      eventEnd: "23:30:00",
      eventName: "Late wedding",
    });
    const today = asg({
      eventStaffId: "today",
      eventId: "et",
      eventDate: "2026-07-01",
      eventSetup: "14:00:00",
      eventStart: "15:00:00",
      eventEnd: "20:00:00",
      eventName: "Afternoon",
    });
    const realIn = nyDateTimeToIso("2026-06-30", "17:45:00")!;
    const realOut = nyDateTimeToIso("2026-07-01", "20:30:00")!;
    const { handoffs, finalOutAssignment } = buildDayShiftHandoffPunches({
      employeeId: "emp",
      openAssignment: night,
      chainCandidates: [today, night],
      realInAt: realIn,
      realOutAt: realOut,
    });
    assert.equal(handoffs.length, 2);
    assert.equal(handoffs[0]!.eventStaffId, "night");
    assert.equal(handoffs[0]!.punchType, "out");
    assert.equal(handoffs[1]!.eventStaffId, "today");
    assert.equal(handoffs[1]!.punchType, "in");
    assert.equal(handoffs[0]!.punchedAt, nyDateTimeToIso("2026-07-01", "14:00:00"));
    assert.equal(finalOutAssignment.eventStaffId, "today");
  });
});

describe("staff home wiring", () => {
  it("selfPunch refuses double open, uses service-role handoff, and undoes on Out failure", () => {
    const src = readFileSync(join(process.cwd(), "src/app/(app)/time-clock/actions.ts"), "utf8");
    assert.match(src, /refuseSecondOpenClockIn|You're already on the clock/);
    assert.match(src, /buildDayShiftHandoffPunches/);
    assert.match(src, /createAdminClient/);
    assert.match(src, /source:\s*["']backfill["']/);
    assert.match(src, /assertNotImpersonating/);
    assert.match(src, /loadAssignmentById|undoHandoffInserts/);
    assert.match(src, /deleted_at/);
  });

  it("event page only offers Clock in when the event is today", () => {
    const page = readFileSync(
      join(process.cwd(), "src/app/(app)/events/[id]/FieldStaffEventPage.tsx"),
      "utf8",
    );
    assert.match(page, /thisEventIsToday/);
    assert.match(page, /thisEventIsToday && clockInTarget/);
  });

  it("on-the-clock card is rendered before today's event cards", () => {
    const view = readFileSync(join(process.cwd(), "src/components/StaffHomeView.tsx"), "utf8");
    const outIdx = view.indexOf('mode="out"');
    const cardsIdx = view.indexOf("data.todayCards.map");
    assert.ok(outIdx > 0 && cardsIdx > 0 && outIdx < cardsIdx);
  });

  it("formats duration as hours and minutes only", () => {
    assert.equal(formatDurationHoursMinutes(0), "0m");
    assert.equal(formatDurationHoursMinutes(45 * 60_000), "45m");
    assert.equal(formatDurationHoursMinutes(2 * 3_600_000), "2h");
    assert.equal(formatDurationHoursMinutes(2 * 3_600_000 + 15 * 60_000), "2h 15m");
  });
});
