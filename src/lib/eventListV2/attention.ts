/**
 * Needs-attention chips for the Events list.
 *
 * Basic checks reuse the workflow auto-check library and only fire for booked,
 * upcoming events inside the window where the task is actually due, so the
 * default view is a short to-do list rather than every future event.
 * When workflows are enabled, overdue (past-timing, not done) steps of the
 * event's current stage add chips too — the same steps the event page's
 * next-step card shows. All evaluation is pure over batched facts.
 */
import { AUTO_CHECKS } from "@/lib/workflows/checks";
import { daysUntilEvent } from "@/lib/workflows/dates";
import { isStepOverdue } from "@/lib/workflows/evaluateSteps";
import type {
  EventStepStatusRow,
  StatusGroup,
  WorkflowEventFacts,
  WorkflowStepRow,
} from "@/lib/workflows/types";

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
  /** Defaults to "booked" when omitted (callers should always pass it). */
  status_group?: StatusGroup | null;
  /** Venue-paid (financials hidden): money checks never flag these. */
  venue_paid?: boolean;
  has_package: boolean;
  has_run_of_show: boolean;
  staff: Array<{
    notified_at: string | null;
    confirmed_at?: string | null;
    start_time?: string | null;
    end_time?: string | null;
    timesheet_status?: string | null;
  }>;
  /** Phase 7: true when demand for a gear type on this date exceeds active case capacity. */
  gear_short?: boolean;
  /** Optional richer facts when workflows evaluate auto steps. */
  workflowFacts?: Partial<WorkflowEventFacts> | null;
};

/** Days before the event at which each basic check starts to count. */
export const BASIC_CHECK_WINDOWS = {
  no_crew_assigned: 30,
  crew_not_notified: 7,
  no_run_of_show: 5,
  gear_short: 14,
} as const;

/** Basic chip key → the workflow auto-check that covers the same fact. */
const BASIC_TO_AUTO_CHECK: Record<string, string> = {
  no_crew_assigned: "staff_assigned",
  crew_not_notified: "staff_notified",
  no_run_of_show: "run_of_show_generated",
  no_package: "package_chosen",
};

/** Auto checks whose facts the list does not load (planner, gear, signed docs). */
const LIST_UNEVALUABLE_CHECKS = new Set([
  "planner_started",
  "planner_complete",
  "gear_packed",
  "contract_signed",
]);

/** Checks about the client's money; never flagged on venue-paid events. */
const MONEY_CHECKS = new Set(["deposit_paid", "client_owes_zero", "balance_schedule_ok"]);

const BASIC_CHIP_ORDER = [
  "no_status",
  "no_crew_assigned",
  "crew_not_notified",
  "gear_short",
  "no_run_of_show",
  "no_package",
] as const;

/**
 * Basic list checks (always available). Labels match the mockup.
 * `coveredChecks` = auto-check keys the event's workflow already schedules;
 * those basic chips are skipped so the workflow's timing wins.
 */
export function basicAttentionChips(
  facts: ListAttentionFacts,
  todayYmd: string,
  coveredChecks: ReadonlySet<string> = new Set(),
): AttentionChip[] {
  const chips: AttentionChip[] = [];

  if (!facts.status_id || !facts.status_name?.trim()) {
    chips.push({ key: "no_status", label: "No status" });
    return chips;
  }

  const group = facts.status_group === undefined ? "booked" : facts.status_group;
  if (group !== "booked") return chips;

  const until = daysUntilEvent(facts.event_date, todayYmd);
  if (until == null || until < 0) return chips;

  const covered = (key: string) => coveredChecks.has(BASIC_TO_AUTO_CHECK[key]);
  const staffFacts = { staff: facts.staff } as WorkflowEventFacts;

  if (!AUTO_CHECKS.staff_assigned(staffFacts).done) {
    if (until <= BASIC_CHECK_WINDOWS.no_crew_assigned && !covered("no_crew_assigned")) {
      chips.push({ key: "no_crew_assigned", label: "No crew assigned" });
    }
  } else if (
    until <= BASIC_CHECK_WINDOWS.crew_not_notified &&
    !covered("crew_not_notified") &&
    !AUTO_CHECKS.staff_notified(staffFacts).done
  ) {
    chips.push({ key: "crew_not_notified", label: "Crew not notified" });
  }

  if (
    until <= BASIC_CHECK_WINDOWS.no_run_of_show &&
    !covered("no_run_of_show") &&
    !AUTO_CHECKS.run_of_show_generated({ has_run_of_show: facts.has_run_of_show } as WorkflowEventFacts).done
  ) {
    chips.push({ key: "no_run_of_show", label: "No run of show" });
  }

  if (!facts.has_package && !covered("no_package")) {
    chips.push({ key: "no_package", label: "No package" });
  }

  if (
    facts.gear_short &&
    until <= BASIC_CHECK_WINDOWS.gear_short
  ) {
    chips.push({ key: "gear_short", label: "Gear short" });
  }

  return chips.sort(
    (a, b) =>
      BASIC_CHIP_ORDER.indexOf(a.key as (typeof BASIC_CHIP_ORDER)[number]) -
      BASIC_CHIP_ORDER.indexOf(b.key as (typeof BASIC_CHIP_ORDER)[number]),
  );
}

/**
 * Chips from workflow steps that are past their timing and not done.
 * Pass only the current stage's steps (what the event page checklist shows).
 * Manual steps marked done/skipped in event_step_status are ignored. Auto steps
 * re-check via the library; checks the list cannot evaluate are skipped rather
 * than guessed, and money checks are skipped for venue-paid events.
 */
export function workflowOverdueChips(args: {
  steps: WorkflowStepRow[];
  statuses: EventStepStatusRow[];
  event: Pick<WorkflowEventFacts, "event_date" | "booked_date"> & Partial<WorkflowEventFacts>;
  todayYmd: string;
  stageStartedOn?: string | null;
  venuePaid?: boolean;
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
    if (step.completion === "auto") {
      const key = step.auto_check ?? "";
      const check = AUTO_CHECKS[key];
      if (!check || LIST_UNEVALUABLE_CHECKS.has(key)) continue;
      if (args.venuePaid && MONEY_CHECKS.has(key)) continue;
      done = check(args.event as WorkflowEventFacts).done;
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

/** Batch helper: compute chips for many events with a shared workflow step catalog. */
export function attentionChipsForEvents(args: {
  events: ListAttentionFacts[];
  todayYmd: string;
  workflowsEnabled: boolean;
  /** Current-stage steps for each event. Empty / missing = basic only. */
  stepsByEventId?: Map<string, WorkflowStepRow[]>;
  /** Every auto-check key in each event's workflow (any stage). */
  workflowChecksByEventId?: Map<string, ReadonlySet<string>>;
  statusesByEventId?: Map<string, EventStepStatusRow[]>;
}): Map<string, AttentionChip[]> {
  const out = new Map<string, AttentionChip[]>();
  for (const event of args.events) {
    const covered = args.workflowsEnabled
      ? args.workflowChecksByEventId?.get(event.id) ?? new Set<string>()
      : new Set<string>();
    const basic = basicAttentionChips(event, args.todayYmd, covered);
    let workflow: AttentionChip[] = [];
    if (args.workflowsEnabled && event.status_id) {
      const steps = args.stepsByEventId?.get(event.id) ?? [];
      const statuses = args.statusesByEventId?.get(event.id) ?? [];
      if (steps.length) {
        workflow = workflowOverdueChips({
          steps,
          statuses,
          venuePaid: event.venue_paid,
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
