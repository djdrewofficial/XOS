import { runAutoCheck } from "./checks";
import { daysSince, daysUntilEvent } from "./dates";
import {
  clientBalanceCleared,
  isPureCopyPayLinkStep,
  venueBalanceOpen,
} from "./moneyFacts";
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

  const until = daysUntilEvent(args.event.event_date, args.todayYmd);
  const past = until != null && until < 0;
  const clientClear = clientBalanceCleared(args.event);
  // No client pay link when the client side is $0 (venue-billed leftover) or the event is past.
  const suppressClientPayLink = past || clientClear;

  const evaluated: EvaluatedStep[] = [];

  for (const step of active) {
    // Past events: drop pure "Copy pay link" office steps entirely — the Money
    // tab already explains that online pay is closed. Balance auto-checks stay.
    if (past && isPureCopyPayLinkStep(step)) continue;

    // Venue-billed / client clear: same — do not show a client Copy pay link step.
    if (!past && clientClear && isPureCopyPayLinkStep(step)) continue;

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

    let outStep = step;
    if (suppressClientPayLink && step.builtin_action === "copy_pay_link") {
      outStep = { ...step, builtin_action: null };
    }
    // Venue-facing balance step: never attach a client pay-link action.
    if (
      !done &&
      step.auto_check === "client_owes_zero" &&
      clientClear &&
      venueBalanceOpen(args.event)
    ) {
      outStep = { ...outStep, builtin_action: null };
    }

    const overdue = !done && isStepOverdue(outStep, args.event, args.todayYmd, args.stageStartedOn);
    evaluated.push({ step: outStep, done, source, statusText, overdue });
  }

  return evaluated;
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

/**
 * Headline + subhead for the Next Step card. Past events never headline
 * "Copy pay link"; unpaid balance becomes "Collect balance" with online-pay closed.
 */
export function nextStepPresentation(args: {
  steps: EvaluatedStep[];
  eventDate: string | null;
  todayYmd: string;
  stageName: string;
  workflowName: string;
  workflowDescription?: string | null;
}): { headline: string; subhead: string } {
  const until = daysUntilEvent(args.eventDate, args.todayYmd);
  const past = until != null && until < 0;
  const open = args.steps.filter((s) => !s.done);
  const first = open[0] ?? null;

  const openMoney =
    open.find((s) => s.step.auto_check === "client_owes_zero") ??
    open.find((s) => /balance|owe|collect/i.test(s.step.name) || /owe|balance due/i.test(s.statusText));

  if (past && openMoney) {
    return {
      headline: "Collect balance",
      subhead: "Online payment is closed · record payments manually on the Money tab",
    };
  }

  const headline =
    first && !/^copy pay link$/i.test(first.step.name)
      ? first.step.name
      : first && past
        ? "Collect balance"
        : first?.step.name ?? `Continue ${args.stageName}`;

  // If the only open step left would have been copy-pay-link naming on a past
  // event (should already be filtered), still avoid that headline.
  const safeHeadline = past && /^copy pay link$/i.test(headline) ? "Collect balance" : headline;

  const subhead =
    args.workflowDescription?.trim() || `${args.workflowName} · ${open.length} open step(s)`;

  return { headline: safeHeadline, subhead };
}
