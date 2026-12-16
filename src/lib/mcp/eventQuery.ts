/**
 * Shared event search / summary helpers for MCP tools.
 * Keeps list/search/summary filters aligned and avoids N+1 row fetches.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sanitizeSearch } from "@/lib/eventListV2/params";
import {
  SEARCH_CLIENT_ID_CAP,
  SEARCH_VENUE_ID_CAP,
  clientCandidateOrFilter,
  clientMatchesSearch,
  eventSearchOrFilter,
} from "@/lib/eventListV2/search";

export const EVENT_SEARCH_MAX_LIMIT = 500;
export const EVENT_SEARCH_DEFAULT_LIMIT = 50;

export type EventArchivedMode = "exclude" | "include" | "only";
export type EventSortKey = "event_date_asc" | "event_date_desc" | "created_at_asc" | "created_at_desc";
export type EventSummaryGroup = "status" | "event_type" | "month" | "venue";

export type EventSearchFilters = {
  limit: number;
  offset: number;
  cursor: string | null;
  event_date: string | null;
  date_from: string | null;
  date_to: string | null;
  status_ids: string[];
  status_names: string[];
  client_id: string | null;
  client_name: string | null;
  venue_id: string | null;
  venue_name: string | null;
  event_type_id: string | null;
  event_type: string | null;
  archived: EventArchivedMode;
  sort: EventSortKey;
  include_balance: boolean;
  q: string | null;
};

export type EventSearchRow = {
  id: string;
  event_number: number | null;
  name: string | null;
  event_date: string | null;
  start_time: string | null;
  end_time: string | null;
  setup_time: string | null;
  event_type: string | null;
  status: string | null;
  venue: string | null;
  primary_client: string | null;
  package: string | null;
  status_id: string | null;
  client_id: string | null;
  venue_id: string | null;
  event_type_id: string | null;
  package_id: string | null;
  archived_at: string | null;
  created_at: string | null;
  balance_due?: number;
  total?: number;
  paid?: number;
};

export type EventSearchResult = {
  events: EventSearchRow[];
  limit: number;
  offset: number;
  returned: number;
  total: number;
  may_have_more: boolean;
  next_offset: number | null;
  next_cursor: string | null;
};

export type EventSummaryBucket = { key: string; label: string; count: number };
export type EventSummaryResult = {
  total: number;
  group_by: EventSummaryGroup[];
  by_status: EventSummaryBucket[];
  by_event_type: EventSummaryBucket[];
  by_month: EventSummaryBucket[];
  by_venue: EventSummaryBucket[];
};

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EVENT_SELECT = [
  "id, event_number, name, event_date, start_time, end_time, setup_time, created_at, archived_at,",
  "status_id, client_id, venue_id, event_type_id, package_id,",
  "package_price_override, package_price_locked, overtime_fee, travel_fee, discount1_amount, discount2_amount,",
  "status:event_statuses(id, name),",
  "venue:venues(id, name, setup_fee),",
  "event_type:event_types(id, name),",
  "package:packages(id, name, default_price),",
  "client:clients(id, first_name, last_name)",
].join(" ");

const SUMMARY_SELECT = [
  "id, event_date, status_id, venue_id, event_type_id, archived_at,",
  "status:event_statuses(id, name),",
  "venue:venues(id, name),",
  "event_type:event_types(id, name)",
].join(" ");

function s(args: Record<string, unknown>, key: string): string | null {
  const value = args[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function n(args: Record<string, unknown>, key: string): number | null {
  const value = args[key];
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}

function strList(args: Record<string, unknown>, key: string): string[] {
  const value = args[key];
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item).trim()).filter(Boolean);
}

function uuidList(args: Record<string, unknown>, key: string): string[] {
  return strList(args, key).filter((id) => UUID_RE.test(id));
}

function cleanYmd(value: string | null): string | null {
  if (!value || !YMD.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value ? null : value;
}

function clampLimit(raw: number | null, fallback = EVENT_SEARCH_DEFAULT_LIMIT): number {
  const n = raw == null ? fallback : Math.floor(raw);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(EVENT_SEARCH_MAX_LIMIT, n);
}

function clampOffset(raw: number | null): number {
  const n = raw == null ? 0 : Math.floor(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function parseArchivedMode(args: Record<string, unknown>): EventArchivedMode {
  const mode = s(args, "archived");
  if (mode === "include" || mode === "only" || mode === "exclude") return mode;
  if (args.archived === true) return "include";
  if (args.archived === false) return "exclude";
  return "exclude";
}

export function parseEventSort(raw: string | null): EventSortKey {
  if (raw === "event_date_asc" || raw === "created_at_asc" || raw === "created_at_desc") return raw;
  return "event_date_desc";
}

export function parseEventSearchFilters(args: Record<string, unknown>): EventSearchFilters {
  const statusIds = [
    ...uuidList(args, "status_ids"),
    ...(s(args, "status_id") && UUID_RE.test(s(args, "status_id")!) ? [s(args, "status_id")!] : []),
  ];
  return {
    limit: clampLimit(n(args, "limit")),
    offset: clampOffset(n(args, "offset")),
    cursor: s(args, "cursor"),
    event_date: cleanYmd(s(args, "event_date")),
    date_from: cleanYmd(s(args, "date_from") ?? s(args, "event_date_from")),
    date_to: cleanYmd(s(args, "date_to") ?? s(args, "event_date_to")),
    status_ids: [...new Set(statusIds)],
    status_names: strList(args, "status_names").map((name) => name.toLowerCase()),
    client_id: s(args, "client_id") && UUID_RE.test(s(args, "client_id")!) ? s(args, "client_id") : null,
    client_name: sanitizeSearch(s(args, "client_name")),
    venue_id: s(args, "venue_id") && UUID_RE.test(s(args, "venue_id")!) ? s(args, "venue_id") : null,
    venue_name: sanitizeSearch(s(args, "venue_name")),
    event_type_id: s(args, "event_type_id") && UUID_RE.test(s(args, "event_type_id")!) ? s(args, "event_type_id") : null,
    event_type: sanitizeSearch(s(args, "event_type") ?? s(args, "event_type_name")),
    archived: parseArchivedMode(args),
    sort: parseEventSort(s(args, "sort")),
    include_balance: args.include_balance === true,
    q: sanitizeSearch(s(args, "q")) || null,
  };
}

/** Opaque page token. Prefers offset (`o`) so the same filters stay stable. */
export function encodeEventCursor(offset: number): string {
  const safe = Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : 0;
  return Buffer.from(JSON.stringify({ o: safe }), "utf8").toString("base64url");
}

export function decodeEventCursor(cursor: string | null): { offset: number } | null {
  if (!cursor) return null;
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    const parsed = JSON.parse(raw) as { o?: unknown };
    const offset = typeof parsed.o === "number" && Number.isFinite(parsed.o) ? Math.floor(parsed.o) : NaN;
    if (!Number.isFinite(offset) || offset < 0) return null;
    return { offset };
  } catch {
    return null;
  }
}

function personName(row: { first_name?: string | null; last_name?: string | null } | null | undefined): string | null {
  if (!row) return null;
  const name = `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim();
  return name || null;
}

function unwrapEmbed<T>(raw: unknown): T | null {
  if (raw == null) return null;
  if (Array.isArray(raw)) return (raw[0] as T) ?? null;
  return raw as T;
}

function sortColumn(sort: EventSortKey): "event_date" | "created_at" {
  return sort.startsWith("created_at") ? "created_at" : "event_date";
}

function sortAscending(sort: EventSortKey): boolean {
  return sort.endsWith("_asc");
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function computeEventBalance(input: {
  package_price_override?: number | null;
  package_price_locked?: number | null;
  package_default_price?: number | null;
  overtime_fee?: number | null;
  travel_fee?: number | null;
  discount1_amount?: number | null;
  discount2_amount?: number | null;
  venue_setup_fee?: number | null;
  addon_total?: number;
  paid?: number;
}): { total: number; paid: number; balance_due: number } {
  const pkg = Number(
    input.package_price_override ?? input.package_price_locked ?? input.package_default_price ?? 0,
  );
  const total = round2(
    pkg +
      Number(input.addon_total ?? 0) +
      Number(input.overtime_fee ?? 0) +
      Number(input.travel_fee ?? 0) +
      Number(input.venue_setup_fee ?? 0) -
      Number(input.discount1_amount ?? 0) -
      Number(input.discount2_amount ?? 0),
  );
  const paid = round2(Number(input.paid ?? 0));
  return { total, paid, balance_due: round2(total - paid) };
}

export function mapEventSearchRow(raw: Record<string, unknown>): EventSearchRow {
  const status = unwrapEmbed<{ id?: string; name?: string }>(raw.status);
  const venue = unwrapEmbed<{ id?: string; name?: string; setup_fee?: number | null }>(raw.venue);
  const eventType = unwrapEmbed<{ id?: string; name?: string }>(raw.event_type);
  const pkg = unwrapEmbed<{ id?: string; name?: string; default_price?: number | null }>(raw.package);
  const client = unwrapEmbed<{ id?: string; first_name?: string; last_name?: string }>(raw.client);
  return {
    id: String(raw.id),
    event_number: (raw.event_number as number | null | undefined) ?? null,
    name: (raw.name as string | null | undefined) ?? null,
    event_date: (raw.event_date as string | null | undefined) ?? null,
    start_time: (raw.start_time as string | null | undefined) ?? null,
    end_time: (raw.end_time as string | null | undefined) ?? null,
    setup_time: (raw.setup_time as string | null | undefined) ?? null,
    event_type: eventType?.name ?? null,
    status: status?.name ?? null,
    venue: venue?.name ?? null,
    primary_client: personName(client),
    package: pkg?.name ?? null,
    status_id: (raw.status_id as string | null | undefined) ?? status?.id ?? null,
    client_id: (raw.client_id as string | null | undefined) ?? client?.id ?? null,
    venue_id: (raw.venue_id as string | null | undefined) ?? venue?.id ?? null,
    event_type_id: (raw.event_type_id as string | null | undefined) ?? eventType?.id ?? null,
    package_id: (raw.package_id as string | null | undefined) ?? pkg?.id ?? null,
    archived_at: (raw.archived_at as string | null | undefined) ?? null,
    created_at: (raw.created_at as string | null | undefined) ?? null,
  };
}

export function aggregateEventSummary(
  rows: Array<{
    event_date: string | null;
    status_id: string | null;
    status_name: string | null;
    event_type_id: string | null;
    event_type_name: string | null;
    venue_id: string | null;
    venue_name: string | null;
  }>,
  groupBy: EventSummaryGroup[],
): EventSummaryResult {
  const want = new Set(groupBy.length ? groupBy : (["status", "event_type", "month", "venue"] as EventSummaryGroup[]));
  const byStatus = new Map<string, EventSummaryBucket>();
  const byType = new Map<string, EventSummaryBucket>();
  const byMonth = new Map<string, EventSummaryBucket>();
  const byVenue = new Map<string, EventSummaryBucket>();

  for (const row of rows) {
    if (want.has("status")) {
      const key = row.status_id ?? "none";
      const label = row.status_name ?? "(no status)";
      const cur = byStatus.get(key) ?? { key, label, count: 0 };
      cur.count += 1;
      byStatus.set(key, cur);
    }
    if (want.has("event_type")) {
      const key = row.event_type_id ?? "none";
      const label = row.event_type_name ?? "(no type)";
      const cur = byType.get(key) ?? { key, label, count: 0 };
      cur.count += 1;
      byType.set(key, cur);
    }
    if (want.has("month")) {
      const key = row.event_date && YMD.test(row.event_date) ? row.event_date.slice(0, 7) : "unknown";
      const cur = byMonth.get(key) ?? { key, label: key, count: 0 };
      cur.count += 1;
      byMonth.set(key, cur);
    }
    if (want.has("venue")) {
      const key = row.venue_id ?? "none";
      const label = row.venue_name ?? "(no venue)";
      const cur = byVenue.get(key) ?? { key, label, count: 0 };
      cur.count += 1;
      byVenue.set(key, cur);
    }
  }

  const sortBuckets = (items: EventSummaryBucket[]) =>
    items.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  return {
    total: rows.length,
    group_by: [...want],
    by_status: want.has("status") ? sortBuckets([...byStatus.values()]) : [],
    by_event_type: want.has("event_type") ? sortBuckets([...byType.values()]) : [],
    by_month: want.has("month") ? sortBuckets([...byMonth.values()]).sort((a, b) => a.key.localeCompare(b.key)) : [],
    by_venue: want.has("venue") ? sortBuckets([...byVenue.values()]) : [],
  };
}

type FilterBuild = {
  statusIds: string[];
  venueIds: string[] | null;
  eventTypeIds: string[] | null;
  clientIds: string[] | null;
  searchOr: string | null;
};

async function resolveNameIds(
  admin: SupabaseClient,
  table: "event_statuses" | "event_types" | "venues",
  column: "name" | "company_name",
  names: string[],
): Promise<string[]> {
  if (!names.length) return [];
  const ids: string[] = [];
  for (const name of names) {
    const { data, error } = await admin.from(table).select("id, name").ilike(column === "company_name" ? "company_name" : "name", name).limit(25);
    if (error) throw new Error(error.message);
    for (const row of data ?? []) {
      const label = String((row as { name?: string }).name ?? "").toLowerCase();
      if (label === name.toLowerCase() || label.includes(name.toLowerCase())) {
        ids.push(String((row as { id: string }).id));
      }
    }
  }
  return [...new Set(ids)];
}

async function buildFilterIds(admin: SupabaseClient, filters: EventSearchFilters): Promise<FilterBuild> {
  const statusFromNames = filters.status_names.length
    ? await resolveNameIds(admin, "event_statuses", "name", filters.status_names)
    : [];
  const statusIds = [...new Set([...filters.status_ids, ...statusFromNames])];
  if (filters.status_names.length && !statusIds.length) {
    return { statusIds: ["00000000-0000-4000-8000-000000000000"], venueIds: null, eventTypeIds: null, clientIds: null, searchOr: null };
  }

  let eventTypeIds: string[] | null = null;
  if (filters.event_type_id) eventTypeIds = [filters.event_type_id];
  if (filters.event_type) {
    const resolved = await resolveNameIds(admin, "event_types", "name", [filters.event_type]);
    eventTypeIds = eventTypeIds ? eventTypeIds.filter((id) => resolved.includes(id)) : resolved;
    if (!eventTypeIds.length) {
      return { statusIds, venueIds: [], eventTypeIds: [], clientIds: null, searchOr: null };
    }
  }

  let venueIds: string[] | null = filters.venue_id ? [filters.venue_id] : null;
  if (filters.venue_name) {
    const { data, error } = await admin
      .from("venues")
      .select("id, name")
      .ilike("name", `%${filters.venue_name}%`)
      .limit(SEARCH_VENUE_ID_CAP);
    if (error) throw new Error(error.message);
    const matched = (data ?? []).map((row) => String(row.id));
    venueIds = venueIds ? venueIds.filter((id) => matched.includes(id)) : matched;
    if (!venueIds.length) {
      return { statusIds, venueIds: [], eventTypeIds, clientIds: null, searchOr: null };
    }
  }

  let clientIds: string[] | null = filters.client_id ? [filters.client_id] : null;
  if (filters.client_name) {
    const { data, error } = await admin
      .from("clients")
      .select("id, first_name, last_name, email")
      .or(clientCandidateOrFilter(filters.client_name))
      .limit(SEARCH_CLIENT_ID_CAP);
    if (error) throw new Error(error.message);
    const matched = (data ?? [])
      .filter((row) =>
        clientMatchesSearch(
          {
            first_name: row.first_name as string | null,
            last_name: row.last_name as string | null,
            email: row.email as string | null,
          },
          filters.client_name!,
        ),
      )
      .map((row) => String(row.id));
    clientIds = clientIds ? clientIds.filter((id) => matched.includes(id)) : matched;
    if (!clientIds.length) {
      return { statusIds, venueIds, eventTypeIds, clientIds: [], searchOr: null };
    }
  }

  let searchOr: string | null = null;
  if (filters.q) {
    const q = filters.q;
    const [{ data: clients }, { data: venues }] = await Promise.all([
      admin.from("clients").select("id, first_name, last_name, email").or(clientCandidateOrFilter(q)).limit(SEARCH_CLIENT_ID_CAP),
      admin.from("venues").select("id, name").ilike("name", `%${q}%`).limit(SEARCH_VENUE_ID_CAP),
    ]);
    const clientMatch = (clients ?? [])
      .filter((row) =>
        clientMatchesSearch(
          {
            first_name: row.first_name as string | null,
            last_name: row.last_name as string | null,
            email: row.email as string | null,
          },
          q,
        ),
      )
      .map((row) => String(row.id));
    const venueMatch = (venues ?? []).map((row) => String(row.id));
    searchOr = eventSearchOrFilter(q, { clientIds: clientMatch, venueIds: venueMatch });
  }

  return { statusIds, venueIds, eventTypeIds, clientIds, searchOr };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyQuery = any;

function applyCommonFilters(query: AnyQuery, filters: EventSearchFilters, built: FilterBuild): AnyQuery {
  let q = query;
  if (filters.archived === "exclude") q = q.is("archived_at", null);
  else if (filters.archived === "only") q = q.not("archived_at", "is", null);

  if (filters.event_date) q = q.eq("event_date", filters.event_date);
  if (filters.date_from) q = q.gte("event_date", filters.date_from);
  if (filters.date_to) q = q.lte("event_date", filters.date_to);

  if (built.statusIds.length === 1) q = q.eq("status_id", built.statusIds[0]);
  else if (built.statusIds.length > 1) q = q.in("status_id", built.statusIds);

  if (built.eventTypeIds) {
    if (built.eventTypeIds.length === 0) q = q.eq("event_type_id", "00000000-0000-4000-8000-000000000000");
    else if (built.eventTypeIds.length === 1) q = q.eq("event_type_id", built.eventTypeIds[0]);
    else q = q.in("event_type_id", built.eventTypeIds);
  }

  if (built.venueIds) {
    if (built.venueIds.length === 0) q = q.eq("venue_id", "00000000-0000-4000-8000-000000000000");
    else if (built.venueIds.length === 1) q = q.eq("venue_id", built.venueIds[0]);
    else q = q.in("venue_id", built.venueIds);
  }

  if (built.clientIds) {
    if (built.clientIds.length === 0) q = q.eq("client_id", "00000000-0000-4000-8000-000000000000");
    else if (built.clientIds.length === 1) q = q.eq("client_id", built.clientIds[0]);
    else q = q.in("client_id", built.clientIds);
  }

  if (built.searchOr) q = q.or(built.searchOr);
  return q;
}

async function attachBalances(
  admin: SupabaseClient,
  rows: EventSearchRow[],
  rawById: Map<string, Record<string, unknown>>,
): Promise<void> {
  if (!rows.length) return;
  const ids = rows.map((row) => row.id);
  const [{ data: addons, error: addonError }, { data: payments, error: payError }] = await Promise.all([
    admin
      .from("event_addons")
      .select("event_id, quantity, price_override, price_locked, addon:addons(default_price)")
      .in("event_id", ids),
    admin.from("payments").select("event_id, amount, status").in("event_id", ids).is("deleted_at", null),
  ]);
  if (addonError) throw new Error(addonError.message);
  if (payError) throw new Error(payError.message);

  const addonTotal = new Map<string, number>();
  for (const row of addons ?? []) {
    const eventId = String(row.event_id);
    const addon = unwrapEmbed<{ default_price?: number | null }>(row.addon);
    const unit = Number(row.price_override ?? row.price_locked ?? addon?.default_price ?? 0);
    const qty = Number(row.quantity ?? 1) || 1;
    addonTotal.set(eventId, (addonTotal.get(eventId) ?? 0) + unit * qty);
  }

  const paidByEvent = new Map<string, number>();
  for (const row of payments ?? []) {
    if (String(row.status) !== "approved") continue;
    const eventId = String(row.event_id);
    paidByEvent.set(eventId, (paidByEvent.get(eventId) ?? 0) + Number(row.amount ?? 0));
  }

  for (const row of rows) {
    const raw = rawById.get(row.id) ?? {};
    const venue = unwrapEmbed<{ setup_fee?: number | null }>(raw.venue);
    const pkg = unwrapEmbed<{ default_price?: number | null }>(raw.package);
    const money = computeEventBalance({
      package_price_override: raw.package_price_override as number | null | undefined,
      package_price_locked: raw.package_price_locked as number | null | undefined,
      package_default_price: pkg?.default_price,
      overtime_fee: raw.overtime_fee as number | null | undefined,
      travel_fee: raw.travel_fee as number | null | undefined,
      discount1_amount: raw.discount1_amount as number | null | undefined,
      discount2_amount: raw.discount2_amount as number | null | undefined,
      venue_setup_fee: venue?.setup_fee,
      addon_total: addonTotal.get(row.id) ?? 0,
      paid: paidByEvent.get(row.id) ?? 0,
    });
    row.total = money.total;
    row.paid = money.paid;
    row.balance_due = money.balance_due;
  }
}

export async function searchEvents(
  admin: SupabaseClient,
  args: Record<string, unknown>,
  opts: { includeBalance: boolean },
): Promise<EventSearchResult> {
  const filters = parseEventSearchFilters(args);
  const built = await buildFilterIds(admin, filters);

  // Impossible filter → empty page without hitting the DB with a bogus UUID if we already short-circuited.
  if (
    (built.venueIds && built.venueIds.length === 0) ||
    (built.eventTypeIds && built.eventTypeIds.length === 0) ||
    (built.clientIds && built.clientIds.length === 0)
  ) {
    return {
      events: [],
      limit: filters.limit,
      offset: filters.offset,
      returned: 0,
      total: 0,
      may_have_more: false,
      next_offset: null,
      next_cursor: null,
    };
  }

  const col = sortColumn(filters.sort);
  const asc = sortAscending(filters.sort);
  const cursorOffset = decodeEventCursor(filters.cursor)?.offset;
  const offset = cursorOffset != null ? cursorOffset : filters.offset;

  let countQuery = applyCommonFilters(admin.from("events").select("id", { count: "exact", head: true }), filters, built);
  const { count, error: countError } = await countQuery;
  if (countError) throw new Error(countError.message);
  const total = count ?? 0;

  let dataQuery = applyCommonFilters(admin.from("events").select(EVENT_SELECT), filters, built);
  dataQuery = dataQuery
    .order(col, { ascending: asc, nullsFirst: false })
    .order("id", { ascending: asc })
    .range(offset, offset + filters.limit - 1);

  const { data, error } = await dataQuery;
  if (error) throw new Error(error.message);

  const rawRows = (data ?? []) as Record<string, unknown>[];
  const events = rawRows.map(mapEventSearchRow);
  const rawById = new Map(rawRows.map((row) => [String(row.id), row]));

  if (opts.includeBalance && filters.include_balance) {
    await attachBalances(admin, events, rawById);
  }

  const returned = events.length;
  const nextOffset = offset + returned < total ? offset + returned : null;

  return {
    events,
    limit: filters.limit,
    offset,
    returned,
    total,
    may_have_more: nextOffset != null,
    next_offset: nextOffset,
    next_cursor: nextOffset != null ? encodeEventCursor(nextOffset) : null,
  };
}

const SUMMARY_PAGE = 1000;

export async function summarizeEvents(
  admin: SupabaseClient,
  args: Record<string, unknown>,
): Promise<EventSummaryResult> {
  const filters = parseEventSearchFilters(args);
  const groupRaw = args.group_by;
  const groupBy = (Array.isArray(groupRaw) ? groupRaw.map(String) : typeof groupRaw === "string" ? [groupRaw] : [])
    .map((item) => item.trim())
    .filter((item): item is EventSummaryGroup => item === "status" || item === "event_type" || item === "month" || item === "venue");

  const built = await buildFilterIds(admin, filters);
  if (
    (built.venueIds && built.venueIds.length === 0) ||
    (built.eventTypeIds && built.eventTypeIds.length === 0) ||
    (built.clientIds && built.clientIds.length === 0)
  ) {
    return aggregateEventSummary([], groupBy);
  }

  const light: Array<{
    event_date: string | null;
    status_id: string | null;
    status_name: string | null;
    event_type_id: string | null;
    event_type_name: string | null;
    venue_id: string | null;
    venue_name: string | null;
  }> = [];

  for (let from = 0; ; from += SUMMARY_PAGE) {
    let q = applyCommonFilters(admin.from("events").select(SUMMARY_SELECT), filters, built);
    q = q.order("event_date", { ascending: true }).order("id", { ascending: true }).range(from, from + SUMMARY_PAGE - 1);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    const page = (data ?? []) as Record<string, unknown>[];
    for (const raw of page) {
      const status = unwrapEmbed<{ id?: string; name?: string }>(raw.status);
      const venue = unwrapEmbed<{ id?: string; name?: string }>(raw.venue);
      const eventType = unwrapEmbed<{ id?: string; name?: string }>(raw.event_type);
      light.push({
        event_date: (raw.event_date as string | null | undefined) ?? null,
        status_id: (raw.status_id as string | null | undefined) ?? status?.id ?? null,
        status_name: status?.name ?? null,
        event_type_id: (raw.event_type_id as string | null | undefined) ?? eventType?.id ?? null,
        event_type_name: eventType?.name ?? null,
        venue_id: (raw.venue_id as string | null | undefined) ?? venue?.id ?? null,
        venue_name: venue?.name ?? null,
      });
    }
    if (page.length < SUMMARY_PAGE) break;
  }

  return aggregateEventSummary(light, groupBy);
}

/** JSON schema fragment shared by events_list / events_search / events_summary. */
export function eventFilterSchemaProperties(opts: {
  includePaging: boolean;
  includeBalance: boolean;
  includeSort: boolean;
}): Record<string, import("./validate").JsonSchema> {
  const props: Record<string, import("./validate").JsonSchema> = {
    event_date: { type: "string", description: "Exact event date YYYY-MM-DD (legacy)." },
    date_from: { type: "string", description: "Inclusive start date YYYY-MM-DD." },
    date_to: { type: "string", description: "Inclusive end date YYYY-MM-DD." },
    event_date_from: { type: "string", description: "Alias of date_from." },
    event_date_to: { type: "string", description: "Alias of date_to." },
    status_id: { type: "string", format: "uuid" },
    status_ids: { type: "array", items: { type: "string", format: "uuid" }, description: "Match any of these status ids." },
    status_names: { type: "array", items: { type: "string" }, description: "Match status by name (case-insensitive)." },
    client_id: { type: "string", format: "uuid" },
    client_name: { type: "string", description: "Primary client name / email search." },
    venue_id: { type: "string", format: "uuid" },
    venue_name: { type: "string" },
    event_type_id: { type: "string", format: "uuid" },
    event_type: { type: "string", description: "Event type name (e.g. Wedding)." },
    archived: {
      description: "exclude (default), include, or only. Boolean true means include (legacy).",
      oneOf: [{ type: "boolean" }, { type: "string", enum: ["exclude", "include", "only"] }],
    },
    q: { type: "string", description: "Search event name, number, client, or venue." },
  };
  if (opts.includePaging) {
    props.limit = { type: "integer", minimum: 1, maximum: EVENT_SEARCH_MAX_LIMIT };
    props.offset = { type: "integer", minimum: 0 };
    props.cursor = { type: "string", description: "Opaque cursor from a previous next_cursor." };
  }
  if (opts.includeSort) {
    props.sort = {
      type: "string",
      enum: ["event_date_asc", "event_date_desc", "created_at_asc", "created_at_desc"],
      description: "Default event_date_desc.",
    };
  }
  if (opts.includeBalance) {
    props.include_balance = {
      type: "boolean",
      description: "Include total/paid/balance_due when the token has the money scope. Never includes profit.",
    };
  }
  return props;
}
