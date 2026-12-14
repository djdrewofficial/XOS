/** Company-local calendar dates. Netlify (and most serverless) run in UTC; the
    business is America/New_York. Prefer company_settings.timezone when known. */

import type { SupabaseClient } from "@supabase/supabase-js";

export const DEFAULT_COMPANY_TZ = "America/New_York";

/** YYYY-MM-DD in `timeZone` for the given instant (default: now). */
export function companyLocalDate(timeZone: string = DEFAULT_COMPANY_TZ, at: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timeZone || DEFAULT_COMPANY_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

/** Hour 0–23 in `timeZone` for the given instant. */
export function companyLocalHour(timeZone: string = DEFAULT_COMPANY_TZ, at: Date = new Date()): number {
  const hour = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: timeZone || DEFAULT_COMPANY_TZ,
      hour: "2-digit",
      hour12: false,
    }).format(at),
  );
  return hour === 24 ? 0 : hour;
}

/** Wall-clock instant for a company-local calendar date + HH:MM (or HH:MM:SS).
    Returns null when the parts can't be parsed. */
export function companyLocalInstant(
  dateYmd: string,
  timeHm: string,
  timeZone: string = DEFAULT_COMPANY_TZ,
): Date | null {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateYmd.trim());
  const tm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(timeHm.trim());
  if (!dm || !tm) return null;
  const y = Number(dm[1]);
  const mo = Number(dm[2]);
  const d = Number(dm[3]);
  const h = Number(tm[1]);
  const mi = Number(tm[2]);
  const s = Number(tm[3] ?? "0");
  if ([y, mo, d, h, mi, s].some((n) => !Number.isFinite(n))) return null;

  // Encode the desired wall clock as a UTC timestamp, then walk the real
  // zone offset until formatting that instant in `timeZone` yields the wall.
  // Compare against the fixed target (not the moving guess) or DST loops forever.
  const target = Date.UTC(y, mo - 1, d, h, mi, s);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timeZone || DEFAULT_COMPANY_TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).formatToParts(new Date(guess));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "NaN");
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
    const diff = asUtc - target;
    if (diff === 0) break;
    guess -= diff;
  }
  return new Date(guess);
}

/** Format a Date as a short date in the company timezone (for emails). */
export function companyLocalDateLabel(
  at: Date,
  timeZone: string = DEFAULT_COMPANY_TZ,
  locale = "en-US",
): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: timeZone || DEFAULT_COMPANY_TZ,
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(at);
}

/** Today (YYYY-MM-DD) in company_settings.timezone, falling back to America/New_York. */
export async function loadCompanyTodayYmd(supabase: SupabaseClient, at: Date = new Date()): Promise<string> {
  const { data } = await supabase.from("company_settings").select("timezone").eq("id", true).maybeSingle();
  return companyLocalDate((data?.timezone as string | null) || DEFAULT_COMPANY_TZ, at);
}
