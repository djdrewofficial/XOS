/**
 * Built-in Events list views (chips) and predicates.
 * Saved custom views store an arbitrary filter combo; builtins are named keys.
 */
import { daysUntilEvent, parseYmd, ymdFromDate } from "@/lib/workflows/dates";
import type { StatusGroup } from "@/lib/workflows/types";
import { hasClientBalanceDue, type ListMoneyInput } from "./money";
import type { AttentionChip } from "./attention";

export type BuiltinViewId =
  | "needs_attention"
  | "today_week"
  | "upcoming"
  | "unstaffed"
  | "balance_due"
  | "leads"
  | "past"
  | "all";

export type BuiltinViewDef = {
  id: BuiltinViewId;
  label: string;
  /** Default landing chip. */
  isDefault?: boolean;
};

export const BUILTIN_VIEWS: BuiltinViewDef[] = [
  { id: "needs_attention", label: "Needs attention", isDefault: true },
  { id: "today_week", label: "Today & this week" },
  { id: "upcoming", label: "Upcoming" },
  { id: "unstaffed", label: "Unstaffed" },
  { id: "balance_due", label: "Balance due" },
  { id: "leads", label: "Leads" },
  { id: "past", label: "Past" },
  { id: "all", label: "All" },
];

export const DEFAULT_VIEW: BuiltinViewId = "needs_attention";

export function isBuiltinViewId(value: string | null | undefined): value is BuiltinViewId {
  return BUILTIN_VIEWS.some((v) => v.id === value);
}

/**
 * Views evaluated in memory over every upcoming event (they need attention,
 * crew, or money facts). The rest (past, leads, all) page in SQL.
 */
export const UPCOMING_VIEWS: ReadonlySet<BuiltinViewId> = new Set([
  "needs_attention",
  "today_week",
  "upcoming",
  "unstaffed",
  "balance_due",
]);

export function isUpcomingView(view: BuiltinViewId): boolean {
  return UPCOMING_VIEWS.has(view);
}

/** Sunday-ending week containing `todayYmd` (company-local calendar). */
export function endOfWeekYmd(todayYmd: string): string {
  const d = parseYmd(todayYmd);
  if (!d) return todayYmd;
  const day = d.getUTCDay(); // 0 = Sun
  const add = day === 0 ? 0 : 7 - day;
  d.setUTCDate(d.getUTCDate() + add);
  return ymdFromDate(d);
}

export function addDaysYmd(ymd: string, days: number): string {
  const d = parseYmd(ymd);
  if (!d) return ymd;
  d.setUTCDate(d.getUTCDate() + days);
  return ymdFromDate(d);
}

export type ViewMatchInput = {
  event_date: string | null;
  status_is_leads: boolean;
  /** Defaults to "booked" when omitted. */
  status_group?: StatusGroup | null;
  staff_count: number;
  attentionChips: AttentionChip[];
  money: ListMoneyInput;
  todayYmd: string;
};

/** Whether an event belongs in a built-in view. Pure — no I/O. */
export function matchesBuiltinView(view: BuiltinViewId, input: ViewMatchInput): boolean {
  const until = daysUntilEvent(input.event_date, input.todayYmd);
  const weekEnd = endOfWeekYmd(input.todayYmd);
  const booked = (input.status_group === undefined ? "booked" : input.status_group) === "booked";

  switch (view) {
    case "all":
      return true;
    case "past":
      return until != null && until < 0;
    case "upcoming":
      return until != null && until >= 0;
    case "today_week": {
      if (until == null || until < 0) return false;
      const date = input.event_date!.slice(0, 10);
      return date <= weekEnd;
    }
    case "leads":
      return input.status_is_leads;
    case "unstaffed":
      // Booked upcoming events with no crew (leads and lost sales are not crewed).
      return booked && input.staff_count === 0 && until != null && until >= 0;
    case "balance_due":
      // Booked upcoming events where the client owes; quotes and lost sales never "owe".
      return booked && until != null && until >= 0 && hasClientBalanceDue(input.money);
    case "needs_attention":
      return until != null && until >= 0 && input.attentionChips.length > 0;
    default:
      return true;
  }
}

/** Coarse SQL date bounds for a view (null = no bound). Narrows the candidate set before in-memory filters. */
export function sqlDateBoundsForView(
  view: BuiltinViewId,
  todayYmd: string,
): { from: string | null; to: string | null } {
  const weekEnd = endOfWeekYmd(todayYmd);
  switch (view) {
    case "past":
      return { from: null, to: addDaysYmd(todayYmd, -1) };
    case "upcoming":
    case "unstaffed":
    case "needs_attention":
    case "balance_due":
      return { from: todayYmd, to: null };
    case "today_week":
      return { from: todayYmd, to: weekEnd };
    case "leads":
    case "all":
    default:
      return { from: null, to: null };
  }
}
