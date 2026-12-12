/**
 * Server-side Events list v2 loader.
 * Batches related data (staff, payments, add-ons, ROS, workflow steps) — no per-row queries.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { displayPhone } from "@/lib/phone";
import { eventSource } from "@/lib/eventSource";
import { DEFAULT_COMPANY_TZ } from "@/lib/companyTimezone";
import {
  resolveWorkflowIdForEvent,
  statusGroupFromFlags,
  todayYmdInTz,
  type EventStepStatusRow,
  type WorkflowRuleRow,
  type WorkflowStepRow,
  type WorkflowRow,
} from "@/lib/workflows";
import { attentionChipsForEvents, eventNeedsAttention, type ListAttentionFacts } from "./attention";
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
import { BUILTIN_VIEWS, matchesBuiltinView, sqlDateBoundsForView } from "./views";
import type { EventListCrewMember, EventListPageData, EventListRow } from "./types";

type Sb = SupabaseClient;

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

function eventTotal(args: {
  packagePrice: number;
  addonTotal: number;
  overtime: number;
  travel: number;
  setupFee: number;
  discount1: number;
  discount2: number;
}): number {
  return (
    args.packagePrice +
    args.addonTotal +
    args.overtime +
    args.travel +
    args.setupFee -
    args.discount1 -
    args.discount2
  );
}

type LightEvent = {
  id: string;
  event_number: number | null;
  name: string | null;
  event_date: string | null;
  booked_date: string | null;
  status_id: string | null;
  venue_id: string | null;
  event_type_id: string | null;
  package_id: string | null;
  inquiry_source_id: string | null;
  journey_type_id: string | null;
  workflow_id: string | null;
  workflow_override: boolean | null;
  hide_financials: boolean | null;
  package_price_override: number | null;
  package_price_locked: number | null;
  overtime_fee: number | null;
  travel_fee: number | null;
  discount1_amount: number | null;
  discount2_amount: number | null;
  deposit_value: number | null;
  client_id: string | null;
  client: {
    first_name: string;
    last_name: string;
    cell_phone: string | null;
  } | null;
  status: {
    name: string;
    color: string | null;
    text_color: string | null;
    is_leads_group: boolean | null;
    is_pending_group: boolean | null;
    is_booked_group: boolean | null;
    is_lost_sale_group: boolean | null;
    hide_financials: boolean | null;
  } | null;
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

async function loadSavedViews(supabase: Sb, userId: string) {
  const { data } = await supabase
    .from("event_list_saved_views")
    .select("id, name, filters, is_shared, user_id, sort_order")
    .or(`user_id.eq.${userId},is_shared.eq.true`)
    .order("sort_order")
    .order("created_at");
  return (data ?? []) as Array<{
    id: string;
    name: string;
    filters: SavedViewFilters;
    is_shared: boolean;
    user_id: string;
    sort_order: number;
  }>;
}

async function loadFilterOptions(supabase: Sb, src: ReturnType<typeof eventSource>) {
  const [statuses, venues, employees, types] = await Promise.all([
    supabase
      .from("event_statuses")
      .select("id, name")
      .eq("is_active", true)
      .order("sort_order"),
    supabase.from(src.venues).select("id, name").order("name").limit(500),
    supabase
      .from(src.employees)
      .select("id, first_name, last_name")
      .eq("is_active", true)
      .order("first_name")
      .limit(500),
    supabase.from("event_types").select("id, name").eq("is_active", true).order("name"),
  ]);
  return {
    statusOptions: (statuses.data ?? []).map((s) => ({ id: s.id as string, label: s.name as string })),
    venueOptions: (venues.data ?? []).map((v) => ({ id: v.id as string, label: v.name as string })),
    crewOptions: (employees.data ?? []).map((e) => ({
      id: e.id as string,
      label: `${e.first_name ?? ""} ${e.last_name ?? ""}`.trim(),
    })),
    typeOptions: (types.data ?? []).map((t) => ({ id: t.id as string, label: t.name as string })),
  };
}

function listSelect(fieldStaff: boolean): string {
  if (fieldStaff) {
    return [
      "id, event_number, name, event_date, booked_date, status_id, venue_id, event_type_id, package_id,",
      "inquiry_source_id, journey_type_id, hide_financials, client_id,",
      "client:clients(first_name, last_name, cell_phone),",
      "status:event_statuses(name, color, text_color, is_leads_group, is_pending_group, is_booked_group, is_lost_sale_group, hide_financials),",
      "package:xos_fs_packages(name),",
      "venue:xos_fs_venues(name),",
      "event_type:event_types(name, hide_financials)",
    ].join(" ");
  }
  return [
    "id, event_number, name, event_date, booked_date, status_id, venue_id, event_type_id, package_id,",
    "inquiry_source_id, journey_type_id, workflow_id, workflow_override, hide_financials, client_id,",
    "package_price_override, package_price_locked, overtime_fee, travel_fee, discount1_amount, discount2_amount, deposit_value,",
    "client:clients(first_name, last_name, cell_phone),",
    "status:event_statuses(name, color, text_color, is_leads_group, is_pending_group, is_booked_group, is_lost_sale_group, hide_financials),",
    "package:packages(name, default_price, deposit_value, category_id, hide_financials),",
    "venue:venues(name, setup_fee),",
    "event_type:event_types(name, hide_financials)",
  ].join(" ");
}

function normalizeEvent(raw: Record<string, unknown>): LightEvent {
  return {
    id: raw.id as string,
    event_number: (raw.event_number as number | null) ?? null,
    name: (raw.name as string | null) ?? null,
    event_date: (raw.event_date as string | null) ?? null,
    booked_date: (raw.booked_date as string | null) ?? null,
    status_id: (raw.status_id as string | null) ?? null,
    venue_id: (raw.venue_id as string | null) ?? null,
    event_type_id: (raw.event_type_id as string | null) ?? null,
    package_id: (raw.package_id as string | null) ?? null,
    inquiry_source_id: (raw.inquiry_source_id as string | null) ?? null,
    journey_type_id: (raw.journey_type_id as string | null) ?? null,
    workflow_id: (raw.workflow_id as string | null) ?? null,
    workflow_override: (raw.workflow_override as boolean | null) ?? null,
    hide_financials: (raw.hide_financials as boolean | null) ?? null,
    package_price_override: (raw.package_price_override as number | null) ?? null,
    package_price_locked: (raw.package_price_locked as number | null) ?? null,
    overtime_fee: (raw.overtime_fee as number | null) ?? null,
    travel_fee: (raw.travel_fee as number | null) ?? null,
    discount1_amount: (raw.discount1_amount as number | null) ?? null,
    discount2_amount: (raw.discount2_amount as number | null) ?? null,
    deposit_value: (raw.deposit_value as number | null) ?? null,
    client_id: (raw.client_id as string | null) ?? null,
    client: unwrapOne(raw.client),
    status: unwrapOne(raw.status),
    package: unwrapOne(raw.package),
    venue: unwrapOne(raw.venue),
    event_type: unwrapOne(raw.event_type),
  };
}

async function loadRelatedBundles(
  supabase: Sb,
  src: ReturnType<typeof eventSource>,
  eventIds: string[],
  moneyFree: boolean,
) {
  if (!eventIds.length) {
    return {
      staffByEvent: new Map<string, EventListCrewMember[]>(),
      paidByEvent: new Map<string, number>(),
      addonTotalByEvent: new Map<string, number>(),
      rosDone: new Set<string>(),
    };
  }

  const staffSelect = src.fieldStaff
    ? "event_id, notified_at, first_name, last_name, employee_id"
    : "event_id, notified_at, employee_id, employee:employees!event_staff_employee_id_fkey(id, first_name, last_name)";
  const staffPromise = supabase
    .from(src.eventStaff)
    .select(staffSelect as "event_id, notified_at, employee_id")
    .in("event_id", eventIds);

  const paymentsPromise = moneyFree
    ? Promise.resolve({ data: [] as { event_id: string | null; amount: number }[] })
    : supabase.from("payments").select("event_id, amount").eq("status", "approved").is("deleted_at", null).in("event_id", eventIds);

  const addonsPromise = moneyFree
    ? Promise.resolve({ data: [] as unknown[] })
    : supabase
        .from("event_addons")
        .select("event_id, quantity, price_override, price_locked, addon:addons(default_price)")
        .in("event_id", eventIds);

  const rosPromise = supabase
    .from("run_of_show_jobs")
    .select("event_id")
    .eq("status", "done")
    .in("event_id", eventIds);

  const [staffRes, payRes, addonRes, rosRes] = await Promise.all([
    staffPromise,
    paymentsPromise,
    addonsPromise,
    rosPromise,
  ]);

  const staffByEvent = new Map<string, EventListCrewMember[]>();
  for (const row of (staffRes.data ?? []) as unknown as Array<Record<string, unknown>>) {
    const eventId = row.event_id as string;
    const emp = unwrapOne<{ id?: string; first_name?: string; last_name?: string }>(row.employee);
    const first = (emp?.first_name ?? (row.first_name as string | undefined) ?? "").trim();
    const last = (emp?.last_name ?? (row.last_name as string | undefined) ?? "").trim();
    if (!first && !last) continue;
    const member: EventListCrewMember = {
      employeeId: (emp?.id as string | undefined) ?? (row.employee_id as string | null) ?? null,
      firstName: first,
      lastName: last,
      initials: initials(first, last),
      notifiedAt: (row.notified_at as string | null) ?? null,
    };
    if (!staffByEvent.has(eventId)) staffByEvent.set(eventId, []);
    staffByEvent.get(eventId)!.push(member);
  }

  const paidByEvent = new Map<string, number>();
  for (const p of payRes.data ?? []) {
    if (!p.event_id) continue;
    paidByEvent.set(p.event_id, (paidByEvent.get(p.event_id) ?? 0) + Number(p.amount));
  }

  const addonTotalByEvent = new Map<string, number>();
  for (const a of (addonRes.data ?? []) as Array<{
    event_id: string;
    quantity: number;
    price_override?: number | null;
    price_locked?: number | null;
    addon?: unknown;
  }>) {
    const ad = unwrapOne<{ default_price?: number }>(a.addon);
    const line =
      (a.quantity ?? 1) * Number(a.price_override ?? a.price_locked ?? ad?.default_price ?? 0);
    addonTotalByEvent.set(a.event_id, (addonTotalByEvent.get(a.event_id) ?? 0) + line);
  }

  const rosDone = new Set((rosRes.data ?? []).map((r) => r.event_id as string));

  return { staffByEvent, paidByEvent, addonTotalByEvent, rosDone };
}

async function loadWorkflowCatalog(supabase: Sb, enabled: boolean) {
  if (!enabled) {
    return {
      workflows: [] as WorkflowRow[],
      steps: [] as WorkflowStepRow[],
      rules: [] as WorkflowRuleRow[],
      stages: [] as { id: string; workflow_id: string }[],
    };
  }
  const [wf, stages, steps, rules] = await Promise.all([
    supabase.from("workflows").select("*").eq("is_active", true).order("sort_order"),
    supabase.from("workflow_stages").select("id, workflow_id").eq("is_active", true),
    supabase.from("workflow_steps").select("*").eq("is_active", true).order("position"),
    supabase.from("workflow_rules").select("*").eq("is_active", true).order("priority"),
  ]);
  return {
    workflows: (wf.data ?? []) as WorkflowRow[],
    stages: (stages.data ?? []) as { id: string; workflow_id: string }[],
    steps: (steps.data ?? []) as WorkflowStepRow[],
    rules: (rules.data ?? []) as WorkflowRuleRow[],
  };
}

function resolveStepsForEvent(
  event: LightEvent,
  catalog: Awaited<ReturnType<typeof loadWorkflowCatalog>>,
): WorkflowStepRow[] {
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
  if (!workflowId) return [];
  const stageIds = new Set(
    catalog.stages.filter((s) => s.workflow_id === workflowId).map((s) => s.id),
  );
  return catalog.steps.filter((s) => stageIds.has(s.stage_id));
}

function moneyInputFor(
  event: LightEvent,
  paid: number,
  addonTotal: number,
  moneyFree: boolean,
): ListMoneyInput {
  const pkgPrice = Number(
    event.package_price_override ?? event.package_price_locked ?? event.package?.default_price ?? 0,
  );
  const total = moneyFree
    ? 0
    : eventTotal({
        packagePrice: pkgPrice,
        addonTotal,
        overtime: Number(event.overtime_fee ?? 0),
        travel: Number(event.travel_fee ?? 0),
        setupFee: Number(event.venue?.setup_fee ?? 0),
        discount1: Number(event.discount1_amount ?? 0),
        discount2: Number(event.discount2_amount ?? 0),
      });
  return {
    moneyFree,
    paid: moneyFree ? 0 : paid,
    total,
    hide_financials: event.hide_financials,
    package: event.package,
    status: event.status,
    event_type: event.event_type,
  };
}

function toListRow(
  event: LightEvent,
  args: {
    todayYmd: string;
    moneyFree: boolean;
    crew: EventListCrewMember[];
    paid: number;
    addonTotal: number;
    chips: ReturnType<typeof attentionChipsForEvents> extends Map<string, infer V> ? V : never;
  },
): EventListRow {
  const client = event.client;
  const money = listMoneyColumn(moneyInputFor(event, args.paid, args.addonTotal, args.moneyFree));
  return {
    id: event.id,
    eventNumber: event.event_number,
    name: event.name?.trim() || "(unnamed)",
    eventDate: event.event_date,
    dateLabel: formatEventDateLabel(event.event_date),
    relativeLabel: formatRelativeEventDate(event.event_date, args.todayYmd),
    eventType: event.event_type?.name ?? null,
    clientName: client ? `${client.first_name} ${client.last_name}`.trim() : null,
    clientPhone: displayPhone(client?.cell_phone) || null,
    venueName: event.venue?.name ?? null,
    statusName: event.status?.name ?? null,
    statusColor: event.status?.color ?? null,
    statusFg: event.status?.text_color ?? null,
    statusIsLeads: !!event.status?.is_leads_group,
    money,
    crew: args.crew,
    attentionChips: args.chips,
    needsAttention: eventNeedsAttention(args.chips),
  };
}

function applyDropdownFilters(events: LightEvent[], query: EventListQuery, staffByEvent: Map<string, EventListCrewMember[]>): LightEvent[] {
  return events.filter((e) => {
    if (query.statusId && e.status_id !== query.statusId) return false;
    if (query.venueId && e.venue_id !== query.venueId) return false;
    if (query.typeId && e.event_type_id !== query.typeId) return false;
    if (query.crewId) {
      const crew = staffByEvent.get(e.id) ?? [];
      if (!crew.some((c) => c.employeeId === query.crewId)) return false;
    }
    if (query.from && (!e.event_date || e.event_date.slice(0, 10) < query.from)) return false;
    if (query.to && (!e.event_date || e.event_date.slice(0, 10) > query.to)) return false;
    if (query.q) {
      const needle = query.q.toLowerCase();
      const hay = [
        e.name,
        e.client ? `${e.client.first_name} ${e.client.last_name}` : "",
        e.venue?.name,
        e.event_type?.name,
        e.status?.name,
        ...(staffByEvent.get(e.id) ?? []).map((c) => `${c.firstName} ${c.lastName}`),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

function sortEvents(events: LightEvent[], sort: EventListQuery["sort"]): LightEvent[] {
  const copy = [...events];
  copy.sort((a, b) => {
    if (sort === "name") {
      return (a.name ?? "").localeCompare(b.name ?? "", undefined, { sensitivity: "base" });
    }
    const ad = a.event_date ?? "";
    const bd = b.event_date ?? "";
    const cmp = ad.localeCompare(bd);
    return sort === "date_desc" ? -cmp : cmp;
  });
  return copy;
}

export async function loadEventListV2(args: {
  supabase: Sb;
  fieldStaff: boolean;
  userId: string;
  role: string;
  searchParams: Record<string, string | string[] | undefined>;
}): Promise<EventListPageData> {
  const { supabase, fieldStaff } = args;
  const moneyFree = fieldStaff;
  const src = eventSource(fieldStaff);
  const canShareViews = args.role === "master_admin" || args.role === "admin";

  const settingsRes = await supabase
    .from("company_settings")
    .select("timezone, workflows_enabled, event_page_v2")
    .eq("id", true)
    .maybeSingle();
  const settings = settingsRes.data as {
    timezone?: string | null;
    workflows_enabled?: boolean | null;
  } | null;
  const todayYmd = todayYmdInTz(settings?.timezone || DEFAULT_COMPANY_TZ);
  const workflowsEnabled = !!settings?.workflows_enabled;

  let query = parseEventListSearchParams(args.searchParams);

  const [savedViews, filterOptions, catalog] = await Promise.all([
    loadSavedViews(supabase, args.userId).catch(() => []),
    loadFilterOptions(supabase, src),
    loadWorkflowCatalog(supabase, workflowsEnabled),
  ]);

  if (query.savedViewId) {
    const saved = savedViews.find((v) => v.id === query.savedViewId);
    if (saved) {
      query = {
        ...queryFromSavedFilters(saved.filters ?? {}, query),
        savedViewId: saved.id,
        page: query.page,
        pageSize: query.pageSize,
        showArchived: query.showArchived,
      };
    }
  }

  // Broad candidate pull with SQL date bounds for the active view (+ archived flag).
  // Cap keeps memory bounded; in-memory view filters + pagination follow.
  const bounds = sqlDateBoundsForView(query.view, todayYmd);
  const fromBound = query.from ?? bounds.from;
  const toBound = query.to ?? bounds.to;

  let eventsQuery = supabase
    .from(src.events)
    .select(listSelect(fieldStaff))
    .order("event_date", { ascending: query.sort !== "date_desc" })
    .limit(800);

  if (query.showArchived) eventsQuery = eventsQuery.not("archived_at", "is", null);
  else eventsQuery = eventsQuery.is("archived_at", null);
  if (fromBound) eventsQuery = eventsQuery.gte("event_date", fromBound);
  if (toBound) eventsQuery = eventsQuery.lte("event_date", toBound);
  if (query.statusId) eventsQuery = eventsQuery.eq("status_id", query.statusId);
  if (query.venueId) eventsQuery = eventsQuery.eq("venue_id", query.venueId);
  if (query.typeId) eventsQuery = eventsQuery.eq("event_type_id", query.typeId);

  // For leads view, prefer status group via a second path when no status filter set:
  // we filter in memory from embedded flags (avoids needing a join filter).

  // Count candidates for "All" / upcoming-ish also need a wider set for chip counts.
  // Load a parallel light set for counts without heavy embeds when possible.
  const countSelect = listSelect(fieldStaff);
  let countQuery = supabase
    .from(src.events)
    .select(countSelect)
    .order("event_date", { ascending: true })
    .limit(800);
  if (query.showArchived) countQuery = countQuery.not("archived_at", "is", null);
  else countQuery = countQuery.is("archived_at", null);

  const [{ data: eventRows }, { data: countRows }] = await Promise.all([eventsQuery, countQuery]);

  const pageEvents = ((eventRows ?? []) as unknown as Record<string, unknown>[]).map(normalizeEvent);
  const allForCounts = ((countRows ?? []) as unknown as Record<string, unknown>[]).map(normalizeEvent);

  // Merge ids so related bundles cover both page candidates and count set.
  const idSet = new Set<string>([...pageEvents, ...allForCounts].map((e) => e.id));
  // Prefer the richer pageEvents map when duplicate.
  const byId = new Map<string, LightEvent>();
  for (const e of allForCounts) byId.set(e.id, e);
  for (const e of pageEvents) byId.set(e.id, e);
  const universe = [...byId.values()];
  const eventIds = [...idSet];

  const related = await loadRelatedBundles(supabase, src, eventIds, moneyFree);

  // Workflow step statuses for the universe (one query).
  let statusesByEventId = new Map<string, EventStepStatusRow[]>();
  if (workflowsEnabled && eventIds.length) {
    const { data: stepStatuses } = await supabase
      .from("event_step_status")
      .select("event_id, step_id, done_at, done_by, source, note")
      .in("event_id", eventIds);
    statusesByEventId = new Map();
    for (const row of (stepStatuses ?? []) as EventStepStatusRow[]) {
      const list = statusesByEventId.get(row.event_id) ?? [];
      list.push(row);
      statusesByEventId.set(row.event_id, list);
    }
  }

  const stepsByEventId = new Map<string, WorkflowStepRow[]>();
  const attentionFacts: ListAttentionFacts[] = universe.map((e) => {
    const crew = related.staffByEvent.get(e.id) ?? [];
    if (workflowsEnabled) stepsByEventId.set(e.id, resolveStepsForEvent(e, catalog));
    return {
      id: e.id,
      event_date: e.event_date,
      booked_date: e.booked_date,
      status_id: e.status_id,
      status_name: e.status?.name ?? null,
      has_package: !!e.package_id,
      has_run_of_show: related.rosDone.has(e.id),
      staff: crew.map((c) => ({ notified_at: c.notifiedAt })),
      workflowFacts: {
        status_group: statusGroupFromFlags(e.status),
        venue_id: e.venue_id,
        event_type_id: e.event_type_id,
        package_id: e.package_id,
        package_category_id: e.package?.category_id ?? null,
        inquiry_source_id: e.inquiry_source_id,
        journey_type_id: e.journey_type_id,
        workflow_id: e.workflow_id,
        workflow_override: !!e.workflow_override,
        has_package: !!e.package_id,
        has_run_of_show: related.rosDone.has(e.id),
        deposit_value: Number(e.deposit_value ?? e.package?.deposit_value ?? 0),
        payments_approved_total: related.paidByEvent.get(e.id) ?? 0,
        balance_due: moneyInputFor(
          e,
          related.paidByEvent.get(e.id) ?? 0,
          related.addonTotalByEvent.get(e.id) ?? 0,
          moneyFree,
        ).total - (related.paidByEvent.get(e.id) ?? 0),
      },
    };
  });

  const chipsByEvent = attentionChipsForEvents({
    events: attentionFacts,
    todayYmd,
    workflowsEnabled,
    stepsByEventId,
    statusesByEventId,
  });

  const matchInput = (e: LightEvent) => {
    const crew = related.staffByEvent.get(e.id) ?? [];
    const money = moneyInputFor(
      e,
      related.paidByEvent.get(e.id) ?? 0,
      related.addonTotalByEvent.get(e.id) ?? 0,
      moneyFree,
    );
    return {
      event_date: e.event_date,
      status_is_leads: !!e.status?.is_leads_group,
      staff_count: crew.length,
      attentionChips: chipsByEvent.get(e.id) ?? [],
      money,
      todayYmd,
    };
  };

  // Chip counts from the wide universe (respect dropdown filters except the view itself).
  const filteredForCounts = applyDropdownFilters(universe, { ...query, view: "all" }, related.staffByEvent);
  const viewCounts: EventListPageData["viewCounts"] = BUILTIN_VIEWS.map((v) => {
    const count = filteredForCounts.filter((e) => matchesBuiltinView(v.id, matchInput(e))).length;
    return {
      id: v.id,
      label: v.label,
      count,
      href: `/events${eventListQueryString({ ...query, view: v.id, savedViewId: null, page: 1 })}`,
      active: !query.savedViewId && query.view === v.id,
    };
  });

  for (const saved of savedViews) {
    const savedQuery = queryFromSavedFilters(saved.filters ?? {}, { showArchived: query.showArchived });
    const count = filteredForCounts.filter((e) => {
      if (savedQuery.view && !matchesBuiltinView(savedQuery.view, matchInput(e))) return false;
      return applyDropdownFilters([e], savedQuery, related.staffByEvent).length > 0;
    }).length;
    viewCounts.push({
      id: `saved:${saved.id}`,
      label: saved.name,
      count,
      href: `/events${eventListQueryString({ ...query, savedViewId: saved.id, page: 1 })}`,
      active: query.savedViewId === saved.id,
      isSaved: true,
      isShared: saved.is_shared,
    });
  }

  // Active result set
  let matched = applyDropdownFilters(universe, query, related.staffByEvent).filter((e) =>
    matchesBuiltinView(query.view, matchInput(e)),
  );
  matched = sortEvents(matched, query.sort);

  const totalMatched = matched.length;
  const start = (query.page - 1) * query.pageSize;
  const pageSlice = matched.slice(start, start + query.pageSize);

  const rows: EventListRow[] = pageSlice.map((e) =>
    toListRow(e, {
      todayYmd,
      moneyFree,
      crew: related.staffByEvent.get(e.id) ?? [],
      paid: related.paidByEvent.get(e.id) ?? 0,
      addonTotal: related.addonTotalByEvent.get(e.id) ?? 0,
      chips: chipsByEvent.get(e.id) ?? [],
    }),
  );

  const todayLabel = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: settings?.timezone || DEFAULT_COMPANY_TZ,
  }).format(new Date());

  return {
    query,
    todayYmd,
    todayLabel,
    rows,
    totalMatched,
    viewCounts,
    ...filterOptions,
    moneyFree,
    workflowsEnabled,
    canShareViews,
    savedViews: savedViews.map((v) => ({
      id: v.id,
      name: v.name,
      isShared: v.is_shared,
      filters: (v.filters ?? {}) as Record<string, unknown>,
    })),
  };
}

export { filtersFromQuery };
