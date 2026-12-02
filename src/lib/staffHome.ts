/* Field-staff home + one-shift clock helpers.
   Pure functions so tests never touch Supabase or GPS.
   "Today" is always America/New_York (see nyToday). */

import { bcp47, STAFF_TZ, type AppLocale } from "@/lib/locale";
import { nyToday } from "@/lib/staffTz";

/** @deprecated Prefer STAFF_TZ from locale — kept for existing imports. */
export const STAFF_SCHEDULE_TZ = STAFF_TZ;
export { nyToday };

export type StaffHomeAssignment = {
  eventStaffId: string;
  eventId: string;
  eventDate: string;
  role: string | null;
  /** Assignment start (HH:MM[:SS]), else null → fall back to event start. */
  assignStart: string | null;
  assignEnd: string | null;
  eventSetup: string | null;
  eventStart: string | null;
  eventEnd: string | null;
  eventName: string | null;
  timesheetStatus?: string | null;
};

export type PunchRowLite = {
  event_staff_id: string | null;
  staff_shift_id?: string | null;
  punch_type: string;
  punched_at: string;
  deleted_at?: string | null;
};

/** Open Clock in is either an event assignment or a general staff shift. */
export type OpenPunchRef =
  | { kind: "event"; eventStaffId: string }
  | { kind: "shift"; staffShiftId: string };

/** Strip catalog HTML to plain text (same idea as the field-staff event page). */
export function plainText(html: string | null | undefined): string {
  return (html ?? "")
    .replace(/<br\s*\/?>|<\/p>|<\/li>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .trim();
}

export function formatNyDateLong(
  isoDate: string,
  locale: AppLocale | string = "en",
): string {
  return new Date(`${isoDate}T12:00:00Z`).toLocaleDateString(bcp47(locale), {
    timeZone: "UTC",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

export function formatClockTime(
  iso: string | null | undefined,
  locale: AppLocale | string = "en",
): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString(bcp47(locale), {
    timeZone: STAFF_TZ,
    hour: "numeric",
    minute: "2-digit",
  });
}

export function formatDurationHoursMinutes(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 60_000));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h <= 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

export function formatHm(
  t: string | null | undefined,
  locale: AppLocale | string = "en",
): string {
  if (!t) return "";
  const [hRaw, mRaw] = t.split(":");
  const h = Number(hRaw);
  const m = Number(mRaw) || 0;
  if (!Number.isFinite(h)) return t.slice(0, 5);
  const d = new Date(Date.UTC(1970, 0, 1, h, m, 0));
  return d.toLocaleTimeString(bcp47(locale), {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
}

/** Google Maps search link for a venue address (link only, no embed). */
export function mapsSearchUrl(parts: {
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  name?: string | null;
}): string | null {
  const line = [parts.address, parts.city, parts.state, parts.zip].filter(Boolean).join(", ");
  const q = line || parts.name || "";
  if (!q.trim()) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
}

/** Interpret YYYY-MM-DD + HH:MM[:SS] as America/New_York wall time → UTC ISO. */
export function nyDateTimeToIso(date: string, time: string | null | undefined): string | null {
  if (!date || !time) return null;
  const t = time.length >= 8 ? time.slice(0, 8) : time.length === 5 ? `${time}:00` : time;
  if (!/^\d{2}:\d{2}:\d{2}$/.test(t)) return null;
  const asUtc = Date.parse(`${date}T${t}Z`);
  if (!Number.isFinite(asUtc)) return null;
  let guess = asUtc;
  for (let i = 0; i < 4; i++) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: STAFF_SCHEDULE_TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).formatToParts(new Date(guess));
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    const hour = get("hour") === "24" ? "00" : get("hour");
    const wall = `${get("year")}-${get("month")}-${get("day")}T${hour}:${get("minute")}:${get("second")}`;
    const wanted = `${date}T${t}`;
    const diff = Date.parse(`${wanted}Z`) - Date.parse(`${wall}Z`);
    guess += diff;
    if (diff === 0) break;
  }
  return new Date(guess).toISOString();
}

export function assignmentStartTime(a: StaffHomeAssignment): string | null {
  return a.assignStart || a.eventStart || null;
}

export function assignmentEndTime(a: StaffHomeAssignment): string | null {
  return a.assignEnd || a.eventEnd || null;
}

/** Setup for handoff boundaries: setup time, else start (assignment then event). */
export function handoffBoundaryTime(a: StaffHomeAssignment): string | null {
  return a.eventSetup || a.assignStart || a.eventStart || null;
}

export function sortAssignmentsForDay(assignments: StaffHomeAssignment[]): StaffHomeAssignment[] {
  return assignments.slice().sort((a, b) => {
    if (a.eventDate !== b.eventDate) return a.eventDate < b.eventDate ? -1 : 1;
    const ta = handoffBoundaryTime(a) || assignmentStartTime(a) || "99:99";
    const tb = handoffBoundaryTime(b) || assignmentStartTime(b) || "99:99";
    if (ta !== tb) return ta < tb ? -1 : 1;
    return a.eventStaffId.localeCompare(b.eventStaffId);
  });
}

/**
 * Clock in attaches to the first of today's assignments whose end has not
 * passed (assignment end, else event end). If all have ended, attach to the last.
 */
export function pickClockInAssignment(
  todayAssignments: StaffHomeAssignment[],
  now: Date = new Date(),
): StaffHomeAssignment | null {
  const sorted = sortAssignmentsForDay(todayAssignments);
  if (sorted.length === 0) return null;
  for (const a of sorted) {
    const endT = assignmentEndTime(a);
    if (!endT) return a;
    const endIso = nyDateTimeToIso(a.eventDate, endT);
    if (!endIso || new Date(endIso).getTime() > now.getTime()) return a;
  }
  return sorted[sorted.length - 1] ?? null;
}

/** Walk punches across events and general shifts; return the open In, if any. */
export function findOpenPunch(punches: PunchRowLite[]): OpenPunchRef | null {
  const live = punches
    .filter((p) => !p.deleted_at)
    .slice()
    .sort((a, b) => a.punched_at.localeCompare(b.punched_at));
  let open: OpenPunchRef | null = null;
  for (const p of live) {
    if (p.punch_type === "in") {
      if (p.staff_shift_id) open = { kind: "shift", staffShiftId: p.staff_shift_id };
      else if (p.event_staff_id) open = { kind: "event", eventStaffId: p.event_staff_id };
      else open = null;
    } else if (p.punch_type === "out") {
      open = null;
    }
  }
  return open;
}

/** @deprecated Prefer findOpenPunch — kept for event-only call sites. */
export function findOpenPunchEventStaffId(punches: PunchRowLite[]): string | null {
  const open = findOpenPunch(punches);
  return open?.kind === "event" ? open.eventStaffId : null;
}

export function openPunchInAt(
  punches: PunchRowLite[],
  ref: string | OpenPunchRef,
): string | null {
  const live = punches
    .filter((p) => {
      if (p.deleted_at) return false;
      if (typeof ref === "string") return p.event_staff_id === ref;
      if (ref.kind === "event") return p.event_staff_id === ref.eventStaffId;
      return p.staff_shift_id === ref.staffShiftId;
    })
    .slice()
    .sort((a, b) => a.punched_at.localeCompare(b.punched_at));
  let open: string | null = null;
  for (const p of live) {
    if (p.punch_type === "in") open = p.punched_at;
    else if (p.punch_type === "out") open = null;
  }
  return open;
}

export type HandoffPunch = {
  eventStaffId: string;
  eventId: string;
  employeeId: string;
  punchType: "in" | "out";
  punchedAt: string;
  note: string;
};

/**
 * Multi-event handoff: always starts at the actual open assignment (any date,
 * including overnight). For each later candidate whose setup (or start if no
 * setup) falls strictly between real clock-in and real clock-out, write Out on
 * the earlier assignment and In on the next at that boundary. Clock out before
 * the next boundary leaves later events with no punches; the real Out stays on
 * the open assignment.
 *
 * Returns only the synthetic handoff punches (not the real final Out). The caller
 * writes the real Out on the last assignment in the chain (or the open one if none).
 */
export function buildDayShiftHandoffPunches(input: {
  employeeId: string;
  openAssignment: StaffHomeAssignment;
  /** Later peers (same day as open and/or today's assignments). Open may be a prior date. */
  chainCandidates: StaffHomeAssignment[];
  realInAt: string;
  realOutAt: string;
}): { handoffs: HandoffPunch[]; finalOutAssignment: StaffHomeAssignment } {
  const byId = new Map<string, StaffHomeAssignment>();
  byId.set(input.openAssignment.eventStaffId, input.openAssignment);
  for (const a of input.chainCandidates) byId.set(a.eventStaffId, a);
  const sorted = sortAssignmentsForDay([...byId.values()]);
  let openIdx = sorted.findIndex((a) => a.eventStaffId === input.openAssignment.eventStaffId);
  if (openIdx < 0) {
    // Open must anchor the chain even if it somehow was missing from the sort set.
    sorted.unshift(input.openAssignment);
    openIdx = 0;
  }
  const inMs = new Date(input.realInAt).getTime();
  const outMs = new Date(input.realOutAt).getTime();

  const handoffs: HandoffPunch[] = [];
  let current = sorted[openIdx]!;

  for (let i = openIdx + 1; i < sorted.length; i++) {
    const next = sorted[i]!;
    const boundaryT = handoffBoundaryTime(next);
    if (!boundaryT) continue;
    const boundaryIso = nyDateTimeToIso(next.eventDate, boundaryT);
    if (!boundaryIso) continue;
    const bMs = new Date(boundaryIso).getTime();
    // Strictly between real in and real out.
    if (!(bMs > inMs && bMs < outMs)) continue;

    handoffs.push({
      eventStaffId: current.eventStaffId,
      eventId: current.eventId,
      employeeId: input.employeeId,
      punchType: "out",
      punchedAt: boundaryIso,
      note: "Day shift handoff (auto)",
    });
    handoffs.push({
      eventStaffId: next.eventStaffId,
      eventId: next.eventId,
      employeeId: input.employeeId,
      punchType: "in",
      punchedAt: boundaryIso,
      note: "Day shift handoff (auto)",
    });
    current = next;
  }

  return { handoffs, finalOutAssignment: current };
}

/** Whether a second Clock in should be refused given any open unmatched punch
    (event assignment or general shift — only one open Clock in per person). */
export function refuseSecondOpenClockIn(
  punches: PunchRowLite[],
  locale: AppLocale | string = "en",
): string | null {
  const open = findOpenPunch(punches);
  if (!open) return null;
  // Keep message catalog import lazy-free for pure tests: inline both locales.
  return locale === "es"
    ? "Ya estás en turno. Marca salida primero."
    : "You're already on the clock. Clock out first.";
}
