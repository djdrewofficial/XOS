/**
 * Activity tab filters + server-side paging for event_logs (Phase 9).
 * Newest first. Filters are applied in the loader; the UI only renders the page.
 */

export const ACTIVITY_PAGE_SIZE = 50;

export type ActivityFilter = {
  who: string;
  what: string;
  when: string; // YYYY-MM-DD or ""
  page: number; // 1-based
};

export type ActivityLogRow = {
  id: string;
  created_at: string;
  actor: string;
  action: string;
};

export function parseActivityFilter(raw: {
  who?: string | null;
  what?: string | null;
  when?: string | null;
  page?: string | null;
}): ActivityFilter {
  const who = (raw.who ?? "").trim();
  const what = (raw.what ?? "").trim();
  const whenRaw = (raw.when ?? "").trim();
  const when = /^\d{4}-\d{2}-\d{2}$/.test(whenRaw) ? whenRaw : "";
  const pageNum = Number.parseInt(String(raw.page ?? "1"), 10);
  const page = Number.isFinite(pageNum) && pageNum > 0 ? pageNum : 1;
  return { who, what, when, page };
}

/** Inclusive range for a calendar day filter (UTC date string match on created_at). */
export function activityWhenRange(when: string): { from: string; to: string } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(when)) return null;
  return { from: `${when}T00:00:00.000Z`, to: `${when}T23:59:59.999Z` };
}

export function activityRange(page: number, pageSize = ACTIVITY_PAGE_SIZE): { from: number; to: number } {
  const p = Math.max(1, page);
  const from = (p - 1) * pageSize;
  return { from, to: from + pageSize - 1 };
}

export function activityPageCount(total: number, pageSize = ACTIVITY_PAGE_SIZE): number {
  if (total <= 0) return 1;
  return Math.max(1, Math.ceil(total / pageSize));
}

/** Client-side filter used in unit tests and as a fallback when the full set is already loaded. */
export function filterActivityLogs(
  logs: ActivityLogRow[],
  filter: Pick<ActivityFilter, "who" | "what" | "when">,
): ActivityLogRow[] {
  const who = filter.who.trim();
  const what = filter.what.trim().toLowerCase();
  const when = filter.when.trim();
  return logs.filter((l) => {
    if (who && l.actor !== who) return false;
    if (what && !l.action.toLowerCase().includes(what)) return false;
    if (when && l.created_at.slice(0, 10) !== when) return false;
    return true;
  });
}

export function pageActivityLogs(
  logs: ActivityLogRow[],
  page: number,
  pageSize = ACTIVITY_PAGE_SIZE,
): ActivityLogRow[] {
  const { from, to } = activityRange(page, pageSize);
  return logs.slice(from, to + 1);
}
