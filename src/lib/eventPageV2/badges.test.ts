import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { EvaluatedStep, WorkflowStepRow } from "@/lib/workflows";
import { badgeCountsForOpenSteps, tabForOpenStep } from "./badges.ts";

function step(partial: Partial<WorkflowStepRow> & { name: string }): WorkflowStepRow {
  return {
    id: partial.id ?? `step-${partial.name}`,
    stage_id: "stage-1",
    name: partial.name,
    position: partial.position ?? 0,
    timing_anchor: partial.timing_anchor ?? "event_date",
    timing_days: partial.timing_days ?? null,
    timing_prior_step_id: null,
    owner: partial.owner ?? "office",
    completion: partial.completion ?? "auto",
    auto_check: partial.auto_check ?? null,
    helper_id: partial.helper_id ?? null,
    builtin_action: partial.builtin_action ?? null,
    is_active: true,
  };
}

function evaluated(s: WorkflowStepRow, done = false): EvaluatedStep {
  return { step: s, done, source: done ? "auto" : null, statusText: "", overdue: false };
}

describe("event page v2 tab badges", () => {
  it("maps open_tab builtins through the legacy → v2 redirect", () => {
    assert.equal(tabForOpenStep(step({ name: "Crew", builtin_action: "open_tab:staff" })), "crew");
    assert.equal(tabForOpenStep(step({ name: "Money", builtin_action: "open_tab:financials" })), "money");
    assert.equal(tabForOpenStep(step({ name: "Plan", builtin_action: "open_tab:notes" })), "planning");
    assert.equal(tabForOpenStep(step({ name: "Docs", builtin_action: "open_tab:documents" })), "files");
    assert.equal(tabForOpenStep(step({ name: "Gear", builtin_action: "open_tab:logistics" })), "crew");
  });

  it("maps pay link and run-of-show builtins", () => {
    assert.equal(tabForOpenStep(step({ name: "Pay", builtin_action: "copy_pay_link" })), "money");
    assert.equal(
      tabForOpenStep(step({ name: "ROS", builtin_action: "generate_run_of_show" })),
      "planning",
    );
  });

  it("falls back to auto_check when there is no builtin", () => {
    assert.equal(tabForOpenStep(step({ name: "Deposit", auto_check: "deposit_paid" })), "money");
    assert.equal(tabForOpenStep(step({ name: "Times", auto_check: "staff_times_set" })), "crew");
    assert.equal(tabForOpenStep(step({ name: "Contact", auto_check: "client_contact_on_file" })), "client");
  });

  it("counts only open steps and omits zero badges", () => {
    const counts = badgeCountsForOpenSteps([
      evaluated(step({ name: "Pay", builtin_action: "copy_pay_link" }), false),
      evaluated(step({ name: "Pay2", auto_check: "client_owes_zero" }), false),
      evaluated(step({ name: "Crew", builtin_action: "open_tab:staff" }), false),
      evaluated(step({ name: "Crew done", builtin_action: "open_tab:staff" }), true),
      evaluated(step({ name: "Plan", builtin_action: "open_tab:notes" }), false),
      evaluated(step({ name: "Plan2", auto_check: "planner_started" }), false),
      evaluated(step({ name: "Vague", completion: "manual" }), false),
    ]);
    assert.deepEqual(counts, { money: 2, crew: 1, planning: 2 });
    assert.equal(counts.messages, undefined);
    assert.equal(counts.overview, undefined);
  });
});
