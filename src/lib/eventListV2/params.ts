import { DEFAULT_VIEW, isBuiltinViewId, type BuiltinViewId } from "./views";

export type EventListSort = "date" | "date_desc" | "name";

export type EventListQuery = {
  view: BuiltinViewId;
  /** Saved view id when using a custom chip. */
  savedViewId: string | null;
  q: string;
  statusId: string | null;
  venueId: string | null;
  crewId: string | null;
  typeId: string | null;
  from: string | null;
  to: string | null;
  page: number;
  pageSize: number;
  sort: EventListSort;
  showArchived: boolean;
};

export const DEFAULT_PAGE_SIZE = 50;

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanId(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.trim();
  return UUID.test(v) ? v : null;
}

function cleanYmd(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.trim();
  if (!YMD.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? null : v;
}

/**
 * Search text as typed, minus characters that carry meaning inside a PostgREST
 * `or=(...)` filter or an ILIKE pattern (`, ( ) * % \ "`), so the term can be
 * interpolated into filters without changing their structure.
 */
export function sanitizeSearch(value: string | null | undefined): string {
  return (value ?? "")
    .replace(/[,()*%\\"]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

export function parseEventListSearchParams(
  raw: Record<string, string | string[] | undefined> | URLSearchParams,
): EventListQuery {
  const get = (key: string): string | null => {
    if (raw instanceof URLSearchParams) {
      const v = raw.get(key);
      return v && v.length ? v : null;
    }
    const v = raw[key];
    if (Array.isArray(v)) return v[0] ?? null;
    return v && String(v).length ? String(v) : null;
  };

  const viewRaw = get("view");
  const savedViewId = cleanId(get("saved"));
  const view = isBuiltinViewId(viewRaw) ? viewRaw : savedViewId ? "all" : DEFAULT_VIEW;

  const sortRaw = get("sort");
  const sort: EventListSort =
    sortRaw === "date_desc" || sortRaw === "name" ? sortRaw : "date";

  const pageRaw = Number(get("page") ?? "1");
  const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1;

  const sizeRaw = Number(get("pageSize") ?? String(DEFAULT_PAGE_SIZE));
  const pageSize =
    Number.isFinite(sizeRaw) && sizeRaw >= 10 && sizeRaw <= 100 ? Math.floor(sizeRaw) : DEFAULT_PAGE_SIZE;

  return {
    view,
    savedViewId,
    q: sanitizeSearch(get("q")),
    statusId: cleanId(get("status")),
    venueId: cleanId(get("venue")),
    crewId: cleanId(get("crew")),
    typeId: cleanId(get("type")),
    from: cleanYmd(get("from")),
    to: cleanYmd(get("to")),
    page,
    pageSize,
    sort,
    showArchived: get("show") === "archived",
  };
}

/**
 * Build a shareable query string from list state (omits defaults).
 * A saved view is just `?saved=<id>`: its filters live in the saved row, so
 * any other filter in the URL would be ignored anyway.
 */
export function eventListQueryString(query: Partial<EventListQuery> & { view?: string }): string {
  const params = new URLSearchParams();
  const view = query.view ?? DEFAULT_VIEW;
  if (query.savedViewId) {
    params.set("saved", query.savedViewId);
    if (query.page && query.page > 1) params.set("page", String(query.page));
    if (query.pageSize && query.pageSize !== DEFAULT_PAGE_SIZE) params.set("pageSize", String(query.pageSize));
    if (query.showArchived) params.set("show", "archived");
    return `?${params.toString()}`;
  }
  if (view !== DEFAULT_VIEW) params.set("view", view);

  if (query.q) params.set("q", query.q);
  if (query.statusId) params.set("status", query.statusId);
  if (query.venueId) params.set("venue", query.venueId);
  if (query.crewId) params.set("crew", query.crewId);
  if (query.typeId) params.set("type", query.typeId);
  if (query.from) params.set("from", query.from);
  if (query.to) params.set("to", query.to);
  if (query.sort && query.sort !== "date") params.set("sort", query.sort);
  if (query.page && query.page > 1) params.set("page", String(query.page));
  if (query.pageSize && query.pageSize !== DEFAULT_PAGE_SIZE) params.set("pageSize", String(query.pageSize));
  if (query.showArchived) params.set("show", "archived");
  const s = params.toString();
  return s ? `?${s}` : "";
}

/** Filters blob stored on event_list_saved_views.filters. */
export type SavedViewFilters = {
  view?: BuiltinViewId;
  q?: string;
  statusId?: string | null;
  venueId?: string | null;
  crewId?: string | null;
  typeId?: string | null;
  from?: string | null;
  to?: string | null;
  sort?: EventListSort;
};

export function queryFromSavedFilters(
  filters: SavedViewFilters,
  base?: Partial<EventListQuery>,
): EventListQuery {
  return parseEventListSearchParams({
    view: filters.view ?? base?.view ?? DEFAULT_VIEW,
    q: filters.q ?? "",
    status: filters.statusId ?? undefined,
    venue: filters.venueId ?? undefined,
    crew: filters.crewId ?? undefined,
    type: filters.typeId ?? undefined,
    from: filters.from ?? undefined,
    to: filters.to ?? undefined,
    sort: filters.sort ?? "date",
    page: String(base?.page ?? 1),
    show: base?.showArchived ? "archived" : undefined,
  });
}

export function filtersFromQuery(query: EventListQuery): SavedViewFilters {
  return {
    view: query.view,
    q: query.q || undefined,
    statusId: query.statusId,
    venueId: query.venueId,
    crewId: query.crewId,
    typeId: query.typeId,
    from: query.from,
    to: query.to,
    sort: query.sort,
  };
}
