import type { SupabaseClient } from "@supabase/supabase-js";
import {
  buildResolvedWorkflowView,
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
  /** Today in the company timezone (set when enabled). */
  todayYmd?: string;
};

type StatusFlags = {
  is_leads_group?: boolean | null;
  is_pending_group?: boolean | null;
  is_booked_group?: boolean | null;
  is_lost_sale_group?: boolean | null;
} | null;

/** The pre-workflows quote banner rule, kept exactly: some statuses (Ghost Lead)
    carry both the leads and lost flags and still show the banner. */
export function legacyChecklistVisible(status: StatusFlags): boolean {
  return !!(status?.is_leads_group || status?.is_pending_group);
}

/**
 * Workflow data for an event page. `settings` is the company_settings row read
 * in the page's main batch; it is null (or lacks workflows_enabled) before
 * migration 00257, which keeps the legacy checklist. Any failure past the flag
 * also falls back to legacy so the event page never breaks on workflow data.
 */
export async function loadWorkflowBundleForEvent(
  supabase: SupabaseClient,
  args: {
    settings: { workflows_enabled?: boolean | null; timezone?: string | null } | null;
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
      status?: StatusFlags;
      package?: { category_id?: string | null; deposit_value?: number | null } | null;
    };
    staff: WorkflowEventFacts["staff"];
    paymentsApprovedTotal: number;
    balanceDue: number;
    /** Payer-model split for money steps (optional; classic overall balance when omitted). */
    payerModelOn?: boolean;
    clientBalance?: number | null;
    venueBalance?: number | null;
    venueLabel?: string | null;
    hasSignedDocument: boolean;
    equipmentCount: number;
    packedEquipmentCount: number;
    plannerStarted: boolean;
    plannerComplete: boolean;
    /** Planning readiness checklist has no open items (Phase 8). */
    runOfShowReady?: boolean;
  },
): Promise<WorkflowPageBundle> {
  const legacy: WorkflowPageBundle = {
    enabled: false,
    view: null,
    showLegacyChecklist: legacyChecklistVisible(args.event.status ?? null),
  };

  if (!args.settings?.workflows_enabled) return legacy;

  try {
    const [wf, stages, steps, rules, stepStatuses, ros] = await Promise.all([
      supabase.from("workflows").select("*").eq("is_active", true).order("sort_order"),
      supabase.from("workflow_stages").select("*").order("position"),
      supabase.from("workflow_steps").select("*").eq("is_active", true).order("position"),
      supabase.from("workflow_rules").select("*").eq("is_active", true).order("priority"),
      supabase.from("event_step_status").select("*").eq("event_id", args.event.id),
      supabase
        .from("run_of_show_jobs")
        .select("id")
        .eq("event_id", args.event.id)
        .eq("status", "done")
        .limit(1)
        .maybeSingle(),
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
      status_group: statusGroupFromFlags(args.event.status ?? null),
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
      payer_model_on: !!args.payerModelOn,
      client_balance: args.clientBalance ?? null,
      venue_balance: args.venueBalance ?? null,
      venue_label: args.venueLabel ?? null,
      has_signed_document: args.hasSignedDocument,
      has_run_of_show: !ros.error && !!ros.data,
      equipment_count: args.equipmentCount,
      packed_equipment_count: args.packedEquipmentCount,
      planner_started: args.plannerStarted,
      planner_complete: args.plannerComplete,
      run_of_show_ready: !!args.runOfShowReady,
    };

    const todayYmd = todayYmdInTz(args.settings.timezone || "America/New_York");
    const view = buildResolvedWorkflowView({
      workflows: (wf.data ?? []) as WorkflowRow[],
      stages: (stages.data ?? []) as WorkflowStageRow[],
      steps: (steps.data ?? []) as WorkflowStepRow[],
      rules: (rules.data ?? []) as WorkflowRuleRow[],
      stepStatuses: (stepStatuses.error ? [] : stepStatuses.data ?? []) as EventStepStatusRow[],
      event: facts,
      todayYmd,
    });
    // Flag on but nothing seeded / no workflow resolves: keep today's banner.
    if (!view) return legacy;

    return {
      enabled: true,
      view,
      todayYmd,
      // When workflows are on, the Lead-stage auto-check covers missing info —
      // do not also show the legacy banner.
      showLegacyChecklist: false,
    };
  } catch {
    return legacy;
  }
}
