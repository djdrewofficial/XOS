export * from "./types";
export * from "./checks";
export * from "./dates";
export * from "./matchRules";
export * from "./resolveStage";
export * from "./evaluateSteps";

import type {
  EvaluatedStep,
  EventStepStatusRow,
  ResolvedWorkflowView,
  WorkflowEventFacts,
  WorkflowRow,
  WorkflowRuleRow,
  WorkflowStageRow,
  WorkflowStepRow,
} from "./types";
import { resolveWorkflowIdForEvent } from "./matchRules";
import { resolveCurrentStage } from "./resolveStage";
import { evaluateSteps } from "./evaluateSteps";
import { ymdFromDate } from "./dates";

export function statusGroupFromFlags(status: {
  is_leads_group?: boolean | null;
  is_pending_group?: boolean | null;
  is_booked_group?: boolean | null;
  is_lost_sale_group?: boolean | null;
} | null): WorkflowEventFacts["status_group"] {
  if (!status) return null;
  if (status.is_lost_sale_group) return "lost";
  if (status.is_booked_group) return "booked";
  if (status.is_pending_group) return "pending";
  if (status.is_leads_group) return "leads";
  return null;
}

/** Today's date in company timezone as YYYY-MM-DD (falls back to UTC). */
export function todayYmdInTz(timeZone = "America/New_York", now = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const y = parts.find((p) => p.type === "year")?.value;
    const m = parts.find((p) => p.type === "month")?.value;
    const d = parts.find((p) => p.type === "day")?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    /* ignore */
  }
  return ymdFromDate(now);
}

export function buildResolvedWorkflowView(args: {
  workflows: WorkflowRow[];
  stages: WorkflowStageRow[];
  steps: WorkflowStepRow[];
  rules: WorkflowRuleRow[];
  stepStatuses: EventStepStatusRow[];
  event: WorkflowEventFacts;
  todayYmd: string;
}): ResolvedWorkflowView | null {
  const defaultWf = args.workflows.find((w) => w.is_default && w.is_active) ?? null;
  const workflowId = resolveWorkflowIdForEvent({
    eventWorkflowId: args.event.workflow_id,
    workflowOverride: args.event.workflow_override,
    rules: args.rules,
    input: {
      event_type_id: args.event.event_type_id,
      venue_id: args.event.venue_id,
      package_id: args.event.package_id,
      package_category_id: args.event.package_category_id,
      inquiry_source_id: args.event.inquiry_source_id,
    },
    defaultWorkflowId: defaultWf?.id ?? null,
  });
  if (!workflowId) return null;

  const workflow = args.workflows.find((w) => w.id === workflowId && w.is_active);
  if (!workflow) return null;

  const stages = args.stages
    .filter((s) => s.workflow_id === workflow.id)
    .sort((a, b) => a.position - b.position);

  const currentStage = resolveCurrentStage(
    stages,
    {
      status_group: args.event.status_group,
      event_date: args.event.event_date,
      booked_date: args.event.booked_date ?? args.event.contract_signed_date,
    },
    args.todayYmd,
  );

  const activeStages = stages.filter((s) => s.is_active);
  const currentIndex = currentStage
    ? activeStages.findIndex((s) => s.id === currentStage.id)
    : -1;

  const stageSteps = currentStage
    ? args.steps.filter((s) => s.stage_id === currentStage.id)
    : [];

  const evaluated: EvaluatedStep[] = evaluateSteps({
    steps: stageSteps,
    event: args.event,
    statuses: args.stepStatuses,
    todayYmd: args.todayYmd,
  });

  return {
    workflow,
    stages,
    currentStage,
    currentIndex,
    steps: evaluated,
    primaryHelperId: currentStage?.primary_helper_id ?? null,
  };
}

/** Today's logic when the workflows feature flag is off: quote banner only for leads/pending. */
export function shouldShowLegacySigningChecklist(statusGroup: WorkflowEventFacts["status_group"]): boolean {
  return statusGroup === "leads" || statusGroup === "pending";
}
