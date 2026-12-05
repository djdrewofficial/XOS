/* Pure helpers for the office Time Clock admin page: open-punch discovery,
   history filters, status labels, and day-shift recompute planning. */

import {
  buildDayShiftHandoffPunches,
  findOpenPunch,
  openPunchInAt,
  type HandoffPunch,
  type PunchRowLite,
  type StaffHomeAssignment,
} from "@/lib/staffHome";
import {
  effectiveHourlyRate,
  hoursFromPunches,
  hourlyAmount,
  payableHoursFromPunches,
  type PunchLite,
  type TimeClockSettingsLite,
} from "@/lib/timeClock";

export type PunchStatusFilter = "all" | "open" | "pending" | "approved" | "paid";

export type TimesheetStatus = string | null | undefined;

/** Map event_staff / staff_shifts status into the admin filter buckets. */
export function punchHistoryBucket(status: TimesheetStatus, hasOpenPunch: boolean): Exclude<PunchStatusFilter, "all"> {
  if (hasOpenPunch) return "open";
  const s = (status ?? "open").toLowerCase();
  if (s === "paid") return "paid";
  if (s === "locked" || s === "approved") return "approved";
  // open / submitted (and anything else) need approval before payroll
  return "pending";
}

export function matchesStatusFilter(
  filter: PunchStatusFilter,
  status: TimesheetStatus,
  hasOpenPunch: boolean,
): boolean {
  if (filter === "all") return true;
  return punchHistoryBucket(status, hasOpenPunch) === filter;
}

export function statusLabel(status: TimesheetStatus, hasOpenPunch: boolean): string {
  if (hasOpenPunch) return "Open punch";
  const s = (status ?? "open").toLowerCase();
  if (s === "paid") return "Paid";
  if (s === "locked" || s === "approved") return "Approved";
  if (s === "submitted") return "Pending approval";
  return "Pending approval";
}

export type ClockedInRow = {
  employeeId: string;
  name: string;
  label: string;
  since: string;
  locationMissing: boolean;
  kind: "event" | "shift";
  parentId: string;
  eventId: string | null;
};

export type PunchAdminRow = {
  id: string;
  punch_type: string;
  punched_at: string;
  lat: number | null;
  lng: number | null;
  accuracy_m: number | null;
  distance_m: number | null;
  location_missing: boolean;
  source: string;
  note: string | null;
  deleted_at: string | null;
  event_staff_id: string | null;
  staff_shift_id: string | null;
  event_id: string | null;
  employee_id: string;
  edited?: boolean;
};

export type HistoryAssignmentRow = {
  kind: "event" | "shift";
  parentId: string;
  employeeId: string;
  employeeName: string;
  label: string;
  eventId: string | null;
  eventDate: string | null;
  status: string;
  statusLabel: string;
  clockIn: string | null;
  clockOut: string | null;
  hours: number;
  rate: number;
  pay: number;
  locationMissing: boolean;
  edited: boolean;
  hasOpenPunch: boolean;
  punches: PunchAdminRow[];
};

export function empDisplayName(e: {
  first_name?: string | null;
  last_name?: string | null;
  stage_name?: string | null;
} | null | undefined): string {
  if (!e) return "Staff";
  return (e.stage_name as string | null) || `${e.first_name ?? ""} ${e.last_name ?? ""}`.trim() || "Staff";
}

/** Find open punches from a flat punch list (recent window). */
export function discoverOpenPunches(
  punches: Array<{
    employee_id: string;
    event_staff_id: string | null;
    staff_shift_id?: string | null;
    punch_type: string;
    punched_at: string;
    deleted_at?: string | null;
    location_missing?: boolean | null;
  }>,
): Array<{
  employeeId: string;
  kind: "event" | "shift";
  parentId: string;
  since: string;
  locationMissing: boolean;
}> {
  const byEmp = new Map<string, PunchRowLite[]>();
  const locByKey = new Map<string, boolean>();
  for (const p of punches) {
    if (p.deleted_at) continue;
    const list = byEmp.get(p.employee_id) ?? [];
    list.push({
      event_staff_id: p.event_staff_id,
      staff_shift_id: p.staff_shift_id ?? null,
      punch_type: p.punch_type,
      punched_at: p.punched_at,
      deleted_at: null,
    });
    byEmp.set(p.employee_id, list);
    const key = `${p.employee_id}|${p.event_staff_id ?? ""}|${p.staff_shift_id ?? ""}|${p.punched_at}|${p.punch_type}`;
    locByKey.set(key, !!p.location_missing);
  }

  const out: Array<{
    employeeId: string;
    kind: "event" | "shift";
    parentId: string;
    since: string;
    locationMissing: boolean;
  }> = [];

  for (const [employeeId, list] of byEmp) {
    const open = findOpenPunch(list);
    if (!open) continue;
    const sinceAt =
      openPunchInAt(list, open) ??
      list.map((p) => p.punched_at).sort().at(-1) ??
      new Date().toISOString();
    const inPunch = list
      .filter((p) => {
        if (open.kind === "event") return p.event_staff_id === open.eventStaffId && p.punch_type === "in";
        return p.staff_shift_id === open.staffShiftId && p.punch_type === "in";
      })
      .sort((a, b) => a.punched_at.localeCompare(b.punched_at))
      .at(-1);
    const locKey = inPunch
      ? `${employeeId}|${inPunch.event_staff_id ?? ""}|${inPunch.staff_shift_id ?? ""}|${inPunch.punched_at}|in`
      : "";
    out.push({
      employeeId,
      kind: open.kind,
      parentId: open.kind === "event" ? open.eventStaffId : open.staffShiftId,
      since: sinceAt,
      locationMissing: locKey ? !!locByKey.get(locKey) : true,
    });
  }
  return out;
}

export function runningDurationMs(sinceIso: string, nowMs = Date.now()): number {
  const t = new Date(sinceIso).getTime();
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, nowMs - t);
}

export function formatDurationHms(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  return `${m}m ${String(s).padStart(2, "0")}s`;
}

/** Plan handoff rebuild after an admin edits the day's real in/out window. */
export function planDayShiftRecompute(input: {
  employeeId: string;
  openAssignment: StaffHomeAssignment;
  chainCandidates: StaffHomeAssignment[];
  realInAt: string;
  realOutAt: string;
}): { handoffs: HandoffPunch[]; finalOutAssignment: StaffHomeAssignment } {
  return buildDayShiftHandoffPunches(input);
}

export function computeAssignmentPay(input: {
  punches: PunchLite[];
  settings: TimeClockSettingsLite | null | undefined;
  travelMinutes?: number | null;
  assignment: { hourly_rate_override?: number | null; timesheet_rate?: number | null };
  employee: { hourly_rate?: number | null } | null | undefined;
}): { hours: number; rate: number; pay: number } {
  const hours = payableHoursFromPunches(input.punches, input.settings, input.travelMinutes ?? 0);
  const rate = effectiveHourlyRate(input.assignment, input.employee ?? null);
  return { hours, rate, pay: hourlyAmount(hours, rate) };
}

export function clockBounds(punches: PunchLite[]): { clockIn: string | null; clockOut: string | null } {
  const live = punches.filter((p) => !p.deleted_at).slice().sort((a, b) => a.punched_at.localeCompare(b.punched_at));
  const firstIn = live.find((p) => p.punch_type === "in")?.punched_at ?? null;
  const lastOut = [...live].reverse().find((p) => p.punch_type === "out")?.punched_at ?? null;
  return { clockIn: firstIn, clockOut: lastOut };
}

export function rawHours(punches: PunchLite[]): number {
  return hoursFromPunches(punches);
}

/** ISO datetime-local value (America/New_York wall clock approximation via local). */
export function toDatetimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromDatetimeLocalValue(local: string): string | null {
  const s = local.trim();
  if (!s) return null;
  const d = new Date(s);
  if (!Number.isFinite(d.getTime())) return null;
  return d.toISOString();
}

export function defaultHistoryRange(todayIso = new Date().toISOString().slice(0, 10)): { from: string; to: string } {
  const to = todayIso;
  const d = new Date(`${todayIso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 13);
  const from = d.toISOString().slice(0, 10);
  return { from, to };
}

export function sumStaffTotals(rows: HistoryAssignmentRow[]): Map<string, { name: string; hours: number; pay: number; count: number }> {
  const map = new Map<string, { name: string; hours: number; pay: number; count: number }>();
  for (const r of rows) {
    const cur = map.get(r.employeeId) ?? { name: r.employeeName, hours: 0, pay: 0, count: 0 };
    cur.hours += r.hours;
    cur.pay += r.pay;
    cur.count += 1;
    map.set(r.employeeId, cur);
  }
  return map;
}
