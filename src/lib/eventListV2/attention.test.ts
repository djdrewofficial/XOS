import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  attentionChipsForEvents,
  basicAttentionChips,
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

describe("basicAttentionChips", () => {
  it("flags no status, no crew, no ROS, no package", () => {
    const chips = basicAttentionChips({
      id: "e1",
      event_date: "2026-12-13",
      booked_date: null,
      status_id: null,
      status_name: null,
      has_package: false,
      has_run_of_show: false,
      staff: [],
    });
    const labels = chips.map((c) => c.label);
    assert.ok(labels.includes("No status"));
    assert.ok(labels.includes("No crew assigned"));
    assert.ok(labels.includes("No run of show"));
    assert.ok(labels.includes("No package"));
  });

  it("flags crew not notified when staff exist but none notified", () => {
    const chips = basicAttentionChips({
      id: "e1",
      event_date: "2026-12-13",
      booked_date: null,
      status_id: "s1",
      status_name: "Booked",
      has_package: true,
      has_run_of_show: true,
      staff: [{ notified_at: null }],
    });
    assert.deepEqual(
      chips.map((c) => c.label),
      ["Crew not notified"],
    );
  });

  it("is quiet when status, crew notified, ROS, and package are set", () => {
    const chips = basicAttentionChips({
      id: "e1",
      event_date: "2026-12-13",
      booked_date: "2026-10-01",
      status_id: "s1",
      status_name: "Booked",
      has_package: true,
      has_run_of_show: true,
      staff: [{ notified_at: "2026-12-01T00:00:00Z" }],
    });
    assert.equal(chips.length, 0);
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
