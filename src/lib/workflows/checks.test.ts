import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AUTO_CHECK_KEYS, runAutoCheck } from "./checks.ts";
import type { WorkflowEventFacts } from "./types.ts";

function base(over: Partial<WorkflowEventFacts> = {}): WorkflowEventFacts {
  return {
    id: "e1",
    event_date: "2026-12-13",
    booked_date: "2026-10-16",
    quote_sent_date: null,
    contract_sent_date: null,
    contract_signed_date: null,
    status_group: "booked",
    venue_id: "v1",
    event_type_id: "t1",
    package_id: "p1",
    package_category_id: null,
    inquiry_source_id: null,
    journey_type_id: null,
    workflow_id: null,
    workflow_override: false,
    client: { first_name: "Sarah", last_name: "Altman", email: "s@example.com", cell_phone: "9734799068" },
    has_package: true,
    staff: [],
    payments_approved_total: 0,
    deposit_value: 450,
    balance_due: 1400,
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

describe("auto-check library", () => {
  it("lists a stable set of keys", () => {
    assert.ok(AUTO_CHECK_KEYS.includes("contract_signed"));
    assert.ok(AUTO_CHECK_KEYS.includes("staff_notified"));
    assert.ok(AUTO_CHECK_KEYS.includes("run_of_show_generated"));
    assert.ok(AUTO_CHECK_KEYS.includes("run_of_show_ready"));
  });

  it("run_of_show_ready follows the readiness fact", () => {
    assert.equal(runAutoCheck("run_of_show_ready", base()).done, false);
    assert.equal(runAutoCheck("run_of_show_ready", base({ run_of_show_ready: true })).done, true);
  });

  it("client_contact_on_file requires name, phone, email", () => {
    assert.equal(runAutoCheck("client_contact_on_file", base()).done, true);
    assert.equal(
      runAutoCheck("client_contact_on_file", base({ client: { first_name: "S", cell_phone: null, email: "a@b.c" } })).done,
      false,
    );
  });

  it("date_and_venue_set / package_chosen", () => {
    assert.equal(runAutoCheck("date_and_venue_set", base()).done, true);
    assert.equal(runAutoCheck("date_and_venue_set", base({ venue_id: null })).done, false);
    assert.equal(runAutoCheck("package_chosen", base({ has_package: false })).done, false);
  });

  it("contract_signed accepts date or signed document", () => {
    assert.equal(runAutoCheck("contract_signed", base()).done, false);
    assert.equal(runAutoCheck("contract_signed", base({ contract_signed_date: "2026-10-16" })).done, true);
    assert.equal(runAutoCheck("contract_signed", base({ has_signed_document: true })).done, true);
  });

  it("deposit_paid and client_owes_zero", () => {
    assert.equal(runAutoCheck("deposit_paid", base({ payments_approved_total: 100 })).done, false);
    assert.equal(runAutoCheck("deposit_paid", base({ payments_approved_total: 450 })).done, true);
    assert.equal(runAutoCheck("client_owes_zero", base({ balance_due: 0 })).done, true);
    assert.equal(runAutoCheck("client_owes_zero", base({ balance_due: 10 })).done, false);
  });

  it("client_owes_zero uses client_balance under payer model and surfaces venue debt", () => {
    const venueOpen = base({
      payer_model_on: true,
      balance_due: 2450,
      client_balance: 0,
      venue_balance: 2450,
      venue_label: "Villa Toscana Miami",
    });
    const r = runAutoCheck("client_owes_zero", venueOpen);
    assert.equal(r.done, false);
    assert.match(r.statusText, /Venue balance due \$2450, Villa Toscana Miami/);

    const clientOpen = base({
      payer_model_on: true,
      balance_due: 3000,
      client_balance: 800,
      venue_balance: 2200,
    });
    const c = runAutoCheck("client_owes_zero", clientOpen);
    assert.equal(c.done, false);
    assert.match(c.statusText, /Client owes \$800/);
  });

  it("staff checks", () => {
    assert.equal(runAutoCheck("staff_assigned", base()).done, false);
    const staff = [
      { notified_at: "2026-12-01", confirmed_at: null, start_time: "15:30", end_time: "22:00", timesheet_status: null },
      { notified_at: null, confirmed_at: null, start_time: null, end_time: null, timesheet_status: null },
    ];
    assert.equal(runAutoCheck("staff_assigned", base({ staff })).done, true);
    assert.equal(runAutoCheck("staff_notified", base({ staff })).done, false);
    assert.equal(runAutoCheck("staff_times_set", base({ staff: [staff[0]] })).done, true);
    assert.match(runAutoCheck("staff_notified", base({ staff })).statusText, /1 of 2/);
  });

  it("run_of_show_generated and gear_packed", () => {
    assert.equal(runAutoCheck("run_of_show_generated", base({ has_run_of_show: true })).done, true);
    assert.equal(
      runAutoCheck("gear_packed", base({ equipment_count: 2, packed_equipment_count: 1 })).done,
      false,
    );
    assert.equal(
      runAutoCheck("gear_packed", base({ equipment_count: 2, packed_equipment_count: 2 })).done,
      true,
    );
  });

  it("unknown key is not done", () => {
    const r = runAutoCheck("not_a_real_check", base());
    assert.equal(r.done, false);
    assert.match(r.statusText, /Unknown/);
  });
});
