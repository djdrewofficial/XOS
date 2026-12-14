import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluateSteps, formatTimingLabel, isStepOverdue } from "./evaluateSteps.ts";
import type { WorkflowEventFacts, WorkflowStepRow } from "./types.ts";

function step(over: Partial<WorkflowStepRow> & Pick<WorkflowStepRow, "id" | "name">): WorkflowStepRow {
  return {
    stage_id: "s1",
    position: 0,
    timing_anchor: "event_date",
    timing_days: -7,
    timing_prior_step_id: null,
    owner: "office",
    completion: "auto",
    auto_check: "staff_assigned",
    helper_id: null,
    builtin_action: null,
    is_active: true,
    ...over,
  };
}

const event: WorkflowEventFacts = {
  id: "e1",
  event_date: "2026-12-13",
  booked_date: "2026-10-16",
  quote_sent_date: null,
  contract_sent_date: null,
  contract_signed_date: "2026-10-16",
  status_group: "booked",
  venue_id: "v1",
  event_type_id: null,
  package_id: "p1",
  package_category_id: null,
  inquiry_source_id: null,
  journey_type_id: null,
  workflow_id: null,
  workflow_override: false,
  client: null,
  has_package: true,
  staff: [],
  payments_approved_total: 0,
  deposit_value: 0,
  balance_due: 100,
  has_signed_document: true,
  has_run_of_show: false,
  equipment_count: 0,
  packed_equipment_count: 0,
  planner_started: false,
  planner_complete: false,
  run_of_show_ready: false,
};

describe("evaluateSteps", () => {
  it("marks auto steps from checks and honors manual done rows", () => {
    const steps = [
      step({ id: "a", name: "Crew", auto_check: "staff_assigned", position: 0 }),
      step({ id: "b", name: "Signed", auto_check: "contract_signed", position: 1 }),
      step({ id: "c", name: "Manual", completion: "manual", auto_check: null, position: 2 }),
    ];
    const evaluated = evaluateSteps({
      steps,
      event,
      statuses: [{ event_id: "e1", step_id: "c", done_at: "2026-12-01", done_by: "drew", source: "manual", note: null }],
      todayYmd: "2026-12-11",
    });
    assert.equal(evaluated.find((e) => e.step.id === "a")?.done, false);
    assert.equal(evaluated.find((e) => e.step.id === "b")?.done, true);
    assert.equal(evaluated.find((e) => e.step.id === "c")?.done, true);
    assert.equal(evaluated.find((e) => e.step.id === "a")?.overdue, true);
  });

  it("past events keep unpaid money steps open and suppress copy_pay_link only", () => {
    const steps = [
      step({
        id: "pay",
        name: "Copy pay link",
        completion: "manual",
        auto_check: null,
        builtin_action: "copy_pay_link",
        position: 0,
      }),
      step({
        id: "bal",
        name: "Balance",
        auto_check: "client_owes_zero",
        builtin_action: "copy_pay_link",
        position: 1,
      }),
      step({
        id: "dep",
        name: "Deposit",
        auto_check: "deposit_paid",
        position: 2,
      }),
    ];
    const evaluated = evaluateSteps({
      steps,
      event: {
        ...event,
        event_date: "2026-12-01",
        balance_due: 500,
        deposit_value: 450,
        payments_approved_total: 0,
      },
      statuses: [],
      todayYmd: "2026-12-14",
    });
    const pay = evaluated.find((e) => e.step.id === "pay");
    const bal = evaluated.find((e) => e.step.id === "bal");
    const dep = evaluated.find((e) => e.step.id === "dep");
    assert.equal(pay?.done, false);
    assert.equal(pay?.step.builtin_action, null);
    assert.equal(bal?.done, false);
    assert.match(bal?.statusText ?? "", /Client owes \$500/);
    assert.equal(bal?.step.builtin_action, null);
    assert.equal(dep?.done, false);
    assert.match(dep?.statusText ?? "", /Need \$450/);
  });

  it("past events with zero balance evaluate money steps normally (still no pay-link action)", () => {
    const steps = [
      step({
        id: "pay",
        name: "Copy pay link",
        completion: "manual",
        auto_check: null,
        builtin_action: "copy_pay_link",
        position: 0,
      }),
      step({
        id: "bal",
        name: "Balance",
        auto_check: "client_owes_zero",
        builtin_action: "copy_pay_link",
        position: 1,
      }),
    ];
    const evaluated = evaluateSteps({
      steps,
      event: { ...event, event_date: "2026-12-01", balance_due: 0 },
      statuses: [],
      todayYmd: "2026-12-14",
    });
    const pay = evaluated.find((e) => e.step.id === "pay");
    const bal = evaluated.find((e) => e.step.id === "bal");
    assert.equal(pay?.done, false);
    assert.equal(pay?.step.builtin_action, null);
    assert.equal(bal?.done, true);
    assert.equal(bal?.statusText, "Balance at $0");
    assert.equal(bal?.step.builtin_action, null);
  });
});

describe("formatTimingLabel / isStepOverdue", () => {
  it("formats event_date offsets", () => {
    assert.equal(formatTimingLabel(step({ id: "x", name: "x", timing_days: -7 })), "7 days before");
    assert.equal(formatTimingLabel(step({ id: "x", name: "x", timing_days: 0 })), "Event day");
  });

  it("detects overdue event-week steps", () => {
    assert.equal(
      isStepOverdue(step({ id: "x", name: "x", timing_days: -7 }), event, "2026-12-11"),
      true,
    );
    assert.equal(
      isStepOverdue(step({ id: "x", name: "x", timing_days: -7 }), event, "2026-11-01"),
      false,
    );
  });
});
