import { daysUntilEvent, parseYmd } from "@/lib/workflows/dates";

const DAY_FMT = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

/** Absolute date chip, e.g. "Sun, Dec 13". */
export function formatEventDateLabel(eventDate: string | null | undefined): string {
  if (!eventDate) return "No date";
  const d = parseYmd(eventDate.slice(0, 10));
  if (!d) return eventDate.slice(0, 10);
  return DAY_FMT.format(d);
}

/** Relative line under the date: "Today", "Tomorrow", "In 2 days", "2 days ago". */
export function formatRelativeEventDate(
  eventDate: string | null | undefined,
  todayYmd: string,
): string {
  const until = daysUntilEvent(eventDate ?? null, todayYmd);
  if (until == null) return "";
  if (until === 0) return "Today";
  if (until === 1) return "Tomorrow";
  if (until === -1) return "Yesterday";
  if (until > 1) return `In ${until} days`;
  return `${Math.abs(until)} days ago`;
}
