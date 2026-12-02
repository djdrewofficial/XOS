/* Tiny timezone helpers shared by staff home (client-safe) and schedule sends.
   Kept free of message catalogs so client components can import nyToday. */

export const STAFF_SCHEDULE_TZ = "America/New_York";

/** Calendar "today" in America/New_York as YYYY-MM-DD. */
export function nyToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: STAFF_SCHEDULE_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}
