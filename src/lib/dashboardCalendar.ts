/** Shared month-calendar payload for the dashboard widget and
    GET /api/dashboard/calendar — keeps month switches off a full page render. */

import type { SupabaseClient } from "@supabase/supabase-js";
import { holidaysForYear } from "@/lib/holidays";
import { loadEventsByDate } from "@/lib/calendarEvents";
import { eventSource, type EventSource } from "@/lib/eventSource";
import type { CalDetailedEvent } from "@/lib/dayEvents";

export type MonthCalendarCell = { date: string; inMonth: boolean; dayNum: number };

export type MonthCalendarPayload = {
  m: string;
  cells: MonthCalendarCell[];
  eventsByDate: Record<string, CalDetailedEvent[]>;
  holidaysByDate: Record<string, string>;
  timeOffByDate: Record<string, string[]>;
  today: string;
  monthLabel: string;
  year: number;
  /** 0-based month of the displayed calendar. */
  month: number;
  prevM: string;
  nextM: string;
  eventsThisMonth: number;
};

function pad(n: number) {
  return n.toString().padStart(2, "0");
}

function todayStr() {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Parse `YYYY-MM` or fall back to the current month. */
export function parseMonthParam(m?: string | null): { year: number; month: number; m: string } {
  const now = new Date();
  let year = now.getFullYear();
  let month = now.getMonth();
  if (m && /^\d{4}-\d{2}$/.test(m)) {
    year = parseInt(m.slice(0, 4), 10);
    month = parseInt(m.slice(5, 7), 10) - 1;
    if (!Number.isFinite(year) || month < 0 || month > 11) {
      year = now.getFullYear();
      month = now.getMonth();
    }
  }
  return { year, month, m: `${year}-${pad(month + 1)}` };
}

export function adjacentMonthKeys(year: number, month: number): { prevM: string; nextM: string } {
  const prevM = month === 0 ? `${year - 1}-12` : `${year}-${pad(month)}`;
  const nextM = month === 11 ? `${year + 1}-01` : `${year}-${pad(month + 2)}`;
  return { prevM, nextM };
}

export async function loadMonthCalendarPayload(
  supabase: SupabaseClient,
  mParam: string | null | undefined,
  src: EventSource = eventSource(false),
): Promise<MonthCalendarPayload> {
  const { year, month, m } = parseMonthParam(mParam);
  const today = todayStr();

  const monthStart = `${year}-${pad(month + 1)}-01`;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthEnd = `${year}-${pad(month + 1)}-${pad(daysInMonth)}`;

  const firstDow = new Date(year, month, 1).getDay();
  const gridStart = new Date(year, month, 1 - firstDow);
  const cells: MonthCalendarCell[] = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(gridStart);
    d.setDate(gridStart.getDate() + i);
    cells.push({
      date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
      inMonth: d.getMonth() === month,
      dayNum: d.getDate(),
    });
  }
  const gridStartStr = cells[0].date;
  const gridEndStr = cells[41].date;

  const t0 = performance.now();
  const [{ data: timeOff }, eventsByDate] = await Promise.all([
    supabase
      .from("employee_time_off")
      .select(`*, employee:${src.employees}(first_name, last_name)`)
      .eq("status", "approved")
      .lte("start_date", gridEndStr)
      .gte("end_date", gridStartStr),
    loadEventsByDate(supabase, gridStartStr, gridEndStr, src),
  ]);
  const fetchMs = performance.now() - t0;

  const holidays = new Map<string, string>([
    ...holidaysForYear(year - 1),
    ...holidaysForYear(year),
    ...holidaysForYear(year + 1),
  ]);
  const holidaysByDate: Record<string, string> = {};
  cells.forEach((c) => {
    const h = holidays.get(c.date);
    if (h) holidaysByDate[c.date] = h;
  });

  const timeOffByDate: Record<string, string[]> = {};
  cells.forEach((c) => {
    const names = (timeOff ?? [])
      .filter((t) => t.start_date <= c.date && t.end_date >= c.date)
      .map((t) => (t.employee as unknown as { first_name?: string } | null)?.first_name ?? "?");
    if (names.length) timeOffByDate[c.date] = names;
  });

  const monthLabel = new Date(year, month, 1).toLocaleString("en-US", { month: "long", year: "numeric" });
  const { prevM, nextM } = adjacentMonthKeys(year, month);
  const eventsThisMonth = Object.entries(eventsByDate)
    .filter(([date]) => date >= monthStart && date <= monthEnd)
    .reduce((n, [, evs]) => n + evs.length, 0);

  // Structured log so Netlify function time vs Supabase work is visible without
  // Server-Timing on the RSC page (App Router pages cannot set response headers).
  console.info(
    "[dashboard-calendar-timing]",
    JSON.stringify({ m, fetchMs: Math.round(fetchMs), events: eventsThisMonth }),
  );

  return {
    m,
    cells,
    eventsByDate,
    holidaysByDate,
    timeOffByDate,
    today,
    monthLabel,
    year,
    month,
    prevM,
    nextM,
    eventsThisMonth,
  };
}

/** Build Server-Timing / log marks for the calendar API. */
export function calendarTimingHeader(marks: Record<string, number>): string {
  return Object.entries(marks)
    .map(([name, ms]) => `${name};dur=${Math.max(0, ms).toFixed(1)}`)
    .join(", ");
}
