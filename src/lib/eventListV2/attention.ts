/**
 * Needs-attention chips for the Events list.
 *
 * Basic checks reuse the workflow auto-check library where possible.
 * When workflows are enabled, overdue (past-timing, not done) steps add chips too.
 * All evaluation is pure over batched facts — callers load related rows in bulk.
 */
import { AUTO_CHECKS } from "@/lib/workflows/checks";
import { isStepOverdue } from "@/lib/workflows/evaluateSteps";
import type { EventStepStatusRow, WorkflowEventFacts, WorkflowStepRow } from "@/lib/workflows/types";

export type AttentionChip = {
  key: string;
  label: string;
};

export type ListAttentionFacts = {
  id: string;
  event_date: string | null;
  booked_date: string | null;
  status_id: string | null;
  status_name: string | null;
  has_package: boolean;
  has_run_of_show: boolean;
  staff: Array<{
    notified_at: string | null;
    confirmed_at?: string | null;
    start_time?: string | null;
    end_time?: string | null;
    timesheet_status?: string | null;
  }>;
  /** Optional richer facts when workflows evaluate auto steps. */
  workflowFacts?: Partial<WorkflowEventFacts> | null;
};

const BASIC_CHIP_ORDER = [
  "no_status",
  "no_crew_assigned",
  "crew_not_notified",
  "no_run_of_show",
  "no_package",
] as const;

/** Basic list checks (always available). Labels match the mockup. */
export function basicAttentionChips(facts: ListAttentionFacts): AttentionChip[] {
  const chips: AttentionChip[] = [];

  if (!facts.status_id || !facts.status_name?.trim()) {
    chips.push({ key: "no_status", label: "No status" });
  }

  const staffCheck = AUTO_CHECKS.staff_assigned({
    staff: facts.staff,
  } as WorkflowEventFacts);
  if (!staffCheck.done) {
    chips.push({ key: "no_crew_assigned", label: "No crew assigned" });
  } else {
    const notified = AUTO_CHECKS.staff_notified({
      staff: facts.staff,
    } as WorkflowEventFacts);
    if (!notified.done) {
      chips.push({ key: "crew_not_notified", label: "Crew not notified" });
    }
  }

  const ros = AUTO_CHECKS.run_of_show_generated({
    has_run_of_show: facts.has_run_of_show,
  } as WorkflowEventFacts);
  if (!ros.done) {
    chips.push({ key: "no_run_of_show", label: "No run of show" });
  }

  if (!facts.has_package) {
    chips.push({ key: "no_package", label: "No package" });
  }

  return chips.sort(
    (a, b) => BASIC_CHIP_ORDER.indexOf(a.key as (typeof BASIC_CHIP_ORDER)[number]) - BASIC_CHIP_ORDER.indexOf(b.key as (typeof BASIC_CHIP_ORDER)[number]),
  );
}

/**
 * Chips from workflow steps that are past their timing and not done.
 * Manual steps already marked done/skipped in event_step_status are ignored.
 * Auto steps re-check via the auto-check library when facts are available.
 */
export function workflowOverdueChips(args: {
  steps: WorkflowStepRow[];
  statuses: EventStepStatusRow[];
  event: Pick<WorkflowEventFacts, "event_date" | "booked_date"> & Partial<WorkflowEventFacts>;
  todayYmd: string;
  stageStartedOn?: string | null;
}): AttentionChip[] {
  const byId = new Map(args.statuses.map((s) => [s.step_id, s]));
  const chips: AttentionChip[] = [];
  const seen = new Set<string>();

  for (const step of args.steps) {
    if (!step.is_active) continue;
    if (!isStepOverdue(step, args.event, args.todayYmd, args.stageStartedOn)) continue;

    const row = byId.get(step.id);
    if (row?.done_at && (row.source === "manual" || row.source === "skipped")) continue;

    let done = false;
    if (step.completion === "auto" && step.auto_check) {
      const check = AUTO_CHECKS[step.auto_check];
      if (check) {
        done = check(args.event as WorkflowEventFacts).done;
      }
    } else if (row?.done_at) {
      done = true;
    }
    if (done) continue;

    const key = `wf:${step.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    chips.push({ key, label: step.name });
  }

  return chips;
}

/** Merge basic + workflow chips; de-dupe by label (case-insensitive). Cap for UI. */
export function mergeAttentionChips(
  basic: AttentionChip[],
  workflow: AttentionChip[],
  max = 4,
): AttentionChip[] {
  const out: AttentionChip[] = [];
  const labels = new Set<string>();
  for (const chip of [...basic, ...workflow]) {
    const labelKey = chip.label.trim().toLowerCase();
    if (!labelKey || labels.has(labelKey)) continue;
    labels.add(labelKey);
    out.push(chip);
    if (out.length >= max) break;
  }
  return out;
}

export function eventNeedsAttention(chips: AttentionChip[]): boolean {
  return chips.length > 0;
}

/** Batch helper: compute chips for many events with shared workflow step catalog. */
export function attentionChipsForEvents(args: {
  events: ListAttentionFacts[];
  todayYmd: string;
  workflowsEnabled: boolean;
  /** Steps for each event's workflow_id (or default). Empty map = basic only. */
  stepsByEventId?: Map<string, WorkflowStepRow[]>;
  statusesByEventId?: Map<string, EventStepStatusRow[]>;
}): Map<string, AttentionChip[]> {
  const out = new Map<string, AttentionChip[]>();
  for (const event of args.events) {
    const basic = basicAttentionChips(event);
    let workflow: AttentionChip[] = [];
    if (args.workflowsEnabled) {
      const steps = args.stepsByEventId?.get(event.id) ?? [];
      const statuses = args.statusesByEventId?.get(event.id) ?? [];
      if (steps.length) {
        workflow = workflowOverdueChips({
          steps,
          statuses,
          event: {
            event_date: event.event_date,
            booked_date: event.booked_date,
            ...(event.workflowFacts ?? {}),
            staff: event.staff.map((s) => ({
              notified_at: s.notified_at,
              confirmed_at: s.confirmed_at ?? null,
              start_time: s.start_time ?? null,
              end_time: s.end_time ?? null,
              timesheet_status: s.timesheet_status ?? null,
            })),
            has_package: event.has_package,
            has_run_of_show: event.has_run_of_show,
          },
          todayYmd: args.todayYmd,
        });
      }
    }
    out.set(event.id, mergeAttentionChips(basic, workflow));
  }
  return out;
}
