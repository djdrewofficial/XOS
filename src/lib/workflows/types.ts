/** Shared types for editable event workflows (Phase 2). */

export type StatusGroup = "leads" | "pending" | "booked" | "lost";

export type EntryTimingAnchor = "event_date" | "booked_date";

export type StepTimingAnchor = "event_date" | "booked_date" | "stage_start" | "prior_step";

export type StepOwner = "office" | "crew" | "couple";

export type StepCompletion = "auto" | "manual";

export type WorkflowRow = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  journey_type_id: string | null;
  is_default: boolean;
  version: number;
  published_at: string | null;
  is_active: boolean;
  sort_order: number;
  updated_at: string;
};

export type WorkflowStageRow = {
  id: string;
  workflow_id: string;
  name: string;
  position: number;
  entry_status_group: StatusGroup | null;
  entry_timing_anchor: EntryTimingAnchor;
  entry_days_offset: number | null;
  primary_helper_id: string | null;
  is_active: boolean;
};

export type WorkflowStepRow = {
  id: string;
  stage_id: string;
  name: string;
  position: number;
  timing_anchor: StepTimingAnchor;
  timing_days: number | null;
  timing_prior_step_id: string | null;
  owner: StepOwner;
  completion: StepCompletion;
  auto_check: string | null;
  helper_id: string | null;
  builtin_action: string | null;
  is_active: boolean;
};

export type WorkflowRuleRow = {
  id: string;
  workflow_id: string;
  priority: number;
  event_type_id: string | null;
  venue_id: string | null;
  package_id: string | null;
  package_category_id: string | null;
  inquiry_source_id: string | null;
  is_active: boolean;
};

export type EventStepStatusRow = {
  event_id: string;
  step_id: string;
  done_at: string | null;
  done_by: string | null;
  source: "auto" | "manual" | "skipped" | null;
  note: string | null;
};

/** Minimal event facts needed to resolve stage + evaluate auto-checks. */
export type WorkflowEventFacts = {
  id: string;
  event_date: string | null;
  booked_date: string | null;
  quote_sent_date: string | null;
  contract_sent_date: string | null;
  contract_signed_date: string | null;
  status_group: StatusGroup | null;
  venue_id: string | null;
  event_type_id: string | null;
  package_id: string | null;
  package_category_id: string | null;
  inquiry_source_id: string | null;
  journey_type_id: string | null;
  workflow_id: string | null;
  workflow_override: boolean;
  client: {
    first_name?: string | null;
    last_name?: string | null;
    email?: string | null;
    cell_phone?: string | null;
  } | null;
  has_package: boolean;
  staff: Array<{
    notified_at: string | null;
    confirmed_at: string | null;
    start_time: string | null;
    end_time: string | null;
    timesheet_status: string | null;
  }>;
  payments_approved_total: number;
  deposit_value: number;
  balance_due: number;
  /**
   * Payer-model split (event_balances_by_payer). When `payer_model_on` is true,
   * money auto-checks and copy-pay-link use `client_balance` instead of
   * overall `balance_due`. Optional so classic / pre-payer callers stay valid.
   */
  payer_model_on?: boolean;
  client_balance?: number | null;
  venue_balance?: number | null;
  venue_label?: string | null;
  has_signed_document: boolean;
  has_run_of_show: boolean;
  equipment_count: number;
  packed_equipment_count: number;
  planner_started: boolean;
  planner_complete: boolean;
  /** True when the Planning readiness checklist has no open items. */
  run_of_show_ready: boolean;
};

export type EvaluatedStep = {
  step: WorkflowStepRow;
  done: boolean;
  source: "auto" | "manual" | "skipped" | null;
  statusText: string;
  overdue: boolean;
};

export type ResolvedWorkflowView = {
  workflow: WorkflowRow;
  stages: WorkflowStageRow[];
  currentStage: WorkflowStageRow | null;
  currentIndex: number;
  steps: EvaluatedStep[];
  primaryHelperId: string | null;
};
