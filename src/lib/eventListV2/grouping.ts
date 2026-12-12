/**
 * Row grouping for the Events list: Needs attention, Today, Tomorrow,
 * This week, Later — or by month for past-heavy views.
 */
import { daysUntilEvent, parseYmd } from "@/lib/workflows/dates";
import { endOfWeekYmd, type BuiltinViewId } from "./views";

export type GroupId =
  | "needs_attention"
  | "today"
  | "tomorrow"
  | "this_week"
  | "later"
  | "earlier"
  | "no_date"
  | `month:${string}`;

export type ListGroup<T> = {
  id: GroupId;
  label: string;
  rows: T[];
};

export type GroupableRow = {
  id: string;
  event_date: string | null;
  attentionChips: { key: string; label: string }[];
};

const MONTH_FMT = new Intl.DateTimeFormat("en-US", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

function monthKey(ymd: string): { id: GroupId; label: string } {
  const d = parseYmd(ymd);
  if (!d) return { id: "no_date", label: "No date" };
  const label = MONTH_FMT.format(d);
  return { id: `month:${ymd.slice(0, 7)}`, label };
}

function dateBucket(
  eventDate: string | null,
  todayYmd: string,
): Exclude<GroupId, "needs_attention" | `month:${string}`> {
  const until = daysUntilEvent(eventDate, todayYmd);
  if (until == null) return "no_date";
  if (until === 0) return "today";
  if (until === 1) return "tomorrow";
  if (until > 1) {
    const weekEnd = endOfWeekYmd(todayYmd);
    if (eventDate!.slice(0, 10) <= weekEnd) return "this_week";
    return "later";
  }
  // Past dates (All / Leads views); the Past view itself groups by month.
  return "earlier";
}

const DATE_LABELS: Record<string, string> = {
  needs_attention: "Needs attention",
  today: "Today",
  tomorrow: "Tomorrow",
  this_week: "This week",
  later: "Later",
  earlier: "Earlier",
  no_date: "No date",
};

/**
 * Group rows for display.
 * - Past view (or past-only sets): by calendar month, newest first.
 * - Needs attention view: every row is an attention row, so group by date only.
 * - Otherwise: Needs attention first (amber rows), then Today → Tomorrow → This week → Later.
 *   Attention rows are not repeated in date buckets.
 */
export function groupEventRows<T extends GroupableRow>(
  rows: T[],
  args: { todayYmd: string; view: BuiltinViewId | string },
): ListGroup<T>[] {
  const useMonths = args.view === "past";
  const attentionFirst = args.view !== "needs_attention";

  if (useMonths) {
    const map = new Map<string, ListGroup<T>>();
    const order: string[] = [];
    for (const row of rows) {
      const key = row.event_date ? monthKey(row.event_date.slice(0, 10)) : { id: "no_date" as GroupId, label: "No date" };
      const id = key.id;
      if (!map.has(id)) {
        map.set(id, { id, label: key.label, rows: [] });
        order.push(id);
      }
      map.get(id)!.rows.push(row);
    }
    // Newest month first for past browsing.
    order.sort((a, b) => b.localeCompare(a));
    return order.map((id) => map.get(id)!);
  }

  const attention: T[] = [];
  const rest: T[] = [];
  for (const row of rows) {
    if (attentionFirst && row.attentionChips.length > 0) attention.push(row);
    else rest.push(row);
  }

  const buckets: GroupId[] = ["earlier", "today", "tomorrow", "this_week", "later", "no_date"];
  const byBucket = new Map<GroupId, T[]>(buckets.map((b) => [b, []]));
  for (const row of rest) {
    const b = dateBucket(row.event_date, args.todayYmd);
    byBucket.get(b)!.push(row);
  }

  const groups: ListGroup<T>[] = [];
  if (attention.length) {
    groups.push({
      id: "needs_attention",
      label: `${DATE_LABELS.needs_attention} (${attention.length} event${attention.length === 1 ? "" : "s"})`,
      rows: attention,
    });
  }
  for (const b of buckets) {
    const list = byBucket.get(b)!;
    if (!list.length) continue;
    groups.push({
      id: b,
      label: `${DATE_LABELS[b]} (${list.length} event${list.length === 1 ? "" : "s"})`,
      rows: list,
    });
  }
  return groups;
}
