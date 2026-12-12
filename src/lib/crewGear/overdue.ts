/**
 * A case is overdue when it was checked out, not checked back in, and the
 * clock is past noon (company-local) the day after the event.
 *
 * Default zone matches Xpress (America/New_York). Pure helper for UI + tests;
 * SQL twin: gear_case_is_overdue() in 00264.
 */

const DEFAULT_TZ = "America/New_York";

/** YYYY-MM-DD + 1 calendar day. */
export function nextCalendarDay(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().slice(0, 10);
}

/**
 * Instant for noon on `ymd` in `timeZone` as a UTC Date.
 * Uses Intl offset so DST is handled without a date lib.
 */
export function noonInZone(ymd: string, timeZone: string = DEFAULT_TZ): Date {
  const probe = new Date(`${ymd}T17:00:00.000Z`);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    timeZoneName: "shortOffset",
    hour: "numeric",
  }).formatToParts(probe);
  const tzName = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT-5";
  const match = tzName.match(/GMT([+-])(\d{1,2})(?::?(\d{2}))?/i);
  let offsetMin = -5 * 60;
  if (match) {
    const sign = match[1] === "-" ? -1 : 1;
    const hours = Number(match[2] ?? 0);
    const mins = Number(match[3] ?? 0);
    offsetMin = sign * (hours * 60 + mins);
  }
  // Local noon = UTC noon - offset
  const utcMs = Date.parse(`${ymd}T12:00:00.000Z`) - offsetMin * 60_000;
  return new Date(utcMs);
}

export function isGearCaseOverdue(args: {
  eventDate: string | null | undefined;
  checkedOutAt: string | null | undefined;
  checkedInAt: string | null | undefined;
  now?: Date | string;
  timeZone?: string;
}): boolean {
  const { eventDate, checkedOutAt, checkedInAt } = args;
  if (!eventDate || !checkedOutAt || checkedInAt) return false;
  const now = args.now instanceof Date ? args.now : new Date(args.now ?? Date.now());
  const deadline = noonInZone(nextCalendarDay(eventDate), args.timeZone ?? DEFAULT_TZ);
  return now.getTime() >= deadline.getTime();
}
