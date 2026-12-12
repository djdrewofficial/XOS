import { daysSince, daysUntilEvent } from "./dates";
import type { StatusGroup, WorkflowStageRow } from "./types";

export type StageResolveInput = {
  status_group: StatusGroup | null;
  event_date: string | null;
  /** Prefer booked_date; callers may fall back to contract_signed_date. */
  booked_date: string | null;
};

/**
 * Among active stages whose entry rules match, pick the highest position.
 * Date-constrained stages beat status-only peers when both match (specificity).
 */
export function resolveCurrentStage(
  stages: WorkflowStageRow[],
  input: StageResolveInput,
  todayYmd: string,
): WorkflowStageRow | null {
  const active = stages.filter((s) => s.is_active);
  const matches = active.filter((s) => stageMatches(s, input, todayYmd));
  if (matches.length === 0) return null;

  matches.sort((a, b) => {
    const spec = Number(b.entry_days_offset != null) - Number(a.entry_days_offset != null);
    if (spec !== 0) return spec;
    return b.position - a.position;
  });
  return matches[0] ?? null;
}

export function stageMatches(
  stage: WorkflowStageRow,
  input: StageResolveInput,
  todayYmd: string,
): boolean {
  if (stage.entry_status_group) {
    if (input.status_group !== stage.entry_status_group) return false;
  }

  const offset = stage.entry_days_offset;
  if (offset == null) {
    // Status-only: still active before the event (lost stays matchable).
    if (input.status_group === "lost") return true;
    const until = daysUntilEvent(input.event_date, todayYmd);
    if (until != null && until < 0) return false;
    return true;
  }

  if (stage.entry_timing_anchor === "booked_date") {
    // booked_date + N → eligible when 0 <= days_since_booked <= N
    const since = daysSince(input.booked_date, todayYmd);
    if (since == null) return false;
    if (since < 0) return false;
    return since <= offset;
  }

  // event_date anchor
  const until = daysUntilEvent(input.event_date, todayYmd);
  if (until == null) return false;

  if (offset < 0) {
    // Eligible once within |offset| days before the event (not past).
    return until >= 0 && until <= Math.abs(offset);
  }

  // offset >= 0: on or after the event (days until <= -offset)
  return until <= -offset;
}

/** Tracker state for each stage relative to the current one. */
export type StageTrackerState = "complete" | "current" | "upcoming" | "skipped";

export function stageTrackerStates(
  stages: WorkflowStageRow[],
  current: WorkflowStageRow | null,
): Array<{ stage: WorkflowStageRow; state: StageTrackerState }> {
  const active = stages.filter((s) => s.is_active).sort((a, b) => a.position - b.position);
  const curPos = current?.position ?? -1;
  return active.map((stage) => {
    if (!current) return { stage, state: "upcoming" as const };
    if (stage.id === current.id) return { stage, state: "current" as const };
    if (stage.position < curPos) return { stage, state: "complete" as const };
    return { stage, state: "upcoming" as const };
  });
}
