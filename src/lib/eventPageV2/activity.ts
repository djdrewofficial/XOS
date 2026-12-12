/**
 * Activity tab filters + server-side paging for event_logs (Phase 9).
 * Newest first. Filters are applied in the loader; the UI only renders the page.
 */

export const ACTIVITY_PAGE_SIZE = 50;
const MAX_FILTER_LEN = 200;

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
  const who = (raw.who ?? "").trim().slice(0, MAX_FILTER_LEN);
  const what = (raw.what ?? "").trim().slice(0, MAX_FILTER_LEN);
  const whenRaw = (raw.when ?? "").trim();
  const when = /^\d{4}-\d{2}-\d{2}$/.test(whenRaw) && !Number.isNaN(Date.parse(`${whenRaw}T00:00:00Z`)) ? whenRaw : "";
  const pageNum = Number.parseInt(String(raw.page ?? "1"), 10);
  const page = Number.isFinite(pageNum) && pageNum > 0 ? Math.min(pageNum, 100_000) : 1;
  return { who, what, when, page };
}

/**
 * `ilike` pattern that matches `what` literally. Postgres treats % and _ as
 * wildcards (escape char \), and PostgREST turns * into %, so those are
 * escaped / dropped rather than passed through.
 */
export function activityIlikePattern(what: string): string {
  const literal = what.replace(/\*/g, " ").replace(/[\\%_]/g, (c) => `\\${c}`);
  return `%${literal}%`;
}

function tzOffsetMs(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** UTC instant of local midnight for a YYYY-MM-DD day in `timeZone`. */
function zonedMidnightUtc(day: string, timeZone: string): number {
  const [y, m, d] = day.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d);
  const first = guess - tzOffsetMs(guess, timeZone);
  return guess - tzOffsetMs(first, timeZone);
}

/**
 * Half-open range [from, to) covering one calendar day in the company timezone
 * (the office reads log times in local time, not UTC).
 */
export function activityWhenRange(
  when: string,
  timeZone = "America/New_York",
): { from: string; to: string } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(when)) return null;
  let tz = timeZone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    tz = "America/New_York";
  }
  const start = zonedMidnightUtc(when, tz);
  const [y, m, d] = when.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  const end = zonedMidnightUtc(next, tz);
  return { from: new Date(start).toISOString(), to: new Date(end).toISOString() };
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

/** Page to actually fetch once the filtered total is known (a stale ?page= past the end shows the last page). */
export function clampActivityPage(page: number, total: number, pageSize = ACTIVITY_PAGE_SIZE): number {
  return Math.min(Math.max(1, page), activityPageCount(total, pageSize));
}
