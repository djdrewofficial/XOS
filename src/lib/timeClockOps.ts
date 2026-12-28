/* Shared time-clock office operations used by /time-clock UI actions and MCP.
   Takes a Supabase client (user session or service role) — no "use server". */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  buildDayShiftHandoffPunches,
  findOpenPunch,
  formatDurationHoursMinutes,
  nyToday,
  openPunchInAt,
  type StaffHomeAssignment,
} from "@/lib/staffHome";
import {
  clockBounds,
  computeAssignmentPay,
  defaultHistoryRange,
  discoverOpenPunches,
  empDisplayName,
  formatDurationHms,
  matchesStatusFilter,
  runningDurationMs,
  statusLabel,
  sumStaffTotals,
  type ClockedInRow,
  type HistoryAssignmentRow,
  type PunchAdminRow,
  type PunchStatusFilter,
} from "@/lib/timeClockAdmin";
import {
  distanceMeters,
  effectiveHourlyRate,
  hourlyAmount,
  payableHoursFromPunches,
  type TimeClockSettingsLite,
} from "@/lib/timeClock";
import {
  activePayrollPaidTotal,
  cappedPayrollPaymentAmount,
  payrollRemaining,
} from "@/lib/payrollPayments";

type Admin = SupabaseClient;

const APPROVABLE_TIMESHEET = ["open", "submitted"] as const;
const APPROVABLE_SHIFT = ["open", "submitted"] as const;

/** Soft-void all active payments on a payable (keeps rows for audit). */
export async function voidActivePayrollPayments(
  admin: Admin,
  payableId: string,
  input: { reason: string; editorEmployeeId: string },
) {
  const now = new Date().toISOString();
  const { data, error } = await admin
    .from("payroll_payments")
    .update({
      voided_at: now,
      voided_by: input.editorEmployeeId,
      void_reason: input.reason,
    })
    .eq("payable_id", payableId)
    .is("voided_at", null)
    .select("id");
  if (error) throw new Error(error.message);
  return { voided: (data ?? []).length };
}

async function loadSettings(admin: Admin): Promise<TimeClockSettingsLite | null> {
  const { data } = await admin.from("time_clock_settings").select("*").eq("id", true).maybeSingle();
  return (data as TimeClockSettingsLite | null) ?? null;
}

async function venueCoords(admin: Admin, eventId: string): Promise<{ lat: number | null; lng: number | null }> {
  const { data: ev } = await admin.from("events").select("venue_id").eq("id", eventId).maybeSingle();
  if (!ev?.venue_id) return { lat: null, lng: null };
  const { data: v } = await admin.from("venues").select("lat, lng").eq("id", ev.venue_id).maybeSingle();
  return { lat: v?.lat != null ? Number(v.lat) : null, lng: v?.lng != null ? Number(v.lng) : null };
}

async function unlockEventStaff(admin: Admin, eventStaffId: string | null | undefined) {
  if (!eventStaffId) return;
  await admin
    .from("event_staff")
    .update({
      timesheet_status: "open",
      timesheet_approved_at: null,
      timesheet_approved_by: null,
      timesheet_locked_at: null,
      timesheet_amount: null,
      timesheet_hours: null,
      timesheet_rate: null,
    })
    .eq("id", eventStaffId)
    .in("timesheet_status", ["approved", "locked"]);
}

async function unlockStaffShift(admin: Admin, staffShiftId: string | null | undefined) {
  if (!staffShiftId) return;
  const now = new Date().toISOString();
  await admin
    .from("staff_shifts")
    .update({
      status: "open",
      approved_at: null,
      approved_by: null,
      locked_at: null,
      timesheet_amount: null,
      timesheet_hours: null,
      timesheet_rate: null,
      updated_at: now,
    })
    .eq("id", staffShiftId)
    .in("status", ["approved", "locked"]);
}

function auditReason(tokenName: string | null | undefined, reason: string): string {
  const r = reason.trim();
  if (!tokenName) return r;
  return `[mcp:${tokenName}] ${r}`.slice(0, 500);
}

/** Resolve the employee id that should own punch-edit audit rows for an MCP token. */
export async function resolveMcpPunchEditor(
  admin: Admin,
  tokenId: string,
  fallbackEmployeeId?: string | null,
): Promise<{ employeeId: string; tokenName: string }> {
  const { data: token } = await admin
    .from("mcp_service_tokens")
    .select("id, name, approved_by")
    .eq("id", tokenId)
    .maybeSingle();
  const tokenName = (token?.name as string | null) ?? "agent";
  const approvedBy = token?.approved_by as string | null | undefined;
  if (approvedBy) {
    const { data: emp } = await admin
      .from("employees")
      .select("id")
      .eq("auth_user_id", approvedBy)
      .maybeSingle();
    if (emp?.id) return { employeeId: emp.id as string, tokenName };
  }
  if (fallbackEmployeeId) return { employeeId: fallbackEmployeeId, tokenName };
  throw new Error(
    "Could not resolve the agent employee for the punch audit trail. Link the OAuth grant to a staff login, or pass edited_by_employee_id.",
  );
}

export async function listClockedInNow(admin: Admin, nowMs = Date.now()): Promise<ClockedInRow[]> {
  const since = new Date(nowMs);
  since.setUTCDate(since.getUTCDate() - 7);
  const { data: punches, error } = await admin
    .from("time_punches")
    .select(
      "employee_id, event_staff_id, staff_shift_id, punch_type, punched_at, deleted_at, location_missing",
    )
    .is("deleted_at", null)
    .gte("punched_at", since.toISOString())
    .order("punched_at");
  if (error) throw new Error(error.message);

  const open = discoverOpenPunches(
    (punches ?? []) as Array<{
      employee_id: string;
      event_staff_id: string | null;
      staff_shift_id?: string | null;
      punch_type: string;
      punched_at: string;
      deleted_at?: string | null;
      location_missing?: boolean | null;
    }>,
  );
  if (!open.length) return [];

  const { data: emps } = await admin
    .from("employees")
    .select("id, first_name, last_name, stage_name")
    .in(
      "id",
      open.map((o) => o.employeeId),
    );
  const nameById = new Map((emps ?? []).map((e) => [e.id as string, empDisplayName(e)]));

  const rows: ClockedInRow[] = [];
  for (const o of open) {
    let label = "On the clock";
    let eventId: string | null = null;
    if (o.kind === "event") {
      const { data: es } = await admin
        .from("event_staff")
        .select("event_id, event:events(name)")
        .eq("id", o.parentId)
        .maybeSingle();
      const ev = es?.event as { name?: string } | null;
      label = ev?.name ? `Event · ${ev.name}` : "Event";
      eventId = (es?.event_id as string | null) ?? null;
    } else {
      const { data: ss } = await admin
        .from("staff_shifts")
        .select("note, work_type:work_types(name)")
        .eq("id", o.parentId)
        .maybeSingle();
      const wt = ss?.work_type as { name?: string } | null;
      label = wt?.name ?? "General shift";
      if (ss?.note) label = `${label} · ${ss.note}`;
    }
    rows.push({
      employeeId: o.employeeId,
      name: nameById.get(o.employeeId) ?? "Staff",
      label,
      since: o.since,
      locationMissing: o.locationMissing,
      kind: o.kind,
      parentId: o.parentId,
      eventId,
    });
  }
  rows.sort((a, b) => a.name.localeCompare(b.name));
  return rows;
}

export function clockedInPayload(rows: ClockedInRow[], nowMs = Date.now()) {
  return {
    clocked_in: rows.map((r) => ({
      employee_id: r.employeeId,
      name: r.name,
      label: r.label,
      kind: r.kind,
      parent_id: r.parentId,
      event_id: r.eventId,
      clocked_in_at: r.since,
      duration_ms: runningDurationMs(r.since, nowMs),
      duration_label: formatDurationHms(runningDurationMs(r.since, nowMs)),
      duration_hm: formatDurationHoursMinutes(runningDurationMs(r.since, nowMs)),
      location_missing: r.locationMissing,
      location_flag: r.locationMissing ? "no location" : "GPS captured",
    })),
  };
}

export async function listPunchHistory(
  admin: Admin,
  filters: {
    from?: string | null;
    to?: string | null;
    employeeId?: string | null;
    eventId?: string | null;
    status?: PunchStatusFilter | string | null;
  },
): Promise<{
  rows: HistoryAssignmentRow[];
  totals: ReturnType<typeof sumStaffTotals>;
  from: string;
  to: string;
  assignmentOptions: { id: string; label: string; employeeId: string; kind: "event" | "shift" }[];
}> {
  const defaults = defaultHistoryRange();
  const from = (filters.from || defaults.from).slice(0, 10);
  const to = (filters.to || defaults.to).slice(0, 10);
  const statusFilter = ((filters.status || "all") as PunchStatusFilter);
  const { data: clockSettings } = await admin.from("time_clock_settings").select("*").eq("id", true).maybeSingle();
  const fromIso = `${from}T00:00:00.000Z`;
  const toIso = `${to}T23:59:59.999Z`;

  let eventStaffQuery = admin
    .from("event_staff")
    .select(
      `id, employee_id, event_id, pay_type, hourly_rate_override, timesheet_status, timesheet_hours, timesheet_rate, timesheet_amount,
       event:events!inner(id, name, event_date, archived_at, venue:venues(travel_minutes)),
       employee:employees!event_staff_employee_id_fkey(id, first_name, last_name, stage_name, hourly_rate)`,
    )
    .eq("pay_type", "hourly")
    .is("event.archived_at", null)
    .gte("event.event_date", from)
    .lte("event.event_date", to);
  if (filters.employeeId) eventStaffQuery = eventStaffQuery.eq("employee_id", filters.employeeId);
  if (filters.eventId) eventStaffQuery = eventStaffQuery.eq("event_id", filters.eventId);

  let shiftQuery = admin
    .from("staff_shifts")
    .select(
      `id, employee_id, status, timesheet_hours, timesheet_rate, timesheet_amount, note, checked_in_at, checked_out_at,
       work_type:work_types(name),
       employee:employees!staff_shifts_employee_id_fkey(id, first_name, last_name, stage_name, hourly_rate)`,
    )
    .gte("created_at", fromIso)
    .lte("created_at", toIso)
    .limit(500);
  if (filters.employeeId) shiftQuery = shiftQuery.eq("employee_id", filters.employeeId);

  const [{ data: eventStaffRows }, { data: shiftRows }] = await Promise.all([
    eventStaffQuery.limit(500),
    filters.eventId ? Promise.resolve({ data: [] as never[] }) : shiftQuery,
  ]);

  const esIds = (eventStaffRows ?? []).map((r) => r.id as string);
  const ssIds = (shiftRows ?? []).map((r) => r.id as string);
  const punchSelect =
    "id, employee_id, event_staff_id, staff_shift_id, event_id, punch_type, punched_at, lat, lng, accuracy_m, distance_m, location_missing, source, note, deleted_at";

  const [{ data: esPunches }, { data: ssPunches }] = await Promise.all([
    esIds.length
      ? admin.from("time_punches").select(punchSelect).in("event_staff_id", esIds).is("deleted_at", null).order("punched_at")
      : Promise.resolve({ data: [] as never[] }),
    ssIds.length
      ? admin.from("time_punches").select(punchSelect).in("staff_shift_id", ssIds).is("deleted_at", null).order("punched_at")
      : Promise.resolve({ data: [] as never[] }),
  ]);

  const allPunchIds = [...(esPunches ?? []), ...(ssPunches ?? [])].map((p) => p.id as string);
  const editedIds = new Set<string>();
  if (allPunchIds.length) {
    const { data: edits } = await admin.from("time_punch_edits").select("punch_id").in("punch_id", allPunchIds.slice(0, 1000));
    for (const e of edits ?? []) if (e.punch_id) editedIds.add(e.punch_id as string);
  }

  const mapPunch = (p: Record<string, unknown>): PunchAdminRow => ({
    id: p.id as string,
    punch_type: p.punch_type as string,
    punched_at: p.punched_at as string,
    lat: p.lat != null ? Number(p.lat) : null,
    lng: p.lng != null ? Number(p.lng) : null,
    accuracy_m: p.accuracy_m != null ? Number(p.accuracy_m) : null,
    distance_m: p.distance_m != null ? Number(p.distance_m) : null,
    location_missing: !!p.location_missing,
    source: (p.source as string) ?? "self",
    note: (p.note as string | null) ?? null,
    deleted_at: (p.deleted_at as string | null) ?? null,
    event_staff_id: (p.event_staff_id as string | null) ?? null,
    staff_shift_id: (p.staff_shift_id as string | null) ?? null,
    event_id: (p.event_id as string | null) ?? null,
    employee_id: p.employee_id as string,
    edited: editedIds.has(p.id as string) || p.source === "admin",
  });

  const punchesByEs = new Map<string, PunchAdminRow[]>();
  for (const p of esPunches ?? []) {
    const row = mapPunch(p as Record<string, unknown>);
    const list = punchesByEs.get(row.event_staff_id!) ?? [];
    list.push(row);
    punchesByEs.set(row.event_staff_id!, list);
  }
  const punchesBySs = new Map<string, PunchAdminRow[]>();
  for (const p of ssPunches ?? []) {
    const row = mapPunch(p as Record<string, unknown>);
    const list = punchesBySs.get(row.staff_shift_id!) ?? [];
    list.push(row);
    punchesBySs.set(row.staff_shift_id!, list);
  }

  const history: HistoryAssignmentRow[] = [];
  for (const es of eventStaffRows ?? []) {
    const punches = punchesByEs.get(es.id as string) ?? [];
    if (!punches.length) continue;
    const hasOpen = !!findOpenPunch(punches);
    const status = (es.timesheet_status as string) ?? "open";
    if (!matchesStatusFilter(statusFilter, status, hasOpen)) continue;
    const ev = es.event as {
      name?: string | null;
      event_date?: string | null;
      venue?: { travel_minutes?: number | null } | null;
    } | null;
    const emp = es.employee as {
      first_name?: string | null;
      last_name?: string | null;
      stage_name?: string | null;
      hourly_rate?: number | null;
    } | null;
    const { clockIn, clockOut } = clockBounds(punches);
    const pay = computeAssignmentPay({
      punches,
      settings: clockSettings,
      travelMinutes: ev?.venue?.travel_minutes ?? 0,
      assignment: {
        hourly_rate_override: es.hourly_rate_override as number | null,
        timesheet_rate: es.timesheet_rate as number | null,
      },
      employee: emp,
    });
    history.push({
      kind: "event",
      parentId: es.id as string,
      employeeId: es.employee_id as string,
      employeeName: empDisplayName(emp),
      label: ev?.name || "(unnamed event)",
      eventId: (es.event_id as string) ?? null,
      eventDate: (ev?.event_date as string | null) ?? null,
      status,
      statusLabel: statusLabel(status, hasOpen),
      clockIn,
      clockOut,
      hours: pay.hours,
      rate: pay.rate,
      pay: pay.pay,
      locationMissing: punches.some((p) => p.location_missing),
      edited: punches.some((p) => p.edited),
      hasOpenPunch: hasOpen,
      punches,
    });
  }

  for (const ss of shiftRows ?? []) {
    const punches = punchesBySs.get(ss.id as string) ?? [];
    if (!punches.length) continue;
    const hasOpen = !!findOpenPunch(punches);
    const status = (ss.status as string) ?? "open";
    if (!matchesStatusFilter(statusFilter, status, hasOpen)) continue;
    const emp = ss.employee as {
      first_name?: string | null;
      last_name?: string | null;
      stage_name?: string | null;
      hourly_rate?: number | null;
    } | null;
    const wt = ss.work_type as { name?: string } | null;
    const { clockIn, clockOut } = clockBounds(punches);
    const pay = computeAssignmentPay({
      punches,
      settings: clockSettings,
      travelMinutes: 0,
      assignment: { timesheet_rate: ss.timesheet_rate as number | null },
      employee: emp,
    });
    let label = wt?.name ?? "General shift";
    if (ss.note) label = `${label} · ${ss.note}`;
    history.push({
      kind: "shift",
      parentId: ss.id as string,
      employeeId: ss.employee_id as string,
      employeeName: empDisplayName(emp),
      label,
      eventId: null,
      eventDate: clockIn ? clockIn.slice(0, 10) : null,
      status,
      statusLabel: statusLabel(status, hasOpen),
      clockIn,
      clockOut,
      hours: pay.hours,
      rate: pay.rate,
      pay: pay.pay,
      locationMissing: punches.some((p) => p.location_missing),
      edited: punches.some((p) => p.edited),
      hasOpenPunch: hasOpen,
      punches,
    });
  }

  history.sort((a, b) => {
    const da = a.clockIn ?? a.eventDate ?? "";
    const db = b.clockIn ?? b.eventDate ?? "";
    return db.localeCompare(da) || a.employeeName.localeCompare(b.employeeName);
  });

  const assignmentOptions = (eventStaffRows ?? []).map((es) => {
    const ev = es.event as { name?: string | null; event_date?: string | null } | null;
    return {
      id: es.id as string,
      employeeId: es.employee_id as string,
      kind: "event" as const,
      label: `${ev?.event_date ?? "?"} · ${ev?.name ?? "Event"}`,
    };
  });

  return {
    rows: history,
    totals: sumStaffTotals(history),
    from,
    to,
    assignmentOptions,
  };
}

export function punchHistoryPayload(result: Awaited<ReturnType<typeof listPunchHistory>>) {
  return {
    rows: result.rows.map((r) => ({
      kind: r.kind,
      parent_id: r.parentId,
      employee_id: r.employeeId,
      employee_name: r.employeeName,
      label: r.label,
      event_id: r.eventId,
      event_date: r.eventDate,
      status: r.status,
      status_label: r.statusLabel,
      clock_in: r.clockIn,
      clock_out: r.clockOut,
      hours: r.hours,
      rate: r.rate,
      pay: r.pay,
      location_missing: r.locationMissing,
      edited: r.edited,
      has_open_punch: r.hasOpenPunch,
      punches: r.punches.map((p) => ({
        id: p.id,
        punch_type: p.punch_type,
        punched_at: p.punched_at,
        location_missing: p.location_missing,
        source: p.source,
        edited: !!p.edited,
        note: p.note,
      })),
    })),
    totals: [...result.totals.entries()].map(([employee_id, t]) => ({
      employee_id,
      name: t.name,
      hours: t.hours,
      pay: t.pay,
      count: t.count,
    })),
  };
}

export type PunchMutationInput = {
  reason: string;
  editorEmployeeId: string;
  tokenName?: string | null;
  punchId?: string | null;
  eventStaffId?: string | null;
  staffShiftId?: string | null;
  punchType?: "in" | "out" | string | null;
  punchedAt?: string | null;
  lat?: number | null;
  lng?: number | null;
  accuracyM?: number | null;
  locationMissing?: boolean | null;
  note?: string | null;
};

export async function adminEditPunch(admin: Admin, input: PunchMutationInput) {
  const reason = auditReason(input.tokenName, input.reason);
  if (!input.reason.trim()) throw new Error("A reason is required for punch edits.");
  if (!input.punchId) throw new Error("punch_id is required.");
  const { data: before } = await admin.from("time_punches").select("*").eq("id", input.punchId).maybeSingle();
  if (!before || before.deleted_at) throw new Error("Punch not found.");

  const reassignEs = input.eventStaffId && input.eventStaffId !== before.event_staff_id ? input.eventStaffId : null;
  const reassignSs = input.staffShiftId && input.staffShiftId !== before.staff_shift_id ? input.staffShiftId : null;
  let targetEventId = before.event_id as string | null;
  if (reassignEs) {
    const { data: es } = await admin.from("event_staff").select("event_id").eq("id", reassignEs).maybeSingle();
    targetEventId = (es?.event_id as string | null) ?? null;
  }
  if (reassignSs) targetEventId = null;

  const venue = targetEventId ? await venueCoords(admin, targetEventId) : { lat: null as number | null, lng: null as number | null };
  const locMissing = input.locationMissing ?? !!before.location_missing;
  const lat = locMissing ? null : (input.lat ?? (before.lat != null ? Number(before.lat) : null));
  const lng = locMissing ? null : (input.lng ?? (before.lng != null ? Number(before.lng) : null));
  const distance_m =
    !locMissing ? distanceMeters(lat, lng, venue.lat ?? before.venue_lat, venue.lng ?? before.venue_lng) : null;

  const patch: Record<string, unknown> = {
    punch_type: input.punchType ?? before.punch_type,
    punched_at: input.punchedAt ?? before.punched_at,
    lat,
    lng,
    accuracy_m: input.accuracyM ?? before.accuracy_m,
    venue_lat: venue.lat ?? before.venue_lat,
    venue_lng: venue.lng ?? before.venue_lng,
    distance_m: distance_m != null ? Math.round(distance_m * 100) / 100 : null,
    location_missing: locMissing,
    note: input.note !== undefined ? input.note : before.note,
    source: "admin",
  };
  if (reassignEs) patch.event_staff_id = reassignEs;
  if (reassignSs) patch.staff_shift_id = reassignSs;

  const { data: after, error } = await admin.rpc("xos_time_punch_admin_update", {
    p_id: input.punchId,
    p_patch: patch,
    p_reason: reason,
  });
  if (error) throw new Error(error.message);

  // User-session RPCs are audited by the DB trigger. Service-role / MCP has no
  // JWT employee, so write the audit row with the resolved editor identity.
  if (input.tokenName) {
    await admin.from("time_punch_edits").insert({
      punch_id: input.punchId,
      event_staff_id: (after as { event_staff_id?: string | null } | null)?.event_staff_id ?? before.event_staff_id,
      staff_shift_id: (after as { staff_shift_id?: string | null } | null)?.staff_shift_id ?? before.staff_shift_id,
      action: "update",
      before_row: before,
      after_row: after,
      reason,
      edited_by: input.editorEmployeeId,
    });
  }

  await unlockEventStaff(admin, before.event_staff_id as string | null);
  await unlockStaffShift(admin, before.staff_shift_id as string | null);
  if (reassignEs) await unlockEventStaff(admin, reassignEs);
  if (reassignSs) await unlockStaffShift(admin, reassignSs);
  return { ok: true as const, punch: after };
}

export async function adminAddPunch(admin: Admin, input: PunchMutationInput) {
  const reason = auditReason(input.tokenName, input.reason);
  if (!input.reason.trim()) throw new Error("A reason is required for punch edits.");
  const punchType = input.punchType ?? "in";
  const punchedAt = input.punchedAt ?? new Date().toISOString();
  const locMissing = input.locationMissing === true || input.lat == null || input.lng == null;

  if (input.staffShiftId) {
    const { data: shift } = await admin.from("staff_shifts").select("id, employee_id, status").eq("id", input.staffShiftId).maybeSingle();
    if (!shift) throw new Error("Shift not found.");
    if (shift.status === "paid") throw new Error("This shift was already paid.");
    const { data: after, error } = await admin
      .from("time_punches")
      .insert({
        staff_shift_id: input.staffShiftId,
        event_staff_id: null,
        event_id: null,
        employee_id: shift.employee_id,
        punch_type: punchType,
        punched_at: punchedAt,
        lat: locMissing ? null : input.lat,
        lng: locMissing ? null : input.lng,
        accuracy_m: input.accuracyM ?? null,
        location_missing: locMissing,
        source: "admin",
        note: input.note ?? null,
        created_by: input.editorEmployeeId,
      })
      .select("*")
      .maybeSingle();
    if (error) throw new Error(error.message);
    await admin.from("time_punch_edits").insert({
      punch_id: after?.id ?? null,
      event_staff_id: null,
      staff_shift_id: input.staffShiftId,
      action: "insert",
      before_row: null,
      after_row: after,
      reason,
      edited_by: input.editorEmployeeId,
    });
    await unlockStaffShift(admin, input.staffShiftId);
    return { ok: true as const, punch: after };
  }

  if (!input.eventStaffId) throw new Error("event_staff_id or staff_shift_id is required.");
  const { data: row } = await admin
    .from("event_staff")
    .select("id, employee_id, event_id")
    .eq("id", input.eventStaffId)
    .maybeSingle();
  if (!row) throw new Error("Assignment not found.");
  const venue = await venueCoords(admin, row.event_id as string);
  const distance_m = !locMissing ? distanceMeters(input.lat, input.lng, venue.lat, venue.lng) : null;
  const { data: after, error } = await admin
    .from("time_punches")
    .insert({
      event_staff_id: input.eventStaffId,
      employee_id: row.employee_id,
      event_id: row.event_id,
      punch_type: punchType,
      punched_at: punchedAt,
      lat: locMissing ? null : input.lat,
      lng: locMissing ? null : input.lng,
      accuracy_m: input.accuracyM ?? null,
      venue_lat: venue.lat,
      venue_lng: venue.lng,
      distance_m: distance_m != null ? Math.round(distance_m * 100) / 100 : null,
      location_missing: locMissing,
      source: "admin",
      note: input.note ?? null,
      created_by: input.editorEmployeeId,
    })
    .select("*")
    .maybeSingle();
  if (error) throw new Error(error.message);
  await admin.from("time_punch_edits").insert({
    punch_id: after?.id ?? null,
    event_staff_id: input.eventStaffId,
    action: "insert",
    before_row: null,
    after_row: after,
    reason,
    edited_by: input.editorEmployeeId,
  });
  await unlockEventStaff(admin, input.eventStaffId);
  return { ok: true as const, punch: after };
}

export async function adminDeletePunch(admin: Admin, input: PunchMutationInput) {
  const reason = auditReason(input.tokenName, input.reason);
  if (!input.reason.trim()) throw new Error("A reason is required for punch edits.");
  if (!input.punchId) throw new Error("punch_id is required.");
  const { data: before } = await admin.from("time_punches").select("*").eq("id", input.punchId).maybeSingle();
  if (!before || before.deleted_at) throw new Error("Punch not found.");
  const { error } = await admin.rpc("xos_time_punch_admin_soft_delete", {
    p_id: input.punchId,
    p_reason: reason,
  });
  if (error) throw new Error(error.message);
  if (input.tokenName) {
    await admin.from("time_punch_edits").insert({
      punch_id: input.punchId,
      event_staff_id: before.event_staff_id,
      staff_shift_id: before.staff_shift_id,
      action: "delete",
      before_row: before,
      after_row: { ...before, deleted_at: new Date().toISOString() },
      reason,
      edited_by: input.editorEmployeeId,
    });
  }
  await unlockEventStaff(admin, before.event_staff_id as string | null);
  await unlockStaffShift(admin, before.staff_shift_id as string | null);
  return { ok: true as const };
}

async function loadAssignment(
  admin: Admin,
  empId: string,
  eventStaffId: string,
): Promise<StaffHomeAssignment | null> {
  const { data } = await admin
    .from("event_staff")
    .select(
      `id, role, start_time, end_time, timesheet_status, event_id, employee_id,
       event:events(id, name, event_date, setup_time, start_time, end_time, archived_at)`,
    )
    .eq("id", eventStaffId)
    .maybeSingle();
  if (!data || data.employee_id !== empId) return null;
  const ev = data.event as {
    id?: string;
    name?: string | null;
    event_date?: string | null;
    setup_time?: string | null;
    start_time?: string | null;
    end_time?: string | null;
    archived_at?: string | null;
  } | null;
  if (!ev?.event_date || ev.archived_at) return null;
  return {
    eventStaffId: data.id as string,
    eventId: ev.id as string,
    eventDate: ev.event_date,
    role: (data.role as string | null) ?? null,
    assignStart: (data.start_time as string | null) ?? null,
    assignEnd: (data.end_time as string | null) ?? null,
    eventSetup: ev.setup_time ?? null,
    eventStart: ev.start_time ?? null,
    eventEnd: ev.end_time ?? null,
    eventName: ev.name ?? null,
    timesheetStatus: (data.timesheet_status as string | null) ?? null,
  };
}

export async function adminCloseOpenPunch(
  admin: Admin,
  input: {
    employeeId: string;
    punchedAt?: string | null;
    reason: string;
    editorEmployeeId: string;
    tokenName?: string | null;
  },
) {
  if (!input.reason.trim()) throw new Error("A reason is required for punch edits.");
  const { data: punches } = await admin
    .from("time_punches")
    .select("event_staff_id, staff_shift_id, punch_type, punched_at, deleted_at")
    .eq("employee_id", input.employeeId)
    .is("deleted_at", null)
    .order("punched_at");
  const openRef = findOpenPunch(
    (punches ?? []).map((p) => ({
      event_staff_id: p.event_staff_id as string | null,
      staff_shift_id: (p.staff_shift_id as string | null) ?? null,
      punch_type: p.punch_type as string,
      punched_at: p.punched_at as string,
      deleted_at: null,
    })),
  );
  if (!openRef) throw new Error("No open punch to close.");
  const punchedAt = input.punchedAt ?? new Date().toISOString();

  if (openRef.kind === "shift") {
    return adminAddPunch(admin, {
      reason: input.reason,
      editorEmployeeId: input.editorEmployeeId,
      tokenName: input.tokenName,
      staffShiftId: openRef.staffShiftId,
      punchType: "out",
      punchedAt,
      locationMissing: true,
    });
  }

  const openAssignment = await loadAssignment(admin, input.employeeId, openRef.eventStaffId);
  if (!openAssignment) throw new Error("Open assignment not found.");
  const realInAt =
    openPunchInAt(
      (punches ?? []).map((p) => ({
        event_staff_id: p.event_staff_id as string | null,
        staff_shift_id: (p.staff_shift_id as string | null) ?? null,
        punch_type: p.punch_type as string,
        punched_at: p.punched_at as string,
        deleted_at: null,
      })),
      openRef,
    ) ?? punchedAt;

  const { data: allEs } = await admin
    .from("event_staff")
    .select(
      `id, role, start_time, end_time, timesheet_status, event_id, employee_id,
       event:events(id, name, event_date, setup_time, start_time, end_time, archived_at)`,
    )
    .eq("employee_id", input.employeeId);
  const chainCandidates: StaffHomeAssignment[] = [];
  for (const row of allEs ?? []) {
    const a = await loadAssignment(admin, input.employeeId, row.id as string);
    if (
      a &&
      (a.eventStaffId === openAssignment.eventStaffId ||
        a.eventDate === openAssignment.eventDate ||
        a.eventDate === nyToday())
    ) {
      chainCandidates.push(a);
    }
  }

  const { handoffs, finalOutAssignment } = buildDayShiftHandoffPunches({
    employeeId: input.employeeId,
    openAssignment,
    chainCandidates,
    realInAt,
    realOutAt: punchedAt,
  });

  const reason = auditReason(input.tokenName, input.reason);
  for (const h of handoffs) {
    const { data: inserted, error } = await admin
      .from("time_punches")
      .insert({
        event_staff_id: h.eventStaffId,
        employee_id: input.employeeId,
        event_id: h.eventId,
        punch_type: h.punchType,
        punched_at: h.punchedAt,
        location_missing: true,
        source: "backfill",
        note: h.note,
        created_by: input.editorEmployeeId,
      })
      .select("*")
      .maybeSingle();
    if (error) throw new Error(error.message);
    await admin.from("time_punch_edits").insert({
      punch_id: inserted?.id ?? null,
      event_staff_id: h.eventStaffId,
      action: "insert",
      before_row: null,
      after_row: inserted,
      reason: `${reason} (handoff)`,
      edited_by: input.editorEmployeeId,
    });
  }

  return adminAddPunch(admin, {
    reason: input.reason,
    editorEmployeeId: input.editorEmployeeId,
    tokenName: input.tokenName,
    eventStaffId: finalOutAssignment.eventStaffId,
    punchType: "out",
    punchedAt,
    locationMissing: true,
  });
}

export async function adminRecomputeDaySplit(
  admin: Admin,
  input: {
    employeeId: string;
    openEventStaffId: string;
    realInAt: string;
    realOutAt: string;
    reason: string;
    editorEmployeeId: string;
    tokenName?: string | null;
  },
) {
  if (!input.reason.trim()) throw new Error("A reason is required for punch edits.");
  const openAssignment = await loadAssignment(admin, input.employeeId, input.openEventStaffId);
  if (!openAssignment) throw new Error("Open assignment not found.");

  const { data: allEs } = await admin
    .from("event_staff")
    .select("id, employee_id")
    .eq("employee_id", input.employeeId);
  const chainCandidates: StaffHomeAssignment[] = [];
  for (const row of allEs ?? []) {
    const a = await loadAssignment(admin, input.employeeId, row.id as string);
    if (
      a &&
      (a.eventStaffId === openAssignment.eventStaffId || a.eventDate === openAssignment.eventDate)
    ) {
      chainCandidates.push(a);
    }
  }

  const reason = auditReason(input.tokenName, input.reason);
  const dayIds = chainCandidates.map((a) => a.eventStaffId);
  if (dayIds.length) {
    const { data: prior } = await admin
      .from("time_punches")
      .select("id, source, note")
      .in("event_staff_id", dayIds)
      .eq("employee_id", input.employeeId)
      .is("deleted_at", null);
    for (const p of prior ?? []) {
      const isHandoff =
        p.source === "backfill" ||
        (typeof p.note === "string" && /day shift handoff/i.test(p.note));
      if (!isHandoff) continue;
      const { error } = await admin.rpc("xos_time_punch_admin_soft_delete", {
        p_id: p.id,
        p_reason: reason,
      });
      if (error) throw new Error(error.message);
      await admin.from("time_punch_edits").insert({
        punch_id: p.id,
        event_staff_id: input.openEventStaffId,
        action: "delete",
        before_row: p,
        after_row: { ...p, deleted_at: new Date().toISOString() },
        reason: `${reason} (clear handoff)`,
        edited_by: input.editorEmployeeId,
      });
    }
  }

  const { handoffs, finalOutAssignment } = buildDayShiftHandoffPunches({
    employeeId: input.employeeId,
    openAssignment,
    chainCandidates,
    realInAt: input.realInAt,
    realOutAt: input.realOutAt,
  });

  for (const h of handoffs) {
    const { data: inserted, error } = await admin
      .from("time_punches")
      .insert({
        event_staff_id: h.eventStaffId,
        employee_id: input.employeeId,
        event_id: h.eventId,
        punch_type: h.punchType,
        punched_at: h.punchedAt,
        location_missing: true,
        source: "backfill",
        note: h.note,
        created_by: input.editorEmployeeId,
      })
      .select("*")
      .maybeSingle();
    if (error) throw new Error(error.message);
    await admin.from("time_punch_edits").insert({
      punch_id: inserted?.id ?? null,
      event_staff_id: h.eventStaffId,
      action: "insert",
      before_row: null,
      after_row: inserted,
      reason: `${reason} (handoff)`,
      edited_by: input.editorEmployeeId,
    });
    await unlockEventStaff(admin, h.eventStaffId);
  }

  const { data: outs } = await admin
    .from("time_punches")
    .select("id, event_staff_id, punched_at, source, note")
    .eq("employee_id", input.employeeId)
    .eq("punch_type", "out")
    .is("deleted_at", null)
    .in(
      "event_staff_id",
      chainCandidates.map((a) => a.eventStaffId),
    );
  const realOut = (outs ?? [])
    .filter(
      (p) =>
        p.source !== "backfill" &&
        !(typeof p.note === "string" && /day shift handoff/i.test(p.note ?? "")),
    )
    .sort((a, b) => String(b.punched_at).localeCompare(String(a.punched_at)))[0];
  if (realOut && realOut.event_staff_id !== finalOutAssignment.eventStaffId) {
    await admin.rpc("xos_time_punch_admin_update", {
      p_id: realOut.id,
      p_patch: {
        event_staff_id: finalOutAssignment.eventStaffId,
        punched_at: input.realOutAt,
        source: "admin",
      },
      p_reason: `${reason} — move out`,
    });
  }

  return { ok: true as const, handoff_count: handoffs.length, final_event_staff_id: finalOutAssignment.eventStaffId };
}

export async function approveTimesheets(
  admin: Admin,
  input: { eventStaffIds?: string[]; staffShiftIds?: string[]; editorEmployeeId?: string | null },
) {
  const settings = await loadSettings(admin);
  const results: { id: string; kind: string; hours?: number; amount?: number; error?: string }[] = [];
  for (const id of input.eventStaffIds ?? []) {
    try {
      const { data: row, error: rowErr } = await admin
        .from("event_staff")
        .select(
          "id, employee_id, pay_type, hourly_rate_override, timesheet_status, employee:employees!event_staff_employee_id_fkey(hourly_rate)",
        )
        .eq("id", id)
        .maybeSingle();
      if (rowErr) throw new Error(rowErr.message);
      if (!row) throw new Error("Assignment not found.");
      if ((row.pay_type ?? "flat") !== "hourly") throw new Error("Only hourly assignments need timesheet approval.");
      const status = (row.timesheet_status as string) ?? "open";
      if (status === "paid") throw new Error("This timesheet was already paid.");
      if (!(APPROVABLE_TIMESHEET as readonly string[]).includes(status)) {
        throw new Error("Only open or submitted timesheets can be approved.");
      }
      if (input.editorEmployeeId && row.employee_id === input.editorEmployeeId) {
        throw new Error("You can't approve your own timesheet.");
      }
      const { data: punches, error: punchErr } = await admin
        .from("time_punches")
        .select("punch_type, punched_at, deleted_at, event_staff_id, staff_shift_id")
        .eq("event_staff_id", id)
        .is("deleted_at", null);
      if (punchErr) throw new Error(`Could not load punches: ${punchErr.message}`);
      if (
        findOpenPunch(
          (punches ?? []).map((p) => ({
            event_staff_id: (p.event_staff_id as string | null) ?? id,
            staff_shift_id: (p.staff_shift_id as string | null) ?? null,
            punch_type: p.punch_type as string,
            punched_at: p.punched_at as string,
            deleted_at: null,
          })),
        )
      ) {
        throw new Error("Clock out first before approving.");
      }
      const hours = payableHoursFromPunches(
        (punches ?? []) as { punch_type: string; punched_at: string; deleted_at: string | null }[],
        settings,
        0,
      );
      const emp = row.employee as { hourly_rate?: number | null } | null;
      const rate = effectiveHourlyRate(row, emp);
      const amount = hourlyAmount(hours, rate);
      const now = new Date().toISOString();
      const { data: updated, error } = await admin
        .from("event_staff")
        .update({
          timesheet_status: "locked",
          timesheet_hours: hours,
          timesheet_rate: rate,
          timesheet_amount: amount,
          timesheet_approved_by: input.editorEmployeeId ?? null,
          timesheet_approved_at: now,
          timesheet_locked_at: now,
        })
        .eq("id", id)
        .in("timesheet_status", [...APPROVABLE_TIMESHEET])
        .select("id");
      if (error) throw new Error(error.message);
      if (!updated?.length) throw new Error("Timesheet status changed; refresh and try again.");
      results.push({ id, kind: "event", hours, amount });
    } catch (e) {
      results.push({ id, kind: "event", error: e instanceof Error ? e.message : "Failed" });
    }
  }
  for (const id of input.staffShiftIds ?? []) {
    try {
      const { data: row, error: rowErr } = await admin
        .from("staff_shifts")
        .select(
          "id, employee_id, status, checked_out_at, employee:employees!staff_shifts_employee_id_fkey(hourly_rate)",
        )
        .eq("id", id)
        .maybeSingle();
      if (rowErr) throw new Error(rowErr.message);
      if (!row) throw new Error("Shift not found.");
      if (row.status === "paid") throw new Error("This shift was already paid.");
      if (!(APPROVABLE_SHIFT as readonly string[]).includes(row.status as string)) {
        throw new Error("Only open or submitted shifts can be approved.");
      }
      if (input.editorEmployeeId && row.employee_id === input.editorEmployeeId) {
        throw new Error("You can't approve your own shift.");
      }
      const { data: punches, error: punchErr } = await admin
        .from("time_punches")
        .select("punch_type, punched_at, deleted_at, staff_shift_id, event_staff_id")
        .eq("staff_shift_id", id)
        .is("deleted_at", null);
      if (punchErr) throw new Error(`Could not load punches: ${punchErr.message}`);
      const punchRows = (punches ?? []).map((p) => ({
        punch_type: p.punch_type as string,
        punched_at: p.punched_at as string,
        deleted_at: null as string | null,
        staff_shift_id: (p.staff_shift_id as string | null) ?? null,
        event_staff_id: (p.event_staff_id as string | null) ?? null,
      }));
      if (findOpenPunch(punchRows)) throw new Error("Clock out first before approving.");
      if (!row.checked_out_at) throw new Error("Clock out first before approving.");
      const hours = payableHoursFromPunches(punchRows, settings, 0);
      const emp = row.employee as { hourly_rate?: number | null } | null;
      const rate = Number(emp?.hourly_rate) || 0;
      const amount = hourlyAmount(hours, rate);
      const now = new Date().toISOString();
      const { data: updated, error } = await admin
        .from("staff_shifts")
        .update({
          status: "locked",
          timesheet_hours: hours,
          timesheet_rate: rate,
          timesheet_amount: amount,
          approved_by: input.editorEmployeeId ?? null,
          approved_at: now,
          locked_at: now,
          updated_at: now,
        })
        .eq("id", id)
        .in("status", [...APPROVABLE_SHIFT])
        .select("id");
      if (error) throw new Error(error.message);
      if (!updated?.length) throw new Error("Shift status changed; refresh and try again.");
      results.push({ id, kind: "shift", hours, amount });
    } catch (e) {
      results.push({ id, kind: "shift", error: e instanceof Error ? e.message : "Failed" });
    }
  }
  return { results };
}

export async function unapproveTimesheets(
  admin: Admin,
  input: {
    eventStaffIds?: string[];
    staffShiftIds?: string[];
    reason: string;
    editorEmployeeId: string;
    tokenName?: string | null;
  },
) {
  if (!input.reason.trim()) throw new Error("A reason is required to unlock.");
  const reason = auditReason(input.tokenName, input.reason);
  const results: { id: string; kind: string; error?: string }[] = [];
  for (const id of input.eventStaffIds ?? []) {
    try {
      const { data: row } = await admin.from("event_staff").select("id, timesheet_status").eq("id", id).maybeSingle();
      if (!row) throw new Error("Assignment not found.");
      if (row.timesheet_status === "paid") throw new Error("This timesheet was already paid.");
      const { error } = await admin
        .from("event_staff")
        .update({
          timesheet_status: "open",
          timesheet_approved_at: null,
          timesheet_approved_by: null,
          timesheet_locked_at: null,
          timesheet_payable_id: null,
        })
        .eq("id", id);
      if (error) throw new Error(error.message);
      await admin.from("time_punch_edits").insert({
        punch_id: null,
        event_staff_id: id,
        action: "update",
        before_row: { timesheet_status: row.timesheet_status },
        after_row: { timesheet_status: "open", unlock_reason: reason },
        reason,
        edited_by: input.editorEmployeeId,
      });
      results.push({ id, kind: "event" });
    } catch (e) {
      results.push({ id, kind: "event", error: e instanceof Error ? e.message : "Failed" });
    }
  }
  for (const id of input.staffShiftIds ?? []) {
    try {
      const { data: row } = await admin.from("staff_shifts").select("id, status").eq("id", id).maybeSingle();
      if (!row) throw new Error("Shift not found.");
      if (row.status === "paid") throw new Error("This shift was already paid.");
      const now = new Date().toISOString();
      const { error } = await admin
        .from("staff_shifts")
        .update({
          status: "open",
          approved_at: null,
          approved_by: null,
          locked_at: null,
          payable_id: null,
          updated_at: now,
        })
        .eq("id", id);
      if (error) throw new Error(error.message);
      await admin.from("time_punch_edits").insert({
        punch_id: null,
        event_staff_id: null,
        staff_shift_id: id,
        action: "update",
        before_row: { status: row.status },
        after_row: { status: "open", unlock_reason: reason },
        reason,
        edited_by: input.editorEmployeeId,
      });
      results.push({ id, kind: "shift" });
    } catch (e) {
      results.push({ id, kind: "shift", error: e instanceof Error ? e.message : "Failed" });
    }
  }
  return { results };
}

/** Stamp linked timesheets/shifts paid when a payable is fully covered — same as UI logPayment. */
export async function applyPayablePaidStamp(admin: Admin, payableId: string, paidAt?: string | null) {
  const { data: payable } = await admin
    .from("payroll_payables")
    .select("id, amount_owed, payments:payroll_payments(amount, voided_at)")
    .eq("id", payableId)
    .maybeSingle();
  if (!payable) return { stamped: false };
  const paid = activePayrollPaidTotal(
    (payable.payments as { amount: number; voided_at?: string | null }[] | null) ?? [],
  );
  if (paid + 0.001 < Number(payable.amount_owed)) return { stamped: false };
  const now = paidAt ?? new Date().toISOString();
  await admin.from("event_staff").update({ timesheet_status: "paid", paid_at: now }).eq("timesheet_payable_id", payableId);
  await admin
    .from("staff_shifts")
    .update({ status: "paid", paid_at: now, updated_at: now })
    .eq("payable_id", payableId);
  await admin
    .from("staff_reimbursements")
    .update({ status: "paid", paid_at: now, updated_at: now })
    .eq("payable_id", payableId);
  return { stamped: true };
}

/** Load payable + payments and return the amount still safe to record (never over amount_owed). */
async function remainingOnPayable(
  admin: Admin,
  payableId: string,
  requested?: number | null,
): Promise<{ amount: number; amountOwed: number; paid: number }> {
  const { data: payable, error } = await admin
    .from("payroll_payables")
    .select("id, amount_owed, payments:payroll_payments(amount, voided_at)")
    .eq("id", payableId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!payable) throw new Error("Payable not found.");
  const payments =
    (payable.payments as { amount: number; voided_at?: string | null }[] | null) ?? [];
  const paid = activePayrollPaidTotal(payments);
  const amountOwed = Number(payable.amount_owed);
  const amount = cappedPayrollPaymentAmount(amountOwed, payments, requested);
  if (amount == null) {
    throw new Error(
      payrollRemaining(amountOwed, payments) <= 0
        ? "Payable is already fully paid."
        : "Payment amount must be greater than zero.",
    );
  }
  return { amount, amountOwed, paid };
}

export async function markTimeClockPaid(
  admin: Admin,
  input: {
    eventStaffIds?: string[];
    staffShiftIds?: string[];
    payableId?: string | null;
    amount?: number | null;
    method?: string | null;
    notes?: string | null;
    paidAt?: string | null;
  },
) {
  const paidAt = input.paidAt ?? new Date().toISOString();
  const payPeriod = paidAt.slice(0, 10);
  const results: { id: string; kind: string; payable_id?: string; error?: string }[] = [];

  if (input.payableId) {
    if (input.amount == null || !(input.amount > 0)) {
      throw new Error("amount is required when paying a payable_id.");
    }
    const { amount } = await remainingOnPayable(admin, input.payableId, input.amount);
    const { error } = await admin.from("payroll_payments").insert({
      payable_id: input.payableId,
      amount,
      method: input.method ?? null,
      notes: input.notes ?? null,
      paid_at: paidAt,
    });
    if (error) throw new Error(error.message);
    await applyPayablePaidStamp(admin, input.payableId, paidAt);
    return { ok: true as const, results: [{ id: input.payableId, kind: "payable", payable_id: input.payableId }] };
  }

  for (const id of input.eventStaffIds ?? []) {
    try {
      const { data: row } = await admin
        .from("event_staff")
        .select("id, employee_id, event_id, timesheet_status, timesheet_amount, timesheet_payable_id")
        .eq("id", id)
        .maybeSingle();
      if (!row) throw new Error("Assignment not found.");
      const st = row.timesheet_status as string;
      if (st === "paid") throw new Error("Already paid.");
      if (st !== "locked" && st !== "approved") {
        throw new Error("Refuse: timesheet is not approved/locked. Approve before marking paid.");
      }
      const lockedAmount = Number(row.timesheet_amount);
      if (!(lockedAmount > 0)) throw new Error("No locked amount to pay. Approve the timesheet first.");
      let payableId = row.timesheet_payable_id as string | null;
      if (!payableId) {
        const { data: inserted, error } = await admin
          .from("payroll_payables")
          .insert({
            pay_period: payPeriod,
            payee_kind: "employee",
            employee_id: row.employee_id,
            event_id: row.event_id,
            description: "Hourly timesheet",
            amount_owed: lockedAmount,
            source: "auto",
          })
          .select("id")
          .single();
        if (error) throw new Error(error.message);
        payableId = inserted.id as string;
        await admin.from("event_staff").update({ timesheet_payable_id: payableId }).eq("id", id);
      }
      const { amount } = await remainingOnPayable(admin, payableId, input.amount ?? lockedAmount);
      const { error: payErr } = await admin.from("payroll_payments").insert({
        payable_id: payableId,
        amount,
        method: input.method ?? null,
        notes: input.notes ?? null,
        paid_at: paidAt,
      });
      if (payErr) throw new Error(payErr.message);
      await applyPayablePaidStamp(admin, payableId, paidAt);
      results.push({ id, kind: "event", payable_id: payableId });
    } catch (e) {
      results.push({ id, kind: "event", error: e instanceof Error ? e.message : "Failed" });
    }
  }

  for (const id of input.staffShiftIds ?? []) {
    try {
      const { data: row } = await admin
        .from("staff_shifts")
        .select("id, employee_id, status, timesheet_amount, payable_id")
        .eq("id", id)
        .maybeSingle();
      if (!row) throw new Error("Shift not found.");
      const st = row.status as string;
      if (st === "paid") throw new Error("Already paid.");
      if (st !== "locked" && st !== "approved") {
        throw new Error("Refuse: shift is not approved/locked. Approve before marking paid.");
      }
      const lockedAmount = Number(row.timesheet_amount);
      if (!(lockedAmount > 0)) throw new Error("No locked amount to pay. Approve the shift first.");
      let payableId = row.payable_id as string | null;
      if (!payableId) {
        const { data: inserted, error } = await admin
          .from("payroll_payables")
          .insert({
            pay_period: payPeriod,
            payee_kind: "employee",
            employee_id: row.employee_id,
            staff_shift_id: id,
            description: "General shift",
            amount_owed: lockedAmount,
            source: "general_shift",
          })
          .select("id")
          .single();
        if (error) throw new Error(error.message);
        payableId = inserted.id as string;
        await admin.from("staff_shifts").update({ payable_id: payableId }).eq("id", id);
      }
      const { amount } = await remainingOnPayable(admin, payableId, input.amount ?? lockedAmount);
      const { error: payErr } = await admin.from("payroll_payments").insert({
        payable_id: payableId,
        amount,
        method: input.method ?? null,
        notes: input.notes ?? null,
        paid_at: paidAt,
      });
      if (payErr) throw new Error(payErr.message);
      await applyPayablePaidStamp(admin, payableId, paidAt);
      results.push({ id, kind: "shift", payable_id: payableId });
    } catch (e) {
      results.push({ id, kind: "shift", error: e instanceof Error ? e.message : "Failed" });
    }
  }

  return { ok: true as const, results };
}

export async function markTimeClockUnpaid(
  admin: Admin,
  input: {
    eventStaffIds?: string[];
    staffShiftIds?: string[];
    reason: string;
    editorEmployeeId: string;
    tokenName?: string | null;
  },
) {
  if (!input.reason.trim()) throw new Error("A reason is required to unmark paid.");
  const reason = auditReason(input.tokenName, input.reason);
  const results: { id: string; kind: string; voided?: number; error?: string }[] = [];
  for (const id of input.eventStaffIds ?? []) {
    try {
      const { data: row } = await admin
        .from("event_staff")
        .select("id, timesheet_status, timesheet_payable_id")
        .eq("id", id)
        .maybeSingle();
      if (!row) throw new Error("Assignment not found.");
      if (row.timesheet_status !== "paid") throw new Error("Not paid.");
      let voided = 0;
      const payableId = row.timesheet_payable_id as string | null;
      if (payableId) {
        const voidResult = await voidActivePayrollPayments(admin, payableId, {
          reason,
          editorEmployeeId: input.editorEmployeeId,
        });
        voided = voidResult.voided;
      }
      const { error } = await admin
        .from("event_staff")
        .update({
          timesheet_status: "locked",
          paid_at: null,
        })
        .eq("id", id);
      if (error) throw new Error(error.message);
      await admin.from("time_punch_edits").insert({
        punch_id: null,
        event_staff_id: id,
        action: "update",
        before_row: { timesheet_status: "paid" },
        after_row: { timesheet_status: "locked", unmark_paid_reason: reason, payments_voided: voided },
        reason,
        edited_by: input.editorEmployeeId,
      });
      results.push({ id, kind: "event", voided });
    } catch (e) {
      results.push({ id, kind: "event", error: e instanceof Error ? e.message : "Failed" });
    }
  }
  for (const id of input.staffShiftIds ?? []) {
    try {
      const { data: row } = await admin
        .from("staff_shifts")
        .select("id, status, payable_id")
        .eq("id", id)
        .maybeSingle();
      if (!row) throw new Error("Shift not found.");
      if (row.status !== "paid") throw new Error("Not paid.");
      let voided = 0;
      const payableId = row.payable_id as string | null;
      if (payableId) {
        const voidResult = await voidActivePayrollPayments(admin, payableId, {
          reason,
          editorEmployeeId: input.editorEmployeeId,
        });
        voided = voidResult.voided;
      }
      const now = new Date().toISOString();
      const { error } = await admin
        .from("staff_shifts")
        .update({ status: "locked", paid_at: null, updated_at: now })
        .eq("id", id);
      if (error) throw new Error(error.message);
      await admin.from("time_punch_edits").insert({
        punch_id: null,
        event_staff_id: null,
        staff_shift_id: id,
        action: "update",
        before_row: { status: "paid" },
        after_row: { status: "locked", unmark_paid_reason: reason, payments_voided: voided },
        reason,
        edited_by: input.editorEmployeeId,
      });
      results.push({ id, kind: "shift", voided });
    } catch (e) {
      results.push({ id, kind: "shift", error: e instanceof Error ? e.message : "Failed" });
    }
  }
  return { results };
}
