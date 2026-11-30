import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assignmentInRange,
  buildScheduleSendPreview,
  collectScheduleLines,
  defaultScheduleRange,
  isWorkingScheduleEvent,
  recipientsToSend,
  type ScheduleAssignment,
  type ScheduleEmployee,
} from "./staffSchedule.ts";

const emp = (over: Partial<ScheduleEmployee> & { id: string }): ScheduleEmployee => ({
  first_name: "Alex",
  last_name: "DJ",
  stage_name: null,
  email: "alex@xpressdjs.com",
  phone: "+13055551212",
  is_active: true,
  ...over,
});

function assignment(
  employeeId: string,
  over: Partial<NonNullable<ScheduleAssignment["event"]>> & { id: string; event_date: string },
  role: string | null = "DJ",
): ScheduleAssignment {
  return {
    employee_id: employeeId,
    role,
    event: {
      name: "Villa Wedding",
      start_time: "18:00:00",
      archived_at: null,
      status: { counts_availability: true, is_booked_group: true, name: "Booked" },
      venue: { name: "Villa Toscana" },
      ...over,
    },
  };
}

describe("defaultScheduleRange", () => {
  it("returns today through +6 days", () => {
    assert.deepEqual(defaultScheduleRange("2026-07-01"), {
      from: "2026-07-01",
      to: "2026-07-07",
    });
  });
});

describe("isWorkingScheduleEvent / assignmentInRange", () => {
  it("excludes archived, leads, and cancelled; keeps booked/availability", () => {
    assert.equal(
      isWorkingScheduleEvent({
        id: "1",
        name: "X",
        event_date: "2026-07-02",
        start_time: null,
        archived_at: "2026-01-01",
        status: { counts_availability: true, is_booked_group: true },
      }),
      false,
    );
    assert.equal(
      isWorkingScheduleEvent({
        id: "1",
        name: "Lead",
        event_date: "2026-07-02",
        start_time: null,
        status: { counts_availability: false, is_booked_group: false, name: "Lead" },
      }),
      false,
    );
    assert.equal(
      isWorkingScheduleEvent({
        id: "1",
        name: "Booked",
        event_date: "2026-07-02",
        start_time: null,
        status: { counts_availability: true, is_booked_group: false },
      }),
      true,
    );
  });

  it("respects the date window", () => {
    const a = assignment("e1", { id: "ev1", event_date: "2026-07-05" });
    assert.equal(assignmentInRange(a, "2026-07-01", "2026-07-07"), true);
    assert.equal(assignmentInRange(a, "2026-07-06", "2026-07-07"), false);
  });
});

describe("buildScheduleSendPreview / recipientsToSend", () => {
  const employees = [
    emp({ id: "e1", first_name: "Alex", email: "alex@x.com", phone: "+13055551111" }),
    emp({ id: "e2", first_name: "Sam", email: null, phone: "+13055552222" }),
    emp({ id: "e3", first_name: "Pat", email: "pat@x.com", phone: null }),
    emp({ id: "e4", first_name: "Skip", email: null, phone: null }),
    emp({ id: "e5", first_name: "Stopped", email: null, phone: "+13055553333" }),
  ];

  const assignments = [
    assignment("e1", { id: "a", event_date: "2026-07-02" }),
    assignment("e2", { id: "b", event_date: "2026-07-03", name: "Beach Party" }),
    assignment("e3", { id: "c", event_date: "2026-07-04" }),
    assignment("e4", { id: "d", event_date: "2026-07-05" }),
    assignment("e5", { id: "e", event_date: "2026-07-06" }),
    // lead — should not appear
    assignment("e1", {
      id: "lead",
      event_date: "2026-07-02",
      name: "Lead Gig",
      status: { counts_availability: false, is_booked_group: false },
    }),
  ];

  it("selects email/sms channels and skip reasons without sending", () => {
    const lines = collectScheduleLines(assignments, "2026-07-01", "2026-07-07");
    assert.equal(lines.some((l) => l.eventName === "Lead Gig"), false);

    const preview = buildScheduleSendPreview({
      employees,
      lines,
      from: "2026-07-01",
      to: "2026-07-07",
      phoneOptedOutIds: new Set(["e5"]),
    });

    const byId = Object.fromEntries(preview.map((p) => [p.employeeId, p]));
    assert.equal(byId.e1.willEmail, true);
    assert.equal(byId.e1.willSms, true);
    assert.equal(byId.e1.skipReason, null);

    assert.equal(byId.e2.willEmail, false);
    assert.equal(byId.e2.willSms, true);
    assert.match(byId.e2.skipReason ?? "", /No email/);

    assert.equal(byId.e3.willEmail, true);
    assert.equal(byId.e3.willSms, false);

    assert.equal(byId.e4.willEmail, false);
    assert.equal(byId.e4.willSms, false);
    assert.match(byId.e4.skipReason ?? "", /No email or phone/);

    assert.equal(byId.e5.willEmail, false);
    assert.equal(byId.e5.willSms, false);
    assert.match(byId.e5.skipReason ?? "", /STOP/);

    const sendable = recipientsToSend(preview);
    assert.deepEqual(
      sendable.map((p) => p.employeeId).sort(),
      ["e1", "e2", "e3"],
    );

    // Message content is personal (own lines only), not the whole company.
    assert.equal(byId.e1.lines.every((l) => l.employeeId === "e1"), true);
    assert.equal(byId.e2.lines.length, 1);
    assert.match(byId.e1.emailSubject, /schedule/i);
    assert.match(byId.e1.smsBody, /Alex/);
  });

  it("omits people with no in-range working assignments", () => {
    const lines = collectScheduleLines(
      [assignment("e1", { id: "a", event_date: "2026-08-01" })],
      "2026-07-01",
      "2026-07-07",
    );
    const preview = buildScheduleSendPreview({
      employees: [emp({ id: "e1" })],
      lines,
      from: "2026-07-01",
      to: "2026-07-07",
    });
    assert.equal(preview.length, 0);
  });
});
