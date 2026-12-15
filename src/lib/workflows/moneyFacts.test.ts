import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clientBalanceCleared,
  clientOwesAmount,
  isPureCopyPayLinkStep,
  venueBalanceOpen,
  venueOwesAmount,
} from "./moneyFacts.ts";
import type { WorkflowEventFacts } from "./types.ts";

function event(over: Partial<WorkflowEventFacts> = {}): WorkflowEventFacts {
  return {
    id: "e1",
    event_date: "2027-03-14",
    booked_date: "2026-09-01",
    quote_sent_date: null,
    contract_sent_date: null,
    contract_signed_date: null,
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
    balance_due: 2450,
    has_signed_document: false,
    has_run_of_show: false,
    equipment_count: 0,
    packed_equipment_count: 0,
    planner_started: false,
    planner_complete: false,
    run_of_show_ready: false,
    ...over,
  };
}

describe("moneyFacts", () => {
  it("falls back to balance_due when payer model is off", () => {
    assert.equal(clientOwesAmount(event({ balance_due: 500 })), 500);
    assert.equal(venueOwesAmount(event({ balance_due: 500, venue_balance: 2000 })), 0);
  });

  it("uses client_balance when payer model is on", () => {
    const e = event({
      payer_model_on: true,
      balance_due: 2450,
      client_balance: 0,
      venue_balance: 2450,
    });
    assert.equal(clientOwesAmount(e), 0);
    assert.equal(clientBalanceCleared(e), true);
    assert.equal(venueOwesAmount(e), 2450);
    assert.equal(venueBalanceOpen(e), true);
  });

  it("detects pure copy-pay-link steps", () => {
    assert.equal(
      isPureCopyPayLinkStep({
        completion: "manual",
        auto_check: null,
        builtin_action: "copy_pay_link",
      }),
      true,
    );
    assert.equal(
      isPureCopyPayLinkStep({
        completion: "auto",
        auto_check: "client_owes_zero",
        builtin_action: "copy_pay_link",
      }),
      false,
    );
  });
});
