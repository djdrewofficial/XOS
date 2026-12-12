/** Calendar-day helpers for workflow stage / step timing. All dates are YYYY-MM-DD. */

export function parseYmd(value: string | null | undefined): Date | null {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return null;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

export function ymdFromDate(d: Date): string {
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${day}`;
}

/** Whole calendar days from `from` to `to` (to - from). Positive = to is in the future. */
export function diffDays(fromYmd: string, toYmd: string): number | null {
  const a = parseYmd(fromYmd);
  const b = parseYmd(toYmd);
  if (!a || !b) return null;
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

/** Days until the event from today. Positive = upcoming, 0 = today, negative = past. */
export function daysUntilEvent(eventDate: string | null, todayYmd: string): number | null {
  if (!eventDate) return null;
  return diffDays(todayYmd, eventDate.slice(0, 10));
}

export function daysSince(anchorYmd: string | null, todayYmd: string): number | null {
  if (!anchorYmd) return null;
  return diffDays(anchorYmd.slice(0, 10), todayYmd);
}
