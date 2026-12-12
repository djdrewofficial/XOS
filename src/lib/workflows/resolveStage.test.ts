import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveCurrentStage, stageMatches, stageTrackerStates } from "./resolveStage.ts";
import type { WorkflowStageRow } from "./types.ts";

function stage(over: Partial<WorkflowStageRow> & Pick<WorkflowStageRow, "id" | "name" | "position">): WorkflowStageRow {
  return {
    workflow_id: "wf",
    entry_status_group: null,
    entry_timing_anchor: "event_date",
    entry_days_offset: null,
    primary_helper_id: null,
    is_active: true,
    ...over,
  };
}

const standard: WorkflowStageRow[] = [
  stage({ id: "lead", name: "Lead", position: 1, entry_status_group: "leads" }),
  stage({ id: "quoted", name: "Quoted", position: 2, entry_status_group: "pending" }),
  stage({ id: "booked", name: "Booked", position: 3, entry_status_group: "booked" }),
  stage({ id: "planning", name: "Planning", position: 4, entry_status_group: "booked", entry_days_offset: -90 }),
  stage({ id: "week", name: "Event week", position: 5, entry_status_group: "booked", entry_days_offset: -7 }),
  stage({ id: "post", name: "Post-event", position: 6, entry_status_group: "booked", entry_days_offset: 1 }),
];

describe("stageMatches", () => {
  it("Lead matches leads before the event", () => {
    assert.equal(
      stageMatches(standard[0], { status_group: "leads", event_date: "2026-12-20", booked_date: null }, "2026-12-01"),
      true,
    );
    assert.equal(
      stageMatches(standard[0], { status_group: "booked", event_date: "2026-12-20", booked_date: null }, "2026-12-01"),
      false,
    );
  });

  it("Event week matches within 7 days", () => {
    const week = standard[4];
    assert.equal(
      stageMatches(week, { status_group: "booked", event_date: "2026-12-13", booked_date: "2026-10-01" }, "2026-12-11"),
      true,
    );
    assert.equal(
      stageMatches(week, { status_group: "booked", event_date: "2026-12-13", booked_date: "2026-10-01" }, "2026-11-01"),
      false,
    );
  });

  it("offset 0 matches on or after the event day", () => {
    const post = { ...standard[5], entry_days_offset: 0 };
    assert.equal(
      stageMatches(post, { status_group: "booked", event_date: "2026-12-13", booked_date: null }, "2026-12-13"),
      true,
    );
    assert.equal(
      stageMatches(post, { status_group: "booked", event_date: "2026-12-13", booked_date: null }, "2026-12-14"),
      true,
    );
    assert.equal(
      stageMatches(post, { status_group: "booked", event_date: "2026-12-13", booked_date: null }, "2026-12-12"),
      false,
    );
  });
});

describe("resolveCurrentStage", () => {
  it("picks Event week over Planning and Booked when inside 7 days", () => {
    const cur = resolveCurrentStage(
      standard,
      { status_group: "booked", event_date: "2026-12-13", booked_date: "2026-10-16" },
      "2026-12-11",
    );
    assert.equal(cur?.id, "week");
  });

  it("picks Planning when inside 90 days but outside event week", () => {
    const cur = resolveCurrentStage(
      standard,
      { status_group: "booked", event_date: "2026-12-13", booked_date: "2026-10-16" },
      "2026-10-20",
    );
    assert.equal(cur?.id, "planning");
  });

  it("picks Booked when more than 90 days out", () => {
    const cur = resolveCurrentStage(
      standard,
      { status_group: "booked", event_date: "2027-06-01", booked_date: "2026-10-16" },
      "2026-12-11",
    );
    assert.equal(cur?.id, "booked");
  });

  it("stays in Event week on the event day (seeded Post-event starts the day after)", () => {
    const cur = resolveCurrentStage(
      standard,
      { status_group: "booked", event_date: "2026-12-13", booked_date: "2026-10-16" },
      "2026-12-13",
    );
    assert.equal(cur?.id, "week");
  });

  it("picks Post-event after the date", () => {
    const cur = resolveCurrentStage(
      standard,
      { status_group: "booked", event_date: "2026-12-13", booked_date: "2026-10-16" },
      "2026-12-14",
    );
    assert.equal(cur?.id, "post");
  });

  it("ignores inactive stages", () => {
    const withQuotedOff = standard.map((s) => (s.id === "quoted" ? { ...s, is_active: false } : s));
    const cur = resolveCurrentStage(
      withQuotedOff,
      { status_group: "pending", event_date: "2026-12-20", booked_date: null },
      "2026-12-01",
    );
    assert.equal(cur, null);
  });

  it("Villa booked_date window prefers Booked by Villa in the first days", () => {
    const villa = [
      stage({
        id: "by-villa",
        name: "Booked by Villa",
        position: 1,
        entry_status_group: "booked",
        entry_timing_anchor: "booked_date",
        entry_days_offset: 3,
      }),
      stage({ id: "onboard", name: "Onboarding", position: 2, entry_status_group: "booked" }),
      stage({ id: "plan", name: "Planning", position: 3, entry_status_group: "booked", entry_days_offset: -90 }),
    ];
    const early = resolveCurrentStage(
      villa,
      { status_group: "booked", event_date: "2027-06-01", booked_date: "2026-12-10" },
      "2026-12-11",
    );
    assert.equal(early?.id, "by-villa");

    const later = resolveCurrentStage(
      villa,
      { status_group: "booked", event_date: "2027-06-01", booked_date: "2026-12-01" },
      "2026-12-11",
    );
    assert.equal(later?.id, "onboard");
  });
});

describe("stageTrackerStates", () => {
  it("marks past / current / upcoming", () => {
    const states = stageTrackerStates(standard, standard[4]);
    assert.equal(states.find((s) => s.stage.id === "booked")?.state, "complete");
    assert.equal(states.find((s) => s.stage.id === "week")?.state, "current");
    assert.equal(states.find((s) => s.stage.id === "post")?.state, "upcoming");
  });
});
