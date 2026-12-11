import type { SupabaseClient } from "@supabase/supabase-js";
import {
  buildResolvedWorkflowView,
  shouldShowLegacySigningChecklist,
  statusGroupFromFlags,
  todayYmdInTz,
  type ResolvedWorkflowView,
  type WorkflowEventFacts,
  type WorkflowRow,
  type WorkflowRuleRow,
  type WorkflowStageRow,
  type WorkflowStepRow,
  type EventStepStatusRow,
} from "./index";

export type WorkflowPageBundle = {
  enabled: boolean;
  view: ResolvedWorkflowView | null;
  showLegacyChecklist: boolean;
};

/**
 * Soft-loads workflow data for an event page. If migrations are not applied or
 * the feature flag is off, returns enabled=false and legacy checklist rules.
 */
export async function loadWorkflowBundleForEvent(
  supabase: SupabaseClient,
  args: {
    event: Record<string, unknown> & {
      id: string;
      event_date?: string | null;
      booked_date?: string | null;
      quote_sent_date?: string | null;
      contract_sent_date?: string | null;
      contract_signed_date?: string | null;
      venue_id?: string | null;
      event_type_id?: string | null;
      package_id?: string | null;
      inquiry_source_id?: string | null;
      journey_type_id?: string | null;
      workflow_id?: string | null;
      workflow_override?: boolean | null;
      deposit_value?: number | null;
      client?: WorkflowEventFacts["client"];
      status?: {
        is_leads_group?: boolean | null;
        is_pending_group?: boolean | null;
        is_booked_group?: boolean | null;
        is_lost_sale_group?: boolean | null;
      } | null;
      package?: { category_id?: string | null; deposit_value?: number | null } | null;
    };
    staff: WorkflowEventFacts["staff"];
    paymentsApprovedTotal: number;
    balanceDue: number;
    hasSignedDocument: boolean;
    hasRunOfShow: boolean;
    equipmentCount: number;
    packedEquipmentCount: number;
    plannerStarted: boolean;
    plannerComplete: boolean;
  },
): Promise<WorkflowPageBundle> {
  const statusGroup = statusGroupFromFlags(args.event.status ?? null);
  const legacy = { enabled: false, view: null, showLegacyChecklist: shouldShowLegacySigningChecklist(statusGroup) };

  const settingsRes = await supabase
    .from("company_settings")
    .select("workflows_enabled, timezone")
    .eq("id", true)
    .maybeSingle();

  if (settingsRes.error) {
    // Column or table missing → migrations not applied yet.
    return legacy;
  }

  const enabled = !!settingsRes.data?.workflows_enabled;
  if (!enabled) return legacy;

  const [wf, stages, steps, rules, stepStatuses] = await Promise.all([
    supabase.from("workflows").select("*").eq("is_active", true).order("sort_order"),
    supabase.from("workflow_stages").select("*").order("position"),
    supabase.from("workflow_steps").select("*").eq("is_active", true).order("position"),
    supabase.from("workflow_rules").select("*").eq("is_active", true).order("priority"),
    supabase.from("event_step_status").select("*").eq("event_id", args.event.id),
  ]);

  if (wf.error || stages.error || steps.error || rules.error) {
    return legacy;
  }

  const facts: WorkflowEventFacts = {
    id: args.event.id,
    event_date: args.event.event_date ?? null,
    booked_date: args.event.booked_date ?? args.event.contract_signed_date ?? null,
    quote_sent_date: args.event.quote_sent_date ?? null,
    contract_sent_date: args.event.contract_sent_date ?? null,
    contract_signed_date: args.event.contract_signed_date ?? null,
    status_group: statusGroup,
    venue_id: args.event.venue_id ?? null,
    event_type_id: args.event.event_type_id ?? null,
    package_id: args.event.package_id ?? null,
    package_category_id: args.event.package?.category_id ?? null,
    inquiry_source_id: args.event.inquiry_source_id ?? null,
    journey_type_id: args.event.journey_type_id ?? null,
    workflow_id: args.event.workflow_id ?? null,
    workflow_override: !!args.event.workflow_override,
    client: args.event.client ?? null,
    has_package: !!args.event.package_id,
    staff: args.staff,
    payments_approved_total: args.paymentsApprovedTotal,
    deposit_value: Number(args.event.deposit_value || args.event.package?.deposit_value || 0),
    balance_due: args.balanceDue,
    has_signed_document: args.hasSignedDocument,
    has_run_of_show: args.hasRunOfShow,
    equipment_count: args.equipmentCount,
    packed_equipment_count: args.packedEquipmentCount,
    planner_started: args.plannerStarted,
    planner_complete: args.plannerComplete,
  };

  const tz = (settingsRes.data?.timezone as string | null) || "America/New_York";
  const view = buildResolvedWorkflowView({
    workflows: (wf.data ?? []) as WorkflowRow[],
    stages: (stages.data ?? []) as WorkflowStageRow[],
    steps: (steps.data ?? []) as WorkflowStepRow[],
    rules: (rules.data ?? []) as WorkflowRuleRow[],
    stepStatuses: (stepStatuses.data ?? []) as EventStepStatusRow[],
    event: facts,
    todayYmd: todayYmdInTz(tz),
  });

  return {
    enabled: true,
    view,
    // When workflows are on, the Lead-stage auto-check covers missing info —
    // do not also show the legacy banner.
    showLegacyChecklist: false,
  };
}
