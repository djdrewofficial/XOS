import { runAutoCheck } from "./checks";
import { daysSince, daysUntilEvent } from "./dates";
import type {
  EvaluatedStep,
  EventStepStatusRow,
  WorkflowEventFacts,
  WorkflowStepRow,
} from "./types";

export function evaluateSteps(args: {
  steps: WorkflowStepRow[];
  event: WorkflowEventFacts;
  statuses: EventStepStatusRow[];
  todayYmd: string;
  stageStartedOn?: string | null;
}): EvaluatedStep[] {
  const byId = new Map(args.statuses.map((s) => [s.step_id, s]));
  const active = args.steps.filter((s) => s.is_active).sort((a, b) => a.position - b.position);

  return active.map((step) => {
    const row = byId.get(step.id);
    let done = false;
    let source: EvaluatedStep["source"] = row?.source ?? null;
    let statusText = "";

    if (row?.done_at && (row.source === "manual" || row.source === "skipped")) {
      done = true;
      source = row.source;
      statusText = row.source === "skipped" ? "Skipped" : "Done";
    } else if (step.completion === "auto") {
      const result = runAutoCheck(step.auto_check, args.event);
      done = result.done;
      statusText = result.statusText;
      source = done ? "auto" : null;
    } else {
      done = false;
      statusText = "Manual check-off";
      source = null;
    }

    // Past events: online pay is closed, so never offer a copy-pay-link
    // action. Money auto-checks stay visible when the couple still owes —
    // the office needs to see that. If they owe nothing, evaluate normally.
    const until = daysUntilEvent(args.event.event_date, args.todayYmd);
    const past = until != null && until < 0;
    const outStep =
      past && step.builtin_action === "copy_pay_link"
        ? { ...step, builtin_action: null }
        : step;

    const overdue = !done && isStepOverdue(outStep, args.event, args.todayYmd, args.stageStartedOn);
    return { step: outStep, done, source, statusText, overdue };
  });
}

export function isStepOverdue(
  step: WorkflowStepRow,
  event: Pick<WorkflowEventFacts, "event_date" | "booked_date">,
  todayYmd: string,
  stageStartedOn?: string | null,
): boolean {
  if (step.timing_days == null) return false;

  if (step.timing_anchor === "event_date") {
    const until = daysUntilEvent(event.event_date, todayYmd);
    if (until == null) return false;
    // timing_days -7 means due when days-until <= 7 (i.e. we've reached that window)
    if (step.timing_days < 0) return until <= Math.abs(step.timing_days);
    // positive = days after event
    return until <= -step.timing_days;
  }

  if (step.timing_anchor === "booked_date") {
    const since = daysSince(event.booked_date, todayYmd);
    if (since == null) return false;
    return since >= (step.timing_days ?? 0);
  }

  if (step.timing_anchor === "stage_start") {
    const since = daysSince(stageStartedOn ?? null, todayYmd);
    if (since == null) return false;
    return since >= (step.timing_days ?? 0);
  }

  // prior_step: timing alone isn't enough without graph eval; treat as not overdue here.
  return false;
}

export function formatTimingLabel(step: WorkflowStepRow): string {
  if (step.timing_days == null) return "Any time";
  const n = Math.abs(step.timing_days);
  const unit = n === 1 ? "day" : "days";
  if (step.timing_anchor === "event_date") {
    if (step.timing_days < 0) return `${n} ${unit} before`;
    if (step.timing_days === 0) return "Event day";
    return `${n} ${unit} after`;
  }
  if (step.timing_anchor === "booked_date") {
    if (step.timing_days === 0) return "On booking";
    return `${n} ${unit} after booked`;
  }
  if (step.timing_anchor === "stage_start") {
    return `${n} ${unit} after stage start`;
  }
  return "After prior step";
}
