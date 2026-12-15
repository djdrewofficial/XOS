import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluateSteps, formatTimingLabel, isStepOverdue, nextStepPresentation } from "./evaluateSteps.ts";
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

const moneySteps = [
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

  it("past events drop pure copy_pay_link and keep unpaid balance without Pay link", () => {
    const evaluated = evaluateSteps({
      steps: moneySteps,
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
    assert.equal(evaluated.find((e) => e.step.id === "pay"), undefined);
    const bal = evaluated.find((e) => e.step.id === "bal");
    const dep = evaluated.find((e) => e.step.id === "dep");
    assert.equal(bal?.done, false);
    assert.match(bal?.statusText ?? "", /Client owes \$500/);
    assert.equal(bal?.step.builtin_action, null);
    assert.equal(dep?.done, false);
    assert.match(dep?.statusText ?? "", /Need \$450/);
  });

  it("past events with zero balance keep balance step done and drop pure copy_pay_link", () => {
    const evaluated = evaluateSteps({
      steps: moneySteps.slice(0, 2),
      event: { ...event, event_date: "2026-12-01", balance_due: 0 },
      statuses: [],
      todayYmd: "2026-12-14",
    });
    assert.equal(evaluated.find((e) => e.step.id === "pay"), undefined);
    const bal = evaluated.find((e) => e.step.id === "bal");
    assert.equal(bal?.done, true);
    assert.equal(bal?.statusText, "Balance at $0");
    assert.equal(bal?.step.builtin_action, null);
  });

  it("venue-billed: client $0 drops copy pay link and shows venue balance step", () => {
    const evaluated = evaluateSteps({
      steps: moneySteps,
      event: {
        ...event,
        event_date: "2027-03-14",
        balance_due: 2450,
        payer_model_on: true,
        client_balance: 0,
        venue_balance: 2450,
        venue_label: "Villa Toscana Miami",
        payments_approved_total: 2100,
        deposit_value: 2100,
      },
      statuses: [],
      todayYmd: "2026-12-15",
    });
    assert.equal(evaluated.find((e) => e.step.id === "pay"), undefined);
    const bal = evaluated.find((e) => e.step.id === "bal");
    assert.equal(bal?.done, false);
    assert.match(bal?.statusText ?? "", /Venue balance due \$2450, Villa Toscana Miami/);
    assert.equal(bal?.step.builtin_action, null);
    assert.doesNotMatch(bal?.statusText ?? "", /Client owes/);
  });

  it("nextStepPresentation headlines Collect balance for past unpaid events", () => {
    const evaluated = evaluateSteps({
      steps: moneySteps,
      event: {
        ...event,
        event_date: "2026-11-08",
        balance_due: 2300,
        deposit_value: 500,
        payments_approved_total: 500,
      },
      statuses: [],
      todayYmd: "2026-12-15",
    });
    const present = nextStepPresentation({
      steps: evaluated,
      eventDate: "2026-11-08",
      todayYmd: "2026-12-15",
      stageName: "Booked",
      workflowName: "Wedding",
    });
    assert.equal(present.headline, "Collect balance");
    assert.match(present.subhead, /Online payment is closed/i);
    assert.doesNotMatch(present.headline, /copy pay link/i);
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
