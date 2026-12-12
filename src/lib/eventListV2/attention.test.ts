import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BASIC_CHECK_WINDOWS,
  attentionChipsForEvents,
  basicAttentionChips,
  type ListAttentionFacts,
  mergeAttentionChips,
  workflowOverdueChips,
} from "./attention.ts";
import type { WorkflowStepRow } from "../workflows/types.ts";

function step(partial: Partial<WorkflowStepRow> & Pick<WorkflowStepRow, "id" | "name">): WorkflowStepRow {
  return {
    stage_id: "stage-1",
    position: 1,
    timing_anchor: "event_date",
    timing_days: -14,
    timing_prior_step_id: null,
    owner: "office",
    completion: "manual",
    auto_check: null,
    helper_id: null,
    builtin_action: null,
    is_active: true,
    ...partial,
  };
}

const TODAY = "2026-12-11";

function facts(partial: Partial<ListAttentionFacts> = {}): ListAttentionFacts {
  return {
    id: "e1",
    event_date: "2026-12-13",
    booked_date: "2026-10-01",
    status_id: "s1",
    status_name: "Booked",
    status_group: "booked",
    has_package: true,
    has_run_of_show: true,
    staff: [{ notified_at: "2026-12-01T00:00:00Z" }],
    ...partial,
  };
}

describe("basicAttentionChips", () => {
  it("flags no crew, no ROS, no package on a booked event two days out", () => {
    const labels = basicAttentionChips(
      facts({ has_package: false, has_run_of_show: false, staff: [] }),
      TODAY,
    ).map((c) => c.label);
    assert.deepEqual(labels, ["No crew assigned", "No run of show", "No package"]);
  });

  it("flags only No status when the status is missing", () => {
    const labels = basicAttentionChips(
      facts({ status_id: null, status_name: null, has_run_of_show: false, staff: [] }),
      TODAY,
    ).map((c) => c.label);
    assert.deepEqual(labels, ["No status"]);
  });

  it("flags crew not notified when staff exist but none notified", () => {
    const chips = basicAttentionChips(facts({ staff: [{ notified_at: null }] }), TODAY);
    assert.deepEqual(
      chips.map((c) => c.label),
      ["Crew not notified"],
    );
  });

  it("is quiet when status, crew notified, ROS, and package are set", () => {
    assert.equal(basicAttentionChips(facts(), TODAY).length, 0);
  });

  it("flags gear short within the window", () => {
    const chips = basicAttentionChips(facts({ gear_short: true }), TODAY);
    assert.ok(chips.some((c) => c.key === "gear_short"));
  });

  it("waits for each check's window before flagging", () => {
    const bare = { has_run_of_show: false, staff: [] as ListAttentionFacts["staff"] };
    // 200 days out: nothing is due yet (only No package would be).
    assert.deepEqual(basicAttentionChips(facts({ ...bare, event_date: "2027-06-29" }), TODAY), []);
    // 30 days out: crew is due, run of show is not.
    assert.deepEqual(
      basicAttentionChips(facts({ ...bare, event_date: "2027-01-10" }), TODAY).map((c) => c.key),
      ["no_crew_assigned"],
    );
    // 6 days out with unnotified crew: notify is not due until 7 → due; ROS (5) not yet.
    assert.deepEqual(
      basicAttentionChips(
        facts({ has_run_of_show: false, staff: [{ notified_at: null }], event_date: "2026-12-17" }),
        TODAY,
      ).map((c) => c.key),
      ["crew_not_notified"],
    );
    assert.equal(BASIC_CHECK_WINDOWS.no_run_of_show, 5);
  });

  it("never flags leads, pending, lost, or past events (beyond a missing status)", () => {
    const bare = { has_package: false, has_run_of_show: false, staff: [] as ListAttentionFacts["staff"] };
    for (const group of ["leads", "pending", "lost", null] as const) {
      assert.deepEqual(basicAttentionChips(facts({ ...bare, status_group: group }), TODAY), [], String(group));
    }
    assert.deepEqual(basicAttentionChips(facts({ ...bare, event_date: "2026-12-10" }), TODAY), []);
    assert.deepEqual(basicAttentionChips(facts({ ...bare, event_date: null }), TODAY), []);
  });

  it("defers to the workflow when it schedules the same check", () => {
    const labels = basicAttentionChips(
      facts({ has_package: false, has_run_of_show: false, staff: [] }),
      TODAY,
      new Set(["staff_assigned", "run_of_show_generated"]),
    ).map((c) => c.label);
    assert.deepEqual(labels, ["No package"]);
  });
});

describe("workflowOverdueChips", () => {
  it("emits a chip for a past-timing unfinished manual step", () => {
    const chips = workflowOverdueChips({
      steps: [step({ id: "st1", name: "Send run of show", timing_days: -7 })],
      statuses: [],
      event: { event_date: "2026-12-13", booked_date: null },
      todayYmd: "2026-12-11", // 2 days out → overdue for -7
    });
    assert.equal(chips.length, 1);
    assert.equal(chips[0].label, "Send run of show");
  });

  it("skips steps marked done manually", () => {
    const chips = workflowOverdueChips({
      steps: [step({ id: "st1", name: "Send run of show", timing_days: -7 })],
      statuses: [
        {
          event_id: "e1",
          step_id: "st1",
          done_at: "2026-12-01T00:00:00Z",
          done_by: "u1",
          source: "manual",
          note: null,
        },
      ],
      event: { event_date: "2026-12-13", booked_date: null },
      todayYmd: "2026-12-11",
    });
    assert.equal(chips.length, 0);
  });

  it("re-checks auto steps and skips when the check is done", () => {
    const chips = workflowOverdueChips({
      steps: [
        step({
          id: "st1",
          name: "Staff assigned",
          timing_days: -14,
          completion: "auto",
          auto_check: "staff_assigned",
        }),
      ],
      statuses: [],
      event: {
        event_date: "2026-12-13",
        booked_date: null,
        staff: [{ notified_at: null, confirmed_at: null, start_time: null, end_time: null, timesheet_status: null }],
      },
      todayYmd: "2026-12-11",
    });
    assert.equal(chips.length, 0);
  });
  it("skips checks the list cannot evaluate and unknown checks", () => {
    const chips = workflowOverdueChips({
      steps: [
        step({ id: "a", name: "Planner progress", completion: "auto", auto_check: "planner_started" }),
        step({ id: "b", name: "Load list built", completion: "auto", auto_check: "gear_packed" }),
        step({ id: "c", name: "Mystery", completion: "auto", auto_check: "not_a_check" }),
      ],
      statuses: [],
      event: { event_date: "2026-12-13", booked_date: null },
      todayYmd: "2026-12-11",
    });
    assert.deepEqual(chips, []);
  });

  it("never flags client money on venue-paid events", () => {
    const moneyStep = step({ id: "m", name: "Balance at $0", completion: "auto", auto_check: "client_owes_zero" });
    const event = { event_date: "2026-12-13", booked_date: null, balance_due: 1400 };
    assert.equal(
      workflowOverdueChips({ steps: [moneyStep], statuses: [], event, todayYmd: "2026-12-11" }).length,
      1,
    );
    assert.deepEqual(
      workflowOverdueChips({ steps: [moneyStep], statuses: [], event, todayYmd: "2026-12-11", venuePaid: true }),
      [],
    );
  });
});

describe("mergeAttentionChips + batch", () => {
  it("dedupes by label and caps", () => {
    const merged = mergeAttentionChips(
      [
        { key: "a", label: "No status" },
        { key: "b", label: "No crew assigned" },
      ],
      [
        { key: "c", label: "No status" },
        { key: "d", label: "Confirm playlist" },
        { key: "e", label: "Extra" },
        { key: "f", label: "More" },
      ],
      4,
    );
    assert.equal(merged.length, 4);
    assert.deepEqual(
      merged.map((c) => c.label),
      ["No status", "No crew assigned", "Confirm playlist", "Extra"],
    );
  });

  it("attentionChipsForEvents batches without N+1 shape", () => {
    const map = attentionChipsForEvents({
      events: [
        {
          id: "e1",
          event_date: "2026-12-13",
          booked_date: null,
          status_id: null,
          status_name: null,
          has_package: true,
          has_run_of_show: true,
          staff: [{ notified_at: "x" }],
        },
        {
          id: "e2",
          event_date: "2026-12-20",
          booked_date: null,
          status_id: "s",
          status_name: "Booked",
          status_group: "booked",
          has_package: true,
          has_run_of_show: true,
          staff: [{ notified_at: "x" }],
        },
      ],
      todayYmd: "2026-12-11",
      workflowsEnabled: false,
    });
    assert.ok((map.get("e1") ?? []).some((c) => c.label === "No status"));
    assert.equal((map.get("e2") ?? []).length, 0);
  });
});
