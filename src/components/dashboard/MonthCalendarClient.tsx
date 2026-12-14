"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import DayEventCards from "@/components/dashboard/DayEventCards";
import {
  eventTitle,
  formatDayHeading,
  selectionAfterDayClick,
  selectionAfterEventClick,
  type CalendarSelection,
} from "@/lib/dayEvents";
import type { MonthCalendarPayload } from "@/lib/dashboardCalendar";

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function hrefForMonth(m: string) {
  return `/?m=${m}`;
}

function syncMonthUrl(m: string) {
  // Update the address bar without a full App Router navigation / RSC reload.
  if (typeof window === "undefined") return;
  const next = hrefForMonth(m);
  if (window.location.pathname + window.location.search !== next) {
    window.history.replaceState(window.history.state, "", next);
  }
}

async function fetchMonth(m: string): Promise<MonthCalendarPayload> {
  const res = await fetch(`/api/dashboard/calendar?m=${encodeURIComponent(m)}`, {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`calendar ${res.status}`);
  return (await res.json()) as MonthCalendarPayload;
}

export default function MonthCalendarClient({ initial }: { initial: MonthCalendarPayload }) {
  const router = useRouter();
  const [data, setData] = useState(initial);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const [selection, setSelection] = useState<CalendarSelection>({ date: null, eventId: null });
  // Updated synchronously so a fast second tap (before React re-renders) still
  // sees the event as already selected and opens it.
  const selectionRef = useRef(selection);
  const applySelection = (next: CalendarSelection) => {
    selectionRef.current = next;
    setSelection(next);
  };

  const cacheRef = useRef(new Map<string, MonthCalendarPayload>([[initial.m, initial]]));
  const inflightRef = useRef(new Map<string, Promise<MonthCalendarPayload>>());
  const activeM = useRef(initial.m);

  // If the server re-renders with a different initial month (rare full reload), sync.
  useEffect(() => {
    cacheRef.current.set(initial.m, initial);
    setData(initial);
    activeM.current = initial.m;
  }, [initial]);

  const loadMonth = useCallback(async (m: string, opts?: { navigate?: boolean }) => {
    const navigate = opts?.navigate === true;
    const cached = cacheRef.current.get(m);
    if (cached) {
      if (activeM.current === m) {
        setData(cached);
        setError(null);
        setLoading(false);
        if (navigate) syncMonthUrl(m);
      }
      return cached;
    }

    let pending = inflightRef.current.get(m);
    if (!pending) {
      pending = fetchMonth(m).finally(() => {
        inflightRef.current.delete(m);
      });
      inflightRef.current.set(m, pending);
    }

    if (navigate && activeM.current === m) {
      setLoading(true);
      setError(null);
    }
    try {
      const payload = await pending;
      cacheRef.current.set(m, payload);
      // Prefetch fills the cache only. Stale responses for a month the user
      // already left must not overwrite the visible calendar.
      if (activeM.current === m) {
        setData(payload);
        if (navigate) syncMonthUrl(m);
        setLoading(false);
      }
      return payload;
    } catch {
      if (activeM.current === m) {
        if (navigate) setError("Couldn't load that month. Try again.");
        setLoading(false);
      }
      return null;
    }
  }, []);

  // Prefetch adjacent months so ←/→ feel instant.
  useEffect(() => {
    void loadMonth(data.prevM);
    void loadMonth(data.nextM);
  }, [data.prevM, data.nextM, loadMonth]);

  const goToM = (m: string) => {
    activeM.current = m;
    applySelection({ date: null, eventId: null });
    startTransition(() => {
      void loadMonth(m, { navigate: true });
    });
  };

  const jump = (y: number, monthIndex: number) => {
    goToM(`${y}-${String(monthIndex + 1).padStart(2, "0")}`);
  };

  // guard against a missing/invalid prop so the dropdowns never render NaN
  const safeYear = Number.isFinite(data.year) ? data.year : new Date().getFullYear();
  const safeMonth = Number.isFinite(data.month) ? data.month : new Date().getMonth();

  // years run from 2022 up to a few years past whatever month is on screen
  const START_YEAR = 2022;
  const endYear = Math.max(safeYear + 5, 2030);
  const years: number[] = [];
  for (let y = START_YEAR; y <= endYear; y++) years.push(y);

  const selectedEvents = selection.date ? data.eventsByDate[selection.date] ?? [] : [];

  // A pill tap selects that event and opens its day. A second tap on the same
  // already-selected pill opens the event page. stopPropagation so the day
  // cell's click (which clears the pill selection) does not also run.
  const onEventPill = (eventId: string, date: string) => {
    const next = selectionAfterEventClick(selectionRef.current, { id: eventId, date });
    if (next.navigateTo) {
      router.push(next.navigateTo);
      return;
    }
    applySelection(next.selection);
  };

  return (
    <div className="card relative overflow-hidden">
      {loading && (
        <div
          className="absolute inset-0 z-10 flex items-start justify-center bg-white/50 pt-16 dark:bg-zinc-950/50"
          aria-live="polite"
          aria-busy="true"
        >
          <span className="rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-white shadow dark:bg-white dark:text-zinc-900">
            Loading month…
          </span>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3 dark:border-white/[0.06]">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => goToM(data.prevM)}
            className="btn-ghost px-3 py-1.5 text-xs"
            aria-label="Previous month"
          >
            ←
          </button>
          <button
            type="button"
            onClick={() => goToM(data.nextM)}
            className="btn-ghost px-3 py-1.5 text-xs"
            aria-label="Next month"
          >
            →
          </button>
          <button
            type="button"
            onClick={() => {
              const now = new Date();
              jump(now.getFullYear(), now.getMonth());
            }}
            className="btn-ghost px-3 py-1.5 text-xs"
          >
            today
          </button>
          <select
            aria-label="Jump to month"
            value={safeMonth}
            onChange={(e) => jump(safeYear, Number(e.target.value))}
            className="input px-2 py-1.5 text-xs"
          >
            {MONTH_NAMES.map((name, i) => (
              <option key={name} value={i}>{name}</option>
            ))}
          </select>
          <select
            aria-label="Jump to year"
            value={safeYear}
            onChange={(e) => jump(Number(e.target.value), safeMonth)}
            className="input px-2 py-1.5 text-xs"
          >
            {years.map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
        </div>
        <h2 className="text-lg font-bold text-zinc-900 dark:text-white">{data.monthLabel}</h2>
        <div className="text-xs text-zinc-500">{data.eventsThisMonth} events this month</div>
      </div>

      {error && (
        <div className="border-b border-red-200 bg-red-50 px-4 py-2 text-xs font-semibold text-red-700 dark:border-red-900/40 dark:bg-red-950/40 dark:text-red-300">
          {error}
        </div>
      )}

      <div className="grid grid-cols-7 border-b border-zinc-200 bg-black/[0.02] dark:border-white/[0.06] dark:bg-white/[0.03]">
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
          <div key={d} className="px-2 py-1.5 text-center text-[10px] font-bold uppercase tracking-[0.18em] text-zinc-500">
            {d}
          </div>
        ))}
      </div>

      <div className={`grid grid-cols-7 ${loading ? "opacity-60" : ""}`}>
        {data.cells.map((cell, i) => {
          const dayEvents = data.eventsByDate[cell.date] ?? [];
          const off = data.timeOffByDate[cell.date] ?? [];
          const holiday = data.holidaysByDate[cell.date];
          const isToday = cell.date === data.today;
          const isSelected = cell.date === selection.date;
          return (
            <div
              key={cell.date}
              onClick={() => applySelection(selectionAfterDayClick(cell.date))}
              className={`min-h-28 border-zinc-100 p-1 text-left align-top dark:border-white/[0.05] ${i % 7 !== 0 ? "border-l" : ""} ${
                i >= 7 ? "border-t" : ""
              } ${cell.inMonth ? "" : "bg-zinc-100/80 dark:bg-black/30"} ${
                isSelected ? "ring-2 ring-inset ring-brand" : isToday ? "bg-brand/25 ring-1 ring-inset ring-brand-light/50" : "hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
              }`}
            >
              <div className="mb-1 text-right">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    applySelection(selectionAfterDayClick(cell.date));
                  }}
                  aria-pressed={isSelected}
                  aria-label={`Show ${formatDayHeading(cell.date)}`}
                  className={`px-1 text-xs font-semibold ${
                    isToday ? "text-brand dark:text-brand-lighter" : cell.inMonth ? "text-zinc-600 dark:text-zinc-400" : "text-zinc-400 dark:text-zinc-700"
                  }`}
                >
                  {cell.dayNum}
                </button>
              </div>
              <div className="space-y-0.5">
                {holiday && (
                  <div className="truncate rounded bg-sky-700/70 px-1.5 py-0.5 text-[10px] font-semibold text-white dark:text-sky-100">{holiday}</div>
                )}
                {dayEvents.map((e) => {
                  const pillSelected = isSelected && selection.eventId === e.id;
                  const title = eventTitle(e);
                  return (
                    <button
                      key={e.id}
                      type="button"
                      aria-pressed={pillSelected}
                      aria-label={pillSelected ? `Open ${title}` : `${e.status?.name ? `${e.status.name} - ` : ""}${title}`}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        onEventPill(e.id, cell.date);
                      }}
                      className={`block w-full truncate rounded px-1.5 py-0.5 text-left text-[10px] font-semibold shadow-sm ${
                        pillSelected ? "ring-2 ring-zinc-900 ring-offset-1 ring-offset-white dark:ring-white dark:ring-offset-zinc-950" : ""
                      }`}
                      style={{ backgroundColor: e.status?.color ?? "#97CC9A", color: e.status?.text_color ?? "#000" }}
                    >
                      {e.status?.name ? `${e.status.name} - ` : ""}
                      {title}
                    </button>
                  );
                })}
                {off.map((name, j) => (
                  <div key={j} className="truncate rounded bg-zinc-300 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                    Time Off - {name}
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {selection.date && (
        <div className="border-t border-zinc-200 bg-black/[0.02] p-4 dark:border-white/[0.06] dark:bg-white/[0.03]">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="font-bold text-zinc-900 dark:text-white">{formatDayHeading(selection.date)}</h3>
            <button
              type="button"
              onClick={() => applySelection({ date: null, eventId: null })}
              aria-label="Close"
              className="rounded-lg px-2 py-1 text-zinc-400 hover:bg-black/10 hover:text-zinc-700 dark:hover:bg-white/10 dark:hover:text-zinc-200"
            >
              ✕
            </button>
          </div>
          <DayEventCards events={selectedEvents} selectedId={selection.eventId} />
        </div>
      )}
    </div>
  );
}
