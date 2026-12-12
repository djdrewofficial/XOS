/**
 * Server-side Events list v2 loader (office staff only; field staff keep the
 * classic list scoped to their assigned events).
 *
 * Two paths, both bounded and free of per-row queries:
 * - Upcoming views (needs attention, today & this week, upcoming, unstaffed,
 *   balance due) need attention / crew / money facts, so every upcoming event is
 *   loaded in pages and related rows are fetched in id chunks, then filtered,
 *   counted, sorted, and paged in memory.
 * - Past, leads, and all are filtered, counted, sorted, and paged in SQL; only
 *   the visible page's related rows are loaded.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { displayPhone } from "@/lib/phone";
import { DEFAULT_COMPANY_TZ } from "@/lib/companyTimezone";
import { eventFinancialsHidden } from "@/lib/signingRequirements";
import { statusGroupFromFlags, todayYmdInTz } from "@/lib/workflows/index";
import { resolveWorkflowIdForEvent } from "@/lib/workflows/matchRules";
import { resolveCurrentStage } from "@/lib/workflows/resolveStage";
import type {
  EventStepStatusRow,
  WorkflowRuleRow,
  WorkflowStageRow,
  WorkflowStepRow,
  WorkflowRow,
} from "@/lib/workflows/types";
import { attentionChipsForEvents, eventNeedsAttention, type AttentionChip, type ListAttentionFacts } from "./attention";
import { readPayerModelFlag } from "@/lib/payer/flag";
import { splitEventMoney } from "@/lib/payer/eventMoney";
import { buildResolveContext, loadPayerRuleBook, type PayerRuleBook } from "@/lib/payer/loadContext";
import type { Payer, PayerSource } from "@/lib/payer/types";
import { listMoneyColumn, type ListMoneyInput } from "./money";
import {
  eventListQueryString,
  filtersFromQuery,
  parseEventListSearchParams,
  queryFromSavedFilters,
  type EventListQuery,
  type SavedViewFilters,
} from "./params";
import { formatEventDateLabel, formatRelativeEventDate } from "./relativeDate";
import {
  SEARCH_CLIENT_ID_CAP,
  SEARCH_VENUE_ID_CAP,
  clientCandidateOrFilter,
  clientMatchesSearch,
  eventMatchesSearch,
  eventSearchOrFilter,
} from "./search";
import { BUILTIN_VIEWS, isUpcomingView, matchesBuiltinView, type BuiltinViewId } from "./views";
import type { EventListCrewMember, EventListPageData, EventListRow } from "./types";

type Sb = SupabaseClient;

/** PostgREST returns at most 1000 rows per request; page through anything larger. */
const PAGE_ROWS = 1000;
/** Ids per `in.(...)` filter, keeping request URLs well under proxy limits. */
const ID_CHUNK = 100;

type RangeResult<T> = { data: T[] | null; error: { message: string } | null };
type RangeQuery<T> = { range(from: number, to: number): PromiseLike<RangeResult<T>> };

async function fetchAllPages<T>(make: () => RangeQuery<T>, label: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE_ROWS) {
    const { data, error } = await make().range(from, from + PAGE_ROWS - 1);
    if (error) throw new Error(`Events list: ${label}: ${error.message}`);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE_ROWS) return out;
  }
}

async function fetchByEventIds<T>(
  ids: string[],
  make: (chunk: string[]) => RangeQuery<T>,
  label: string,
): Promise<T[]> {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK) chunks.push(ids.slice(i, i + ID_CHUNK));
  const parts = await Promise.all(chunks.map((chunk) => fetchAllPages(() => make(chunk), label)));
  return parts.flat();
}

function unwrapOne<T>(raw: unknown): T | null {
  if (raw == null) return null;
  if (Array.isArray(raw)) return (raw[0] as T) ?? null;
  return raw as T;
}

function initials(first: string, last: string): string {
  const a = first.trim().charAt(0);
  const b = last.trim().charAt(0);
  return `${a}${b}`.toUpperCase() || "?";
}

type StatusEmbed = {
  name: string;
  color: string | null;
  text_color: string | null;
  is_leads_group: boolean | null;
  is_pending_group: boolean | null;
  is_booked_group: boolean | null;
  is_lost_sale_group: boolean | null;
  hide_financials: boolean | null;
};

type LightEvent = {
  id: string;
  event_number: number | null;
  name: string | null;
  event_date: string | null;
  booked_date: string | null;
  quote_sent_date: string | null;
  contract_sent_date: string | null;
  contract_signed_date: string | null;
  status_id: string | null;
  venue_id: string | null;
  event_type_id: string | null;
  package_id: string | null;
  inquiry_source_id: string | null;
  journey_type_id: string | null;
  workflow_id: string | null;
  workflow_override: boolean | null;
  hide_financials: boolean | null;
  package_payer: Payer | null;
  package_payer_source: PayerSource | null;
  package_billing_partner_id: string | null;
  fees_payer: Payer | null;
  fees_payer_source: PayerSource | null;
  fees_billing_partner_id: string | null;
  payer_mode: string | null;
  package_price_override: number | null;
  package_price_locked: number | null;
  overtime_fee: number | null;
  travel_fee: number | null;
  discount1_amount: number | null;
  discount2_amount: number | null;
  deposit_value: number | null;
  client_id: string | null;
  client: { first_name: string; last_name: string; cell_phone: string | null; email: string | null } | null;
  status: StatusEmbed | null;
  package: {
    name: string;
    default_price: number | null;
    deposit_value: number | null;
    category_id: string | null;
    hide_financials: boolean | null;
  } | null;
  venue: { name: string; setup_fee: number | null } | null;
  event_type: { name: string; hide_financials: boolean | null } | null;
};

const EVENT_SELECT_BASE = [
  "id, event_number, name, event_date, booked_date, quote_sent_date, contract_sent_date, contract_signed_date,",
  "status_id, venue_id, event_type_id, package_id, inquiry_source_id, journey_type_id, workflow_id, workflow_override,",
  "hide_financials, client_id,",
  "package_price_override, package_price_locked, overtime_fee, travel_fee, discount1_amount, discount2_amount, deposit_value,",
  "client:clients(first_name, last_name, cell_phone, email),",
  "status:event_statuses(name, color, text_color, is_leads_group, is_pending_group, is_booked_group, is_lost_sale_group, hide_financials),",
  "package:packages(name, default_price, deposit_value, category_id, hide_financials),",
  "venue:venues(name, setup_fee),",
  "event_type:event_types(name, hide_financials)",
].join(" ");

/** Includes payer columns from migration 00261 — only when payer_model_enabled. */
const EVENT_SELECT_PAYER = EVENT_SELECT_BASE.replace(
  "hide_financials, client_id,",
  "hide_financials, package_payer, package_payer_source, package_billing_partner_id, fees_payer, fees_payer_source, fees_billing_partner_id, payer_mode, client_id,",
);

const EVENT_SELECT = EVENT_SELECT_BASE;

function normalizeEvent(raw: Record<string, unknown>): LightEvent {
  const s = (k: string) => (raw[k] as string | null | undefined) ?? null;
  const n = (k: string) => (raw[k] as number | null | undefined) ?? null;
  return {
    id: raw.id as string,
    event_number: n("event_number"),
    name: s("name"),
    event_date: s("event_date"),
    booked_date: s("booked_date"),
    quote_sent_date: s("quote_sent_date"),
    contract_sent_date: s("contract_sent_date"),
    contract_signed_date: s("contract_signed_date"),
    status_id: s("status_id"),
    venue_id: s("venue_id"),
    event_type_id: s("event_type_id"),
    package_id: s("package_id"),
    inquiry_source_id: s("inquiry_source_id"),
    journey_type_id: s("journey_type_id"),
    workflow_id: s("workflow_id"),
    workflow_override: (raw.workflow_override as boolean | null | undefined) ?? null,
    hide_financials: (raw.hide_financials as boolean | null | undefined) ?? null,
    package_payer: (raw.package_payer as Payer | null | undefined) ?? null,
    package_payer_source: (raw.package_payer_source as PayerSource | null | undefined) ?? null,
    package_billing_partner_id: s("package_billing_partner_id"),
    fees_payer: (raw.fees_payer as Payer | null | undefined) ?? null,
    fees_payer_source: (raw.fees_payer_source as PayerSource | null | undefined) ?? null,
    fees_billing_partner_id: s("fees_billing_partner_id"),
    payer_mode: s("payer_mode"),
    package_price_override: n("package_price_override"),
    package_price_locked: n("package_price_locked"),
    overtime_fee: n("overtime_fee"),
    travel_fee: n("travel_fee"),
    discount1_amount: n("discount1_amount"),
    discount2_amount: n("discount2_amount"),
    deposit_value: n("deposit_value"),
    client_id: s("client_id"),
    client: unwrapOne(raw.client),
    status: unwrapOne(raw.status),
    package: unwrapOne(raw.package),
    venue: unwrapOne(raw.venue),
    event_type: unwrapOne(raw.event_type),
  };
}

type SavedViewRow = {
  id: string;
  name: string;
  filters: SavedViewFilters;
  is_shared: boolean;
  user_id: string;
  sort_order: number;
};

/** Own views first, then shared ones. Before migration 00260 the table is missing → none. */
async function loadSavedViews(supabase: Sb): Promise<SavedViewRow[]> {
  const { data, error } = await supabase
    .from("event_list_saved_views")
    .select("id, name, filters, is_shared, user_id, sort_order")
    .order("sort_order")
    .order("created_at")
    .limit(50);
  if (error) return [];
  return (data ?? []) as SavedViewRow[];
}

async function loadFilterOptions(supabase: Sb) {
  const [statuses, venues, employees, types] = await Promise.all([
    supabase.from("event_statuses").select("id, name, is_active, is_leads_group").order("sort_order"),
    supabase.from("venues").select("id, name").order("name").limit(1000),
    supabase.from("employees").select("id, first_name, last_name").eq("is_active", true).order("first_name").limit(500),
    supabase.from("event_types").select("id, name").eq("is_active", true).order("name"),
  ]);
  const statusRows = (statuses.data ?? []) as Array<{
    id: string;
    name: string;
    is_active: boolean | null;
    is_leads_group: boolean | null;
  }>;
  return {
    leadStatusIds: statusRows.filter((s) => s.is_leads_group).map((s) => s.id),
    statusOptions: statusRows.filter((s) => s.is_active !== false).map((s) => ({ id: s.id, label: s.name })),
    venueOptions: (venues.data ?? []).map((v) => ({ id: v.id as string, label: v.name as string })),
    crewOptions: (employees.data ?? []).map((e) => ({
      id: e.id as string,
      label: `${e.first_name ?? ""} ${e.last_name ?? ""}`.trim(),
    })),
    typeOptions: (types.data ?? []).map((t) => ({ id: t.id as string, label: t.name as string })),
  };
}

type StaffFact = ListAttentionFacts["staff"][number];

type RelatedBundles = {
  staffByEvent: Map<string, EventListCrewMember[]>;
  staffFactsByEvent: Map<string, StaffFact[]>;
  paidByEvent: Map<string, number>;
  addonTotalByEvent: Map<string, number>;
  /** Per-event add-on lines with stored payer + catalog category (Phase 5). */
  addonLinesByEvent: Map<string, AddonPayerLine[]>;
  /** Approved payments with method + stored payer (Phase 5). */
  paymentLinesByEvent: Map<string, PaymentPayerLine[]>;
  /** Payer rules + partners; null when payer_model_enabled is off. */
  payerRuleBook: PayerRuleBook | null;
  rosDone: Set<string>;
  statusesByEventId: Map<string, EventStepStatusRow[]>;
  payerModelEnabled: boolean;
  /** Phase 7: event ids whose gear demand exceeds active case capacity on their date. */
  gearShortEventIds: Set<string>;
};

type AddonPayerLine = {
  id: string;
  addonId: string | null;
  categoryId: string | null;
  amount: number;
  payer: Payer | null;
  payerSource: PayerSource | null;
  billingPartnerId: string | null;
};
type PaymentPayerLine = { id: string; amount: number; method: string | null; payer: Payer | null; billingPartnerId: string | null };

async function loadRelatedBundles(
  supabase: Sb,
  eventIds: string[],
  workflowsEnabled: boolean,
  payerModelEnabled = false,
): Promise<RelatedBundles> {
  type StaffRow = {
    event_id: string;
    employee_id: string | null;
    notified_at: string | null;
    confirmed_at: string | null;
    start_time: string | null;
    end_time: string | null;
    timesheet_status: string | null;
    employee: unknown;
  };
  type AddonRow = {
    id: string;
    event_id: string;
    addon_id?: string | null;
    quantity: number | null;
    price_override: number | null;
    price_locked: number | null;
    payer?: Payer | null;
    payer_source?: PayerSource | null;
    billing_partner_id?: string | null;
    addon: unknown;
  };
  type PayRow = {
    id: string;
    event_id: string | null;
    amount: number;
    method?: string | null;
    payer?: Payer | null;
    billing_partner_id?: string | null;
  };

  const [staffRows, payRows, addonRows, rosRows, stepRows, payerRuleBook] = await Promise.all([
    fetchByEventIds<StaffRow>(
      eventIds,
      (chunk) =>
        supabase
          .from("event_staff")
          .select(
            "id, event_id, employee_id, notified_at, confirmed_at, start_time, end_time, timesheet_status, employee:employees!event_staff_employee_id_fkey(id, first_name, last_name)",
          )
          .in("event_id", chunk)
          .order("id") as unknown as RangeQuery<StaffRow>,
      "crew",
    ),
    fetchByEventIds<PayRow>(
      eventIds,
      (chunk) =>
        supabase
          .from("payments")
          .select(payerModelEnabled ? "id, event_id, amount, method, payer, billing_partner_id" : "id, event_id, amount, method")
          .eq("status", "approved")
          .is("deleted_at", null)
          .in("event_id", chunk)
          .order("id") as unknown as RangeQuery<PayRow>,
      "payments",
    ),
    fetchByEventIds<AddonRow>(
      eventIds,
      (chunk) =>
        supabase
          .from("event_addons")
          .select(
            payerModelEnabled
              ? "id, event_id, addon_id, quantity, price_override, price_locked, payer, payer_source, billing_partner_id, addon:addons(default_price, category_id)"
              : "id, event_id, quantity, price_override, price_locked, addon:addons(default_price)",
          )
          .in("event_id", chunk)
          .order("id") as unknown as RangeQuery<AddonRow>,
      "add-ons",
    ),
    fetchByEventIds<{ event_id: string }>(
      eventIds,
      (chunk) =>
        supabase
          .from("run_of_show_jobs")
          .select("id, event_id")
          .eq("status", "done")
          .in("event_id", chunk)
          .order("id") as unknown as RangeQuery<{ event_id: string }>,
      "run of show",
    ),
    workflowsEnabled
      ? fetchByEventIds<EventStepStatusRow>(
          eventIds,
          (chunk) =>
            supabase
              .from("event_step_status")
              .select("event_id, step_id, done_at, done_by, source, note")
              .in("event_id", chunk)
              .order("event_id")
              .order("step_id") as unknown as RangeQuery<EventStepStatusRow>,
          "workflow steps",
        ).catch(() => [] as EventStepStatusRow[])
      : Promise.resolve([] as EventStepStatusRow[]),
    payerModelEnabled ? loadPayerRuleBook(supabase) : Promise.resolve(null),
  ]);

  const staffByEvent = new Map<string, EventListCrewMember[]>();
  const staffFactsByEvent = new Map<string, StaffFact[]>();
  for (const row of staffRows) {
    const facts = staffFactsByEvent.get(row.event_id) ?? [];
    facts.push({
      notified_at: row.notified_at,
      confirmed_at: row.confirmed_at,
      start_time: row.start_time,
      end_time: row.end_time,
      timesheet_status: row.timesheet_status,
    });
    staffFactsByEvent.set(row.event_id, facts);

    const emp = unwrapOne<{ id?: string; first_name?: string; last_name?: string }>(row.employee);
    const first = (emp?.first_name ?? "").trim();
    const last = (emp?.last_name ?? "").trim();
    if (!first && !last) continue;
    const list = staffByEvent.get(row.event_id) ?? [];
    list.push({
      employeeId: emp?.id ?? row.employee_id ?? null,
      firstName: first,
      lastName: last,
      initials: initials(first, last),
      notifiedAt: row.notified_at,
    });
    staffByEvent.set(row.event_id, list);
  }

  const paidByEvent = new Map<string, number>();
  const paymentLinesByEvent = new Map<string, PaymentPayerLine[]>();
  for (const p of payRows) {
    if (!p.event_id) continue;
    paidByEvent.set(p.event_id, (paidByEvent.get(p.event_id) ?? 0) + Number(p.amount));
    const list = paymentLinesByEvent.get(p.event_id) ?? [];
    list.push({
      id: p.id,
      amount: Number(p.amount),
      method: p.method ?? null,
      payer: p.payer ?? null,
      billingPartnerId: p.billing_partner_id ?? null,
    });
    paymentLinesByEvent.set(p.event_id, list);
  }

  const addonTotalByEvent = new Map<string, number>();
  const addonLinesByEvent = new Map<string, AddonPayerLine[]>();
  for (const a of addonRows) {
    const ad = unwrapOne<{ default_price?: number; category_id?: string | null }>(a.addon);
    const line = (a.quantity ?? 1) * Number(a.price_override ?? a.price_locked ?? ad?.default_price ?? 0);
    addonTotalByEvent.set(a.event_id, (addonTotalByEvent.get(a.event_id) ?? 0) + line);
    const list = addonLinesByEvent.get(a.event_id) ?? [];
    list.push({
      id: a.id,
      addonId: a.addon_id ?? null,
      categoryId: ad?.category_id ?? null,
      amount: line,
      payer: a.payer ?? null,
      payerSource: a.payer_source ?? null,
      billingPartnerId: a.billing_partner_id ?? null,
    });
    addonLinesByEvent.set(a.event_id, list);
  }

  const statusesByEventId = new Map<string, EventStepStatusRow[]>();
  for (const row of stepRows) {
    const list = statusesByEventId.get(row.event_id) ?? [];
    list.push(row);
    statusesByEventId.set(row.event_id, list);
  }

  // Phase 7 gear-short attention (soft-fail before 00264). Demand is summed over
  // every event on the same dates (not just the ones in this view) that holds
  // gear — no status yet, or a status counting toward availability — matching
  // gear_shortages() in 00264. Every `in` list is chunked (ID_CHUNK).
  const gearShortEventIds = new Set<string>();
  try {
    type GearReq = {
      event_id: string;
      gear_type_id: string;
      quantity: number;
      venue_provides: boolean;
      event: { event_date: string | null; status_id: string | null; status: unknown } | null;
    };
    const [sysRes, evDateRows] = await Promise.all([
      supabase
        .from("equipment_systems")
        .select("gear_type_id, contents_qty, status, is_active")
        .not("gear_type_id", "is", null)
        .eq("is_active", true),
      fetchByEventIds<{ id: string; event_date: string | null }>(
        eventIds,
        (chunk) =>
          supabase
            .from("events")
            .select("id, event_date")
            .in("id", chunk)
            .order("id") as unknown as RangeQuery<{ id: string; event_date: string | null }>,
        "gear event dates",
      ),
    ]);
    if (sysRes.error) throw sysRes.error;
    const capacity = new Map<string, number>();
    for (const s of sysRes.data ?? []) {
      if (s.status && s.status !== "active") continue;
      const gt = s.gear_type_id as string;
      capacity.set(gt, (capacity.get(gt) ?? 0) + Math.max(1, Number(s.contents_qty ?? 1)));
    }
    const dateByEvent = new Map(evDateRows.map((e) => [e.id, e.event_date]));
    const dates = [...new Set(evDateRows.map((e) => e.event_date).filter((d): d is string => !!d))];
    const reqRes = await fetchByEventIds<GearReq>(
      dates,
      (chunk) =>
        supabase
          .from("event_gear_requirements")
          .select(
            "event_id, gear_type_id, quantity, venue_provides, event:events!inner(event_date, archived_at, status_id, status:event_statuses(counts_availability))",
          )
          .in("event.event_date", chunk)
          .is("event.archived_at", null)
          .order("id") as unknown as RangeQuery<GearReq>,
      "gear requirements",
    );
    const demandByDateType = new Map<string, number>();
    for (const r of reqRes) {
      if (r.venue_provides || !r.event?.event_date) continue;
      const st = unwrapOne<{ counts_availability: boolean | null }>(r.event.status);
      if (r.event.status_id && !st?.counts_availability) continue;
      const key = `${r.event.event_date}|${r.gear_type_id}`;
      demandByDateType.set(key, (demandByDateType.get(key) ?? 0) + Number(r.quantity));
    }
    const inView = new Set(eventIds);
    for (const r of reqRes) {
      if (r.venue_provides || !inView.has(r.event_id) || gearShortEventIds.has(r.event_id)) continue;
      const date = dateByEvent.get(r.event_id);
      if (!date) continue;
      const needed = demandByDateType.get(`${date}|${r.gear_type_id}`) ?? 0;
      if (needed > (capacity.get(r.gear_type_id) ?? 0)) gearShortEventIds.add(r.event_id);
    }
  } catch {
    // Table / columns missing (before 00264): leave gearShortEventIds empty.
  }

  return {
    staffByEvent,
    staffFactsByEvent,
    paidByEvent,
    addonTotalByEvent,
    addonLinesByEvent,
    paymentLinesByEvent,
    rosDone: new Set(rosRows.map((r) => r.event_id)),
    statusesByEventId,
    payerModelEnabled,
    payerRuleBook,
    gearShortEventIds,
  };
}

type WorkflowCatalog = {
  workflows: WorkflowRow[];
  stages: WorkflowStageRow[];
  steps: WorkflowStepRow[];
  rules: WorkflowRuleRow[];
};

async function loadWorkflowCatalog(supabase: Sb, enabled: boolean): Promise<WorkflowCatalog | null> {
  if (!enabled) return null;
  const [wf, stages, steps, rules] = await Promise.all([
    supabase.from("workflows").select("*").eq("is_active", true).order("sort_order"),
    supabase.from("workflow_stages").select("*").order("position"),
    supabase.from("workflow_steps").select("*").eq("is_active", true).order("position"),
    supabase.from("workflow_rules").select("*").eq("is_active", true).order("priority"),
  ]);
  // Same fallback as the event page: any workflow read failure → basic checks only.
  if (wf.error || stages.error || steps.error || rules.error) return null;
  return {
    workflows: (wf.data ?? []) as WorkflowRow[],
    stages: (stages.data ?? []) as WorkflowStageRow[],
    steps: (steps.data ?? []) as WorkflowStepRow[],
    rules: (rules.data ?? []) as WorkflowRuleRow[],
  };
}

/** Current-stage steps (what the event page checklist shows) + every auto check in the workflow. */
function workflowStepsForEvent(
  event: LightEvent,
  catalog: WorkflowCatalog,
  todayYmd: string,
): { currentSteps: WorkflowStepRow[]; autoChecks: Set<string> } {
  const empty = { currentSteps: [], autoChecks: new Set<string>() };
  const defaultWf = catalog.workflows.find((w) => w.is_default) ?? null;
  const workflowId = resolveWorkflowIdForEvent({
    eventWorkflowId: event.workflow_id,
    workflowOverride: !!event.workflow_override,
    rules: catalog.rules,
    input: {
      event_type_id: event.event_type_id,
      venue_id: event.venue_id,
      package_id: event.package_id,
      package_category_id: event.package?.category_id ?? null,
      inquiry_source_id: event.inquiry_source_id,
    },
    defaultWorkflowId: defaultWf?.id ?? null,
  });
  if (!workflowId || !catalog.workflows.some((w) => w.id === workflowId)) return empty;

  const stages = catalog.stages.filter((s) => s.workflow_id === workflowId);
  const stageIds = new Set(stages.filter((s) => s.is_active).map((s) => s.id));
  const autoChecks = new Set(
    catalog.steps.filter((s) => stageIds.has(s.stage_id) && s.auto_check).map((s) => s.auto_check as string),
  );
  const current = resolveCurrentStage(
    stages,
    {
      status_group: statusGroupFromFlags(event.status),
      event_date: event.event_date,
      booked_date: event.booked_date ?? event.contract_signed_date,
    },
    todayYmd,
  );
  const currentSteps = current ? catalog.steps.filter((s) => s.stage_id === current.id) : [];
  return { currentSteps, autoChecks };
}

function eventTotal(event: LightEvent, addonTotal: number): number {
  const pkgPrice = Number(event.package_price_override ?? event.package_price_locked ?? event.package?.default_price ?? 0);
  return (
    pkgPrice +
    addonTotal +
    Number(event.overtime_fee ?? 0) +
    Number(event.travel_fee ?? 0) +
    Number(event.venue?.setup_fee ?? 0) -
    Number(event.discount1_amount ?? 0) -
    Number(event.discount2_amount ?? 0)
  );
}

function moneyInputFor(event: LightEvent, related: RelatedBundles): ListMoneyInput {
  const paid = related.paidByEvent.get(event.id) ?? 0;
  const total = eventTotal(event, related.addonTotalByEvent.get(event.id) ?? 0);
  const base: ListMoneyInput = {
    paid,
    total,
    hide_financials: event.hide_financials,
    package: event.package,
    status: event.status,
    event_type: event.event_type,
  };
  if (!related.payerModelEnabled || !related.payerRuleBook) return base;

  const addonLines = related.addonLinesByEvent.get(event.id) ?? [];
  const addonCategories: Record<string, string | null> = {};
  for (const a of addonLines) if (a.addonId) addonCategories[a.addonId] = a.categoryId;
  const ctx = buildResolveContext(event, related.payerRuleBook, {
    packageCategoryId: event.package?.category_id ?? null,
    addonCategories,
  });
  const split = splitEventMoney({
    ctx,
    lines: [
      {
        key: "package",
        kind: "package",
        itemId: event.package_id,
        amount: Number(event.package_price_override ?? event.package_price_locked ?? event.package?.default_price ?? 0),
        storedPayer: event.package_payer,
        payerSource: event.package_payer_source,
        billingPartnerId: event.package_billing_partner_id,
      },
      {
        key: "fees",
        kind: "fees",
        itemId: null,
        amount: Number(event.overtime_fee ?? 0) + Number(event.travel_fee ?? 0) + Number(event.venue?.setup_fee ?? 0),
        storedPayer: event.fees_payer,
        payerSource: event.fees_payer_source,
        billingPartnerId: event.fees_billing_partner_id,
      },
      ...addonLines.map((a) => ({
        key: `addon:${a.id}`,
        kind: "addon" as const,
        itemId: a.addonId,
        amount: a.amount,
        storedPayer: a.payer,
        payerSource: a.payerSource,
        billingPartnerId: a.billingPartnerId,
      })),
    ],
    discountAmount: Number(event.discount1_amount ?? 0) + Number(event.discount2_amount ?? 0),
    payments: (related.paymentLinesByEvent.get(event.id) ?? []).map((p) => ({
      key: p.id,
      amount: p.amount,
      status: "approved",
      storedPayer: p.payer,
      method: p.method,
      billingPartnerId: p.billingPartnerId,
    })),
  });
  return {
    ...base,
    payerModelEnabled: true,
    clientPaid: split.clientPaid,
    clientTotal: split.clientCharges,
    clientBalance: split.clientBalance,
  };
}

function computeAttention(
  events: LightEvent[],
  related: RelatedBundles,
  catalog: WorkflowCatalog | null,
  todayYmd: string,
): Map<string, AttentionChip[]> {
  const stepsByEventId = new Map<string, WorkflowStepRow[]>();
  const workflowChecksByEventId = new Map<string, ReadonlySet<string>>();
  const facts: ListAttentionFacts[] = events.map((e) => {
    if (catalog) {
      const wf = workflowStepsForEvent(e, catalog, todayYmd);
      stepsByEventId.set(e.id, wf.currentSteps);
      workflowChecksByEventId.set(e.id, wf.autoChecks);
    }
    const money = moneyInputFor(e, related);
    const venuePaid = eventFinancialsHidden(money);
    return {
      id: e.id,
      event_date: e.event_date,
      booked_date: e.booked_date ?? e.contract_signed_date,
      status_id: e.status_id,
      status_name: e.status?.name ?? null,
      status_group: statusGroupFromFlags(e.status),
      venue_paid: venuePaid,
      has_package: !!e.package_id,
      has_run_of_show: related.rosDone.has(e.id),
      staff: related.staffFactsByEvent.get(e.id) ?? [],
      gear_short: related.gearShortEventIds.has(e.id),
      workflowFacts: {
        quote_sent_date: e.quote_sent_date,
        contract_sent_date: e.contract_sent_date,
        contract_signed_date: e.contract_signed_date,
        status_group: statusGroupFromFlags(e.status),
        venue_id: e.venue_id,
        event_type_id: e.event_type_id,
        package_id: e.package_id,
        package_category_id: e.package?.category_id ?? null,
        inquiry_source_id: e.inquiry_source_id,
        journey_type_id: e.journey_type_id,
        workflow_id: e.workflow_id,
        workflow_override: !!e.workflow_override,
        client: e.client,
        deposit_value: Number(e.deposit_value || e.package?.deposit_value || 0),
        payments_approved_total: money.paid,
        balance_due: money.total - money.paid,
      },
    };
  });
  return attentionChipsForEvents({
    events: facts,
    todayYmd,
    workflowsEnabled: !!catalog,
    stepsByEventId,
    workflowChecksByEventId,
    statusesByEventId: related.statusesByEventId,
  });
}

type ListFilters = Pick<
  EventListQuery,
  "q" | "statusId" | "venueId" | "crewId" | "typeId" | "from" | "to" | "showArchived"
>;

/** In-memory twin of applySqlFilters() for the upcoming set. */
function matchesFilters(e: LightEvent, f: ListFilters, related: RelatedBundles): boolean {
  if (f.statusId && e.status_id !== f.statusId) return false;
  if (f.venueId && e.venue_id !== f.venueId) return false;
  if (f.typeId && e.event_type_id !== f.typeId) return false;
  if (f.crewId && !(related.staffByEvent.get(e.id) ?? []).some((c) => c.employeeId === f.crewId)) return false;
  const date = e.event_date?.slice(0, 10) ?? null;
  if (f.from && (!date || date < f.from)) return false;
  if (f.to && (!date || date > f.to)) return false;
  return eventMatchesSearch(e, f.q);
}

type SearchIds = { clientIds: string[]; venueIds: string[] };

async function resolveSearchIds(supabase: Sb, q: string): Promise<SearchIds> {
  const [clients, venues] = await Promise.all([
    supabase.from("clients").select("id, first_name, last_name, email").or(clientCandidateOrFilter(q)).limit(1000),
    supabase.from("venues").select("id").ilike("name", `%${q}%`).limit(SEARCH_VENUE_ID_CAP),
  ]);
  const clientIds = ((clients.data ?? []) as Array<{ id: string; first_name: string | null; last_name: string | null; email: string | null }>)
    .filter((c) => clientMatchesSearch(c, q))
    .slice(0, SEARCH_CLIENT_ID_CAP)
    .map((c) => c.id);
  return { clientIds, venueIds: ((venues.data ?? []) as Array<{ id: string }>).map((v) => v.id) };
}

type SqlView = Extract<BuiltinViewId, "past" | "leads" | "all">;

/** The slice of PostgREST's filter builder this loader uses (avoids deep generic types). */
type EventsFilterBuilder = PromiseLike<{
  data: unknown[] | null;
  error: { message: string } | null;
  count: number | null;
}> & {
  is(col: string, v: null): EventsFilterBuilder;
  not(col: string, op: string, v: null): EventsFilterBuilder;
  eq(col: string, v: string): EventsFilterBuilder;
  gte(col: string, v: string): EventsFilterBuilder;
  lte(col: string, v: string): EventsFilterBuilder;
  lt(col: string, v: string): EventsFilterBuilder;
  in(col: string, v: string[]): EventsFilterBuilder;
  or(filter: string): EventsFilterBuilder;
  order(col: string, opts?: { ascending?: boolean }): EventsFilterBuilder;
  range(from: number, to: number): EventsFilterBuilder;
};

function eventsBuilder(supabase: Sb, select: string, head = false): EventsFilterBuilder {
  return supabase
    .from("events")
    .select(select, head ? { count: "exact", head: true } : undefined) as unknown as EventsFilterBuilder;
}

/** Filters, archived toggle, and the view's own predicate, applied to a PostgREST builder. */
function applySqlFilters(
  b: EventsFilterBuilder,
  view: SqlView,
  f: ListFilters,
  ctx: { todayYmd: string; leadStatusIds: string[]; searchIds: SearchIds | null },
): EventsFilterBuilder {
  let q = f.showArchived ? b.not("archived_at", "is", null) : b.is("archived_at", null);
  if (view === "past") q = q.lt("event_date", ctx.todayYmd);
  if (view === "leads") q = q.in("status_id", ctx.leadStatusIds.length ? ctx.leadStatusIds : ["00000000-0000-0000-0000-000000000000"]);
  if (f.statusId) q = q.eq("status_id", f.statusId);
  if (f.venueId) q = q.eq("venue_id", f.venueId);
  if (f.typeId) q = q.eq("event_type_id", f.typeId);
  if (f.crewId) q = q.eq("event_staff.employee_id", f.crewId);
  if (f.from) q = q.gte("event_date", f.from);
  if (f.to) q = q.lte("event_date", f.to);
  if (f.q && ctx.searchIds) q = q.or(eventSearchOrFilter(f.q, ctx.searchIds));
  return q;
}

/** Crew filter needs an inner embed so PostgREST can filter parents by it. */
function selectWithCrew(base: string, f: ListFilters): string {
  return f.crewId ? `${base}, event_staff!inner(employee_id)` : base;
}

/** Past browses newest first unless the user picks another order. */
function effectiveSort(view: BuiltinViewId, sort: EventListQuery["sort"]): EventListQuery["sort"] {
  return view === "past" && sort === "date" ? "date_desc" : sort;
}

function sortEvents(events: LightEvent[], sort: EventListQuery["sort"]): LightEvent[] {
  return [...events].sort((a, b) => {
    if (sort === "name") {
      const c = (a.name ?? "").localeCompare(b.name ?? "", undefined, { sensitivity: "base" });
      if (c) return c;
    } else {
      const c = (a.event_date ?? "").localeCompare(b.event_date ?? "");
      if (c) return sort === "date_desc" ? -c : c;
    }
    return a.id.localeCompare(b.id);
  });
}

function clampPage(page: number, pageSize: number, total: number): number {
  const last = Math.max(1, Math.ceil(total / pageSize));
  return Math.min(Math.max(1, page), last);
}

function toListRow(event: LightEvent, related: RelatedBundles, chips: AttentionChip[], todayYmd: string): EventListRow {
  const client = event.client;
  return {
    id: event.id,
    eventNumber: event.event_number,
    name: event.name?.trim() || "(unnamed)",
    eventDate: event.event_date,
    dateLabel: formatEventDateLabel(event.event_date),
    relativeLabel: formatRelativeEventDate(event.event_date, todayYmd),
    eventType: event.event_type?.name ?? null,
    clientName: client ? `${client.first_name ?? ""} ${client.last_name ?? ""}`.trim() || null : null,
    clientPhone: displayPhone(client?.cell_phone) || null,
    venueName: event.venue?.name ?? null,
    statusName: event.status?.name ?? null,
    statusColor: event.status?.color ?? null,
    statusFg: event.status?.text_color ?? null,
    statusIsLeads: !!event.status?.is_leads_group,
    money: listMoneyColumn(moneyInputFor(event, related)),
    crew: related.staffByEvent.get(event.id) ?? [],
    attentionChips: chips,
    needsAttention: eventNeedsAttention(chips),
  };
}

export async function loadEventListV2(args: {
  supabase: Sb;
  canShareViews: boolean;
  userId: string;
  searchParams: Record<string, string | string[] | undefined>;
}): Promise<EventListPageData> {
  const { supabase } = args;

  let settingsRes = await supabase
    .from("company_settings")
    .select("timezone, workflows_enabled, payer_model_enabled")
    .eq("id", true)
    .maybeSingle();
  if (settingsRes.error && /payer_model_enabled/i.test(settingsRes.error.message ?? "")) {
    settingsRes = await supabase
      .from("company_settings")
      .select("timezone, workflows_enabled")
      .eq("id", true)
      .maybeSingle();
  }
  const settings = (settingsRes.error ? null : settingsRes.data) as {
    timezone?: string | null;
    workflows_enabled?: boolean | null;
    payer_model_enabled?: boolean | null;
  } | null;
  const timeZone = settings?.timezone || DEFAULT_COMPANY_TZ;
  const todayYmd = todayYmdInTz(timeZone);
  const payerModelEnabled = readPayerModelFlag(settings, settingsRes.error);
  const eventSelect = payerModelEnabled ? EVENT_SELECT_PAYER : EVENT_SELECT;

  let query = parseEventListSearchParams(args.searchParams);

  const [savedViews, filterOptions, catalog] = await Promise.all([
    loadSavedViews(supabase),
    loadFilterOptions(supabase),
    loadWorkflowCatalog(supabase, !!settings?.workflows_enabled),
  ]);

  if (query.savedViewId) {
    const saved = savedViews.find((v) => v.id === query.savedViewId);
    query = saved
      ? {
          ...queryFromSavedFilters(saved.filters ?? {}),
          savedViewId: saved.id,
          page: query.page,
          pageSize: query.pageSize,
          showArchived: query.showArchived,
        }
      : parseEventListSearchParams({ show: query.showArchived ? "archived" : undefined });
  }
  const savedQueries = savedViews.map((v) => ({
    row: v,
    query: queryFromSavedFilters(v.filters ?? {}, { showArchived: query.showArchived }),
  }));

  // --- Upcoming set: every upcoming event, unfiltered, so all chip counts come from one load.
  const upcomingRaw = await fetchAllPages<Record<string, unknown>>(() => {
    const b = eventsBuilder(supabase, eventSelect).gte("event_date", todayYmd);
    return (query.showArchived ? b.not("archived_at", "is", null) : b.is("archived_at", null))
      .order("event_date")
      .order("id") as unknown as RangeQuery<Record<string, unknown>>;
  }, "upcoming events");
  const upcoming = upcomingRaw.map(normalizeEvent);
  const upcomingRelated = await loadRelatedBundles(
    supabase,
    upcoming.map((e) => e.id),
    !!catalog,
    payerModelEnabled,
  );
  const upcomingChips = computeAttention(upcoming, upcomingRelated, catalog, todayYmd);

  const matchInput = (e: LightEvent, related: RelatedBundles, chips: Map<string, AttentionChip[]>) => ({
    event_date: e.event_date,
    status_is_leads: !!e.status?.is_leads_group,
    status_group: statusGroupFromFlags(e.status),
    staff_count: (related.staffByEvent.get(e.id) ?? []).length,
    attentionChips: chips.get(e.id) ?? [],
    money: moneyInputFor(e, related),
    todayYmd,
  });
  const upcomingMatches = (view: BuiltinViewId, f: ListFilters) =>
    upcoming.filter(
      (e) =>
        matchesFilters(e, f, upcomingRelated) &&
        matchesBuiltinView(view, matchInput(e, upcomingRelated, upcomingChips)),
    );

  // --- SQL counts for past / leads / all (current filters) and for SQL-backed saved views.
  const searchIdCache = new Map<string, Promise<SearchIds>>();
  const searchIdsFor = (q: string): Promise<SearchIds | null> => {
    if (!q) return Promise.resolve(null);
    if (!searchIdCache.has(q)) searchIdCache.set(q, resolveSearchIds(supabase, q));
    return searchIdCache.get(q)!;
  };
  const sqlCount = async (view: SqlView, f: ListFilters): Promise<number> => {
    const searchIds = await searchIdsFor(f.q);
    const b = eventsBuilder(supabase, selectWithCrew("id", f), true);
    const { count, error } = await applySqlFilters(b, view, f, {
      todayYmd,
      leadStatusIds: filterOptions.leadStatusIds,
      searchIds,
    });
    if (error) throw new Error(`Events list: count ${view}: ${error.message}`);
    return count ?? 0;
  };

  const SQL_VIEWS: SqlView[] = ["past", "leads", "all"];
  const [sqlCounts, savedSqlCounts] = await Promise.all([
    Promise.all(SQL_VIEWS.map((v) => sqlCount(v, query))),
    Promise.all(
      savedQueries.map((s) => (isUpcomingView(s.query.view) ? Promise.resolve(null) : sqlCount(s.query.view as SqlView, s.query))),
    ),
  ]);
  const sqlCountByView = new Map(SQL_VIEWS.map((v, i) => [v, sqlCounts[i]]));

  const viewCounts: EventListPageData["viewCounts"] = BUILTIN_VIEWS.map((v) => ({
    id: v.id,
    label: v.label,
    count: isUpcomingView(v.id) ? upcomingMatches(v.id, query).length : sqlCountByView.get(v.id as SqlView) ?? 0,
    href: `/events${eventListQueryString({ ...query, view: v.id, savedViewId: null, page: 1 })}`,
    active: !query.savedViewId && query.view === v.id,
  }));
  savedQueries.forEach((s, i) => {
    viewCounts.push({
      id: `saved:${s.row.id}`,
      label: s.row.name,
      count: isUpcomingView(s.query.view) ? upcomingMatches(s.query.view, s.query).length : savedSqlCounts[i],
      href: `/events${eventListQueryString({ savedViewId: s.row.id, showArchived: query.showArchived })}`,
      active: query.savedViewId === s.row.id,
      isSaved: true,
      isShared: s.row.is_shared,
      isOwn: s.row.user_id === args.userId,
    });
  });

  // --- Active page.
  let rows: EventListRow[];
  let totalMatched: number;
  const sort = effectiveSort(query.view, query.sort);

  if (isUpcomingView(query.view)) {
    const matched = sortEvents(upcomingMatches(query.view, query), sort);
    totalMatched = matched.length;
    query = { ...query, page: clampPage(query.page, query.pageSize, totalMatched) };
    const start = (query.page - 1) * query.pageSize;
    rows = matched
      .slice(start, start + query.pageSize)
      .map((e) => toListRow(e, upcomingRelated, upcomingChips.get(e.id) ?? [], todayYmd));
  } else {
    const view = query.view as SqlView;
    totalMatched = sqlCountByView.get(view) ?? 0;
    query = { ...query, page: clampPage(query.page, query.pageSize, totalMatched) };
    const start = (query.page - 1) * query.pageSize;
    const searchIds = await searchIdsFor(query.q);
    let b = applySqlFilters(
      eventsBuilder(supabase, selectWithCrew(eventSelect, query)),
      view,
      query,
      { todayYmd, leadStatusIds: filterOptions.leadStatusIds, searchIds },
    );
    b = sort === "name" ? b.order("name") : b.order("event_date", { ascending: sort !== "date_desc" });
    const { data, error } = totalMatched
      ? await b.order("id").range(start, start + query.pageSize - 1)
      : { data: [], error: null };
    if (error) throw new Error(`Events list: ${view}: ${error.message}`);
    const pageEvents = ((data ?? []) as unknown as Record<string, unknown>[]).map(normalizeEvent);
    const related = await loadRelatedBundles(
      supabase,
      pageEvents.map((e) => e.id),
      !!catalog,
      payerModelEnabled,
    );
    const chips = computeAttention(pageEvents, related, catalog, todayYmd);
    rows = pageEvents.map((e) => toListRow(e, related, chips.get(e.id) ?? [], todayYmd));
  }

  const todayLabel = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone,
  }).format(new Date());

  return {
    query,
    todayYmd,
    todayLabel,
    rows,
    totalMatched,
    viewCounts,
    statusOptions: filterOptions.statusOptions,
    venueOptions: filterOptions.venueOptions,
    crewOptions: filterOptions.crewOptions,
    typeOptions: filterOptions.typeOptions,
    moneyFree: false,
    workflowsEnabled: !!catalog,
    canShareViews: args.canShareViews,
    savedViews: savedViews.map((v) => ({
      id: v.id,
      name: v.name,
      isShared: v.is_shared,
      isOwn: v.user_id === args.userId,
      filters: (v.filters ?? {}) as Record<string, unknown>,
    })),
  };
}

export { filtersFromQuery };
