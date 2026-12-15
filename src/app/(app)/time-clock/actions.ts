"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getMe, requireModule } from "@/lib/auth";
import { requireOffice } from "@/lib/fieldStaff";
import { resolveEventSource } from "@/lib/eventSource";
import {
  buildDayShiftHandoffPunches,
  findOpenPunch,
  nyToday,
  openPunchInAt,
  pickClockInAssignment,
  refuseSecondOpenClockIn,
  type StaffHomeAssignment,
} from "@/lib/staffHome";
import {
  canPunchWithoutLocation,
  distanceMeters,
  nextPunchType,
  type TimeClockSettingsLite,
} from "@/lib/timeClock";
import { loadOwnPunches } from "@/lib/loadOwnPunches";
import {
  adminAddPunch,
  adminCloseOpenPunch as opsCloseOpenPunch,
  adminDeletePunch,
  adminEditPunch,
  adminRecomputeDaySplit,
  approveTimesheets,
  unapproveTimesheets,
} from "@/lib/timeClockOps";

function clean(v: FormDataEntryValue | null): string | null {
  const s = (v ?? "").toString().trim();
  return s === "" ? null : s;
}
function numOrNull(v: FormDataEntryValue | null): number | null {
  const s = (v ?? "").toString().trim();
  if (!s) return null;
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

async function loadSettings(supabase: Awaited<ReturnType<typeof createClient>>): Promise<TimeClockSettingsLite | null> {
  const { data } = await supabase.from("time_clock_settings").select("*").eq("id", true).maybeSingle();
  return (data as TimeClockSettingsLite | null) ?? null;
}

async function employeeIdForUser(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string
): Promise<string | null> {
  const me = await getMe(supabase);
  if (me?.employeeId) return me.employeeId;
  const { data } = await supabase.from("employees").select("id").eq("auth_user_id", userId).maybeSingle();
  return (data?.id as string | null) ?? null;
}

async function featCheckInEnabled(supabase: Awaited<ReturnType<typeof createClient>>): Promise<boolean> {
  const { data } = await supabase.from("staff_settings").select("feat_check_in_out").eq("id", true).maybeSingle();
  if (!data) return true;
  return data.feat_check_in_out !== false;
}

type Loc = {
  lat: number | null;
  lng: number | null;
  accuracy_m: number | null;
  location_missing: boolean;
};

function locFromForm(formData: FormData): Loc {
  const lat = numOrNull(formData.get("lat"));
  const lng = numOrNull(formData.get("lng"));
  const accuracy_m = numOrNull(formData.get("accuracy_m"));
  const missing = formData.get("location_missing") === "1" || formData.get("location_missing") === "true";
  if (lat == null || lng == null) return { lat: null, lng: null, accuracy_m: null, location_missing: true };
  return { lat, lng, accuracy_m, location_missing: missing };
}

async function venueCoords(
  supabase: Awaited<ReturnType<typeof createClient>>,
  eventId: string
): Promise<{ lat: number | null; lng: number | null }> {
  const { data: ev } = await supabase.from("events").select("venue_id").eq("id", eventId).maybeSingle();
  if (!ev?.venue_id) return { lat: null, lng: null };
  const { data: v } = await supabase.from("venues").select("lat, lng").eq("id", ev.venue_id).maybeSingle();
  return { lat: v?.lat != null ? Number(v.lat) : null, lng: v?.lng != null ? Number(v.lng) : null };
}

function revalidateStaff(eventId: string) {
  revalidatePath("/");
  revalidatePath(`/events/${eventId}`);
  revalidatePath("/payroll");
}

type SelfPunchResult = {
  punchType: "in" | "out";
  clockedOutAt?: string;
  durationMs?: number;
};

type AssignmentRow = {
  id: string;
  role: string | null;
  start_time: string | null;
  end_time: string | null;
  timesheet_status: string | null;
  event_id: string;
  event: {
    id: string;
    name: string | null;
    event_date: string | null;
    setup_time: string | null;
    start_time: string | null;
    end_time: string | null;
    archived_at: string | null;
  } | null;
};

function rowToAssignment(r: AssignmentRow): StaffHomeAssignment | null {
  if (!r.event?.event_date || r.event.archived_at) return null;
  return {
    eventStaffId: r.id,
    eventId: r.event.id,
    eventDate: r.event.event_date,
    role: r.role,
    assignStart: r.start_time,
    assignEnd: r.end_time,
    eventSetup: r.event.setup_time,
    eventStart: r.event.start_time,
    eventEnd: r.event.end_time,
    eventName: r.event.name,
    timesheetStatus: r.timesheet_status,
  };
}

async function loadEmployeeAssignments(
  supabase: Awaited<ReturnType<typeof createClient>>,
  empId: string,
  fieldStaff: boolean,
): Promise<StaffHomeAssignment[]> {
  const src = await resolveEventSource(supabase, fieldStaff);
  const { data } = await supabase
    .from(src.eventStaff)
    .select(
      `id, role, start_time, end_time, timesheet_status, event_id,
       event:${src.events}(id, name, event_date, setup_time, start_time, end_time, archived_at)`,
    )
    .eq("employee_id", empId);
  return ((data ?? []) as unknown as AssignmentRow[])
    .map(rowToAssignment)
    .filter((a): a is StaffHomeAssignment => a != null);
}

/** Today's assignments for clock-in attach. */
async function loadTodayAssignmentsForEmployee(
  supabase: Awaited<ReturnType<typeof createClient>>,
  empId: string,
  fieldStaff: boolean,
  today: string,
): Promise<StaffHomeAssignment[]> {
  return (await loadEmployeeAssignments(supabase, empId, fieldStaff)).filter((a) => a.eventDate === today);
}

/** One assignment by id (any date) — used so overnight open punches keep real event times. */
async function loadAssignmentById(
  supabase: Awaited<ReturnType<typeof createClient>>,
  empId: string,
  fieldStaff: boolean,
  eventStaffId: string,
): Promise<StaffHomeAssignment | null> {
  const src = await resolveEventSource(supabase, fieldStaff);
  const { data } = await supabase
    .from(src.eventStaff)
    .select(
      `id, role, start_time, end_time, timesheet_status, event_id, employee_id,
       event:${src.events}(id, name, event_date, setup_time, start_time, end_time, archived_at)`,
    )
    .eq("id", eventStaffId)
    .maybeSingle();
  if (!data || (data as { employee_id?: string }).employee_id !== empId) return null;
  return rowToAssignment(data as unknown as AssignmentRow);
}

/** Soft-delete punches written in a failed clock-out attempt (service role; no migration). */
async function undoHandoffInserts(ids: string[]) {
  if (ids.length === 0) return;
  const admin = createAdminClient();
  await admin
    .from("time_punches")
    .update({ deleted_at: new Date().toISOString() })
    .in("id", ids)
    .is("deleted_at", null);
}

/**
 * Staff self-service punch (in or out). Captures GPS when provided.
 * Day-shift rules: refuse a second open Clock in; on Clock out, fill multi-event
 * handoff punches via the service role (backdated setup/start times) because
 * field-staff INSERT always stamps punched_at := now().
 */
export async function selfPunch(eventStaffId: string, formData: FormData): Promise<SelfPunchResult> {
  // Log in as uses the real employee session; a punch would write as them.
  const { assertNotImpersonating } = await import("@/lib/impersonationServer");
  await assertNotImpersonating();

  await requireModule("events", "view", { mode: "throw" });
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in.");

  if (!(await featCheckInEnabled(supabase))) throw new Error("Check in/out is turned off.");
  const settings = await loadSettings(supabase);
  if (settings && settings.enabled === false) throw new Error("Time clock is turned off.");

  const me = await getMe(supabase);
  const empId = me?.employeeId ?? (await employeeIdForUser(supabase, user.id));
  if (!empId) throw new Error("Not authorized.");

  const dayShift = formData.get("day_shift") === "1" || formData.get("day_shift") === "true";
  const today = nyToday();

  const punches = await loadOwnPunches(supabase, empId);
  const openRef = findOpenPunch(punches);

  let targetId = eventStaffId;
  let punchType: "in" | "out" = openRef ? "out" : "in";
  let openStaffShiftId: string | null = null;

  if (openRef?.kind === "event") {
    // Always close the open punch, even if the UI passed a different assignment.
    targetId = openRef.eventStaffId;
    punchType = "out";
  } else if (openRef?.kind === "shift") {
    openStaffShiftId = openRef.staffShiftId;
    punchType = "out";
  } else if (dayShift) {
    const todayAssignments = await loadTodayAssignmentsForEmployee(
      supabase,
      empId,
      !!me?.fieldStaff,
      today,
    );
    const pick = pickClockInAssignment(todayAssignments);
    if (pick) targetId = pick.eventStaffId;
    punchType = "in";
  } else {
    const forTarget = punches.filter((p) => p.event_staff_id === targetId);
    punchType = nextPunchType(forTarget);
  }

  if (punchType === "in") {
    const refuse = refuseSecondOpenClockIn(punches);
    if (refuse) throw new Error(refuse);
  }

  const loc = locFromForm(formData);
  if (loc.location_missing && !canPunchWithoutLocation(settings)) {
    throw new Error("Location is required to punch. Enable location and try again.");
  }

  const clientPunchedAt = clean(formData.get("punched_at")) ?? new Date().toISOString();
  // Field-staff INSERT trigger stamps now(); keep this for duration math / handoff window.
  const realPunchAt = new Date().toISOString();

  // ── Clock out a general staff_shift (no event handoff) ──
  if (punchType === "out" && openStaffShiftId) {
    const { data: shift } = await supabase
      .from("staff_shifts")
      .select("id, employee_id, status")
      .eq("id", openStaffShiftId)
      .maybeSingle();
    if (!shift || shift.employee_id !== empId) throw new Error("Not authorized.");
    if (shift.status === "approved" || shift.status === "locked" || shift.status === "paid") {
      throw new Error("This timesheet is locked. Ask an admin to unlock it.");
    }
    const realInAt =
      openPunchInAt(punches, { kind: "shift", staffShiftId: openStaffShiftId }) ?? realPunchAt;
    const { error } = await supabase.from("time_punches").insert({
      event_staff_id: null,
      event_id: null,
      staff_shift_id: openStaffShiftId,
      employee_id: empId,
      punch_type: "out",
      punched_at: clientPunchedAt,
      lat: loc.lat,
      lng: loc.lng,
      accuracy_m: loc.accuracy_m,
      venue_lat: null,
      venue_lng: null,
      distance_m: null,
      location_missing: loc.location_missing,
      source: "self",
      created_by: empId,
    });
    if (error) throw new Error(error.message);
    revalidatePath("/");
    revalidatePath("/my/hours");
    revalidatePath("/staff");
    return {
      punchType: "out",
      clockedOutAt: realPunchAt,
      durationMs: Math.max(0, new Date(realPunchAt).getTime() - new Date(realInAt).getTime()),
    };
  }

  const { data: row } = await supabase
    .from("event_staff")
    .select("id, employee_id, event_id, timesheet_status")
    .eq("id", targetId)
    .maybeSingle();
  if (!row || row.employee_id !== empId) throw new Error("Not authorized.");
  if (row.timesheet_status === "approved" || row.timesheet_status === "locked" || row.timesheet_status === "paid") {
    throw new Error("This timesheet is locked. Ask an admin to unlock it.");
  }

  const venue = await venueCoords(supabase, row.event_id as string);
  const capture = settings?.capture_distance !== false;
  const distance_m =
    capture && !loc.location_missing ? distanceMeters(loc.lat, loc.lng, venue.lat, venue.lng) : null;

  // ── Clock out with multi-event handoff ──
  if (punchType === "out") {
    const realInAt = openPunchInAt(punches, targetId) ?? realPunchAt;
    const fieldStaff = !!me?.fieldStaff;
    const openAssignment =
      (await loadAssignmentById(supabase, empId, fieldStaff, targetId)) ??
      ({
        eventStaffId: targetId,
        eventId: row.event_id as string,
        eventDate: today,
        role: null,
        assignStart: null,
        assignEnd: null,
        eventSetup: null,
        eventStart: null,
        eventEnd: null,
        eventName: null,
        timesheetStatus: row.timesheet_status as string | null,
      } satisfies StaffHomeAssignment);

    // Candidates: open assignment's same-day peers + today's assignments (overnight → today).
    const allMine = await loadEmployeeAssignments(supabase, empId, fieldStaff);
    const chainCandidates = allMine.filter(
      (a) =>
        a.eventStaffId === openAssignment.eventStaffId ||
        a.eventDate === openAssignment.eventDate ||
        a.eventDate === today,
    );

    const { handoffs, finalOutAssignment } = buildDayShiftHandoffPunches({
      employeeId: empId,
      openAssignment,
      chainCandidates,
      realInAt,
      realOutAt: realPunchAt,
    });

    // Lock check on every assignment we will touch.
    const touchIds = new Set<string>([finalOutAssignment.eventStaffId, ...handoffs.map((h) => h.eventStaffId)]);
    for (const id of touchIds) {
      const a = chainCandidates.find((x) => x.eventStaffId === id);
      const status = a?.timesheetStatus ?? (id === targetId ? row.timesheet_status : null);
      if (status === "approved" || status === "locked" || status === "paid") {
        throw new Error("This timesheet is locked. Ask an admin to unlock it.");
      }
    }

    // Handoffs need service role (backdated punched_at). If the staff-session Out
    // fails afterward, soft-delete those inserts so a retry is safe. No shared
    // transaction exists across clients without a new RPC/migration.
    const handoffIds: string[] = [];
    try {
      if (handoffs.length > 0) {
        const admin = createAdminClient();
        for (const h of handoffs) {
          const { data: inserted, error: hErr } = await admin
            .from("time_punches")
            .insert({
              event_staff_id: h.eventStaffId,
              employee_id: empId,
              event_id: h.eventId,
              punch_type: h.punchType,
              punched_at: h.punchedAt,
              lat: null,
              lng: null,
              accuracy_m: null,
              venue_lat: null,
              venue_lng: null,
              distance_m: null,
              location_missing: true,
              source: "backfill",
              note: h.note,
              created_by: empId,
            })
            .select("id")
            .maybeSingle();
          if (hErr) throw new Error(hErr.message);
          if (inserted?.id) handoffIds.push(inserted.id as string);
        }
      }

      // Real Clock out on the last assignment in the chain (staff session → source self, stamped now).
      const finalId = finalOutAssignment.eventStaffId;
      const finalEventId = finalOutAssignment.eventId;
      const finalVenue =
        finalId === targetId ? venue : await venueCoords(supabase, finalEventId);
      const finalDistance =
        capture && !loc.location_missing
          ? distanceMeters(loc.lat, loc.lng, finalVenue.lat, finalVenue.lng)
          : null;

      const { error } = await supabase.from("time_punches").insert({
        event_staff_id: finalId,
        employee_id: empId,
        event_id: finalEventId,
        punch_type: "out",
        punched_at: clientPunchedAt,
        lat: loc.lat,
        lng: loc.lng,
        accuracy_m: loc.accuracy_m,
        venue_lat: finalVenue.lat,
        venue_lng: finalVenue.lng,
        distance_m: finalDistance != null ? Math.round(finalDistance * 100) / 100 : null,
        location_missing: loc.location_missing,
        source: "self",
        created_by: empId,
      });
      if (error) throw new Error(error.message);

      for (const eid of new Set([finalEventId, row.event_id as string, ...handoffs.map((h) => h.eventId)])) {
        revalidateStaff(eid);
      }

      return {
        punchType: "out",
        clockedOutAt: realPunchAt,
        durationMs: Math.max(0, new Date(realPunchAt).getTime() - new Date(realInAt).getTime()),
      };
    } catch (err) {
      await undoHandoffInserts(handoffIds).catch(() => {
        /* best-effort undo; surface the original punch error */
      });
      throw err;
    }
  }

  // ── Clock in ──
  const { error } = await supabase.from("time_punches").insert({
    event_staff_id: targetId,
    employee_id: empId,
    event_id: row.event_id,
    punch_type: "in",
    punched_at: clientPunchedAt,
    lat: loc.lat,
    lng: loc.lng,
    accuracy_m: loc.accuracy_m,
    venue_lat: venue.lat,
    venue_lng: venue.lng,
    distance_m: distance_m != null ? Math.round(distance_m * 100) / 100 : null,
    location_missing: loc.location_missing,
    source: "self",
    created_by: empId,
  });
  if (error) throw new Error(error.message);
  revalidateStaff(row.event_id as string);
  return { punchType: "in" };
}

/**
 * Clock in for a general (non-event) shift: create staff_shifts row, then punch In.
 * Only one open Clock in per person across events and general shifts.
 */
export async function selfPunchGeneralShift(formData: FormData): Promise<SelfPunchResult> {
  const { assertNotImpersonating } = await import("@/lib/impersonationServer");
  await assertNotImpersonating();

  await requireModule("events", "view", { mode: "throw" });
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in.");

  if (!(await featCheckInEnabled(supabase))) throw new Error("Check in/out is turned off.");
  const settings = await loadSettings(supabase);
  if (settings && settings.enabled === false) throw new Error("Time clock is turned off.");

  const me = await getMe(supabase);
  const empId = me?.employeeId ?? (await employeeIdForUser(supabase, user.id));
  if (!empId) throw new Error("Not authorized.");

  const workTypeId = clean(formData.get("work_type_id"));
  if (!workTypeId) throw new Error("Pick what you are working on.");
  const note = clean(formData.get("note"));

  const { data: wt, error: wtErr } = await supabase
    .from("work_types")
    .select("id, active")
    .eq("id", workTypeId)
    .maybeSingle();
  if (wtErr) throw new Error(wtErr.message);
  if (!wt || wt.active === false) throw new Error("That work type is not available.");

  const punches = await loadOwnPunches(supabase, empId);
  const refuse = refuseSecondOpenClockIn(punches);
  if (refuse) throw new Error(refuse);

  const loc = locFromForm(formData);
  if (loc.location_missing && !canPunchWithoutLocation(settings)) {
    throw new Error("Location is required to punch. Enable location and try again.");
  }

  // Snapshot hourly rate at clock-in (same source payroll uses for general shifts).
  const { data: emp } = await supabase
    .from("employees")
    .select("hourly_rate")
    .eq("id", empId)
    .maybeSingle();
  const rate = Number(emp?.hourly_rate) || 0;

  const { data: shift, error: shiftErr } = await supabase
    .from("staff_shifts")
    .insert({
      employee_id: empId,
      work_type_id: workTypeId,
      note,
      status: "open",
      timesheet_rate: rate > 0 ? rate : null,
    })
    .select("id")
    .single();
  if (shiftErr) throw new Error(shiftErr.message);

  const clientPunchedAt = clean(formData.get("punched_at")) ?? new Date().toISOString();
  const { error } = await supabase.from("time_punches").insert({
    event_staff_id: null,
    event_id: null,
    staff_shift_id: shift.id,
    employee_id: empId,
    punch_type: "in",
    punched_at: clientPunchedAt,
    lat: loc.lat,
    lng: loc.lng,
    accuracy_m: loc.accuracy_m,
    venue_lat: null,
    venue_lng: null,
    distance_m: null,
    location_missing: loc.location_missing,
    source: "self",
    created_by: empId,
  });
  if (error) {
    // Field staff cannot delete shifts (RLS); service role cleans the empty row.
    try {
      const admin = createAdminClient();
      await admin.from("staff_shifts").delete().eq("id", shift.id).eq("status", "open");
    } catch {
      /* best-effort */
    }
    throw new Error(error.message);
  }

  revalidatePath("/");
  revalidatePath("/my/hours");
  revalidatePath("/staff");
  return { punchType: "in" };
}

function revalidateShiftPaths() {
  revalidatePath("/");
  revalidatePath("/my/hours");
  revalidatePath("/payroll");
  revalidatePath("/staff");
  revalidatePath("/time-clock");
}

async function officeEditor() {
  await requireModule("payroll", "edit", { mode: "throw" });
  const supabase = await createClient();
  requireOffice(await getMe(supabase));
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in.");
  const editorId = await employeeIdForUser(supabase, user.id);
  if (!editorId) throw new Error("Your login is not linked to an employee profile.");
  return { supabase, editorId };
}

async function requireAdminReason(supabase: Awaited<ReturnType<typeof createClient>>, reason: string | null) {
  const settings = await loadSettings(supabase);
  if ((settings?.admin_edit_requires_reason !== false) && !reason) {
    throw new Error("A reason is required for punch edits.");
  }
}

/** Admin insert/update/soft-delete a punch (event assignment OR general staff_shift).
    Reason required. Audited. Field staff cannot call this (office-only gate). */
export async function adminUpsertPunch(formData: FormData) {
  const { supabase, editorId } = await officeEditor();
  const reason = clean(formData.get("reason"));
  await requireAdminReason(supabase, reason);

  const action = clean(formData.get("action")) ?? "insert";
  const punchId = clean(formData.get("punch_id"));
  const eventStaffId = clean(formData.get("event_staff_id"));
  const staffShiftId = clean(formData.get("staff_shift_id"));
  const loc = locFromForm(formData);

  if (action === "delete") {
    await adminDeletePunch(supabase, {
      punchId,
      reason: reason ?? "deleted",
      editorEmployeeId: editorId,
    });
    revalidateShiftPaths();
    return;
  }

  if (action === "update") {
    await adminEditPunch(supabase, {
      punchId,
      reason: reason ?? "updated",
      editorEmployeeId: editorId,
      punchType: clean(formData.get("punch_type")),
      punchedAt: clean(formData.get("punched_at")),
      eventStaffId,
      staffShiftId,
      lat: loc.lat,
      lng: loc.lng,
      accuracyM: loc.accuracy_m,
      locationMissing: loc.location_missing,
      note: clean(formData.get("note")),
    });
    revalidateShiftPaths();
    return;
  }

  await adminAddPunch(supabase, {
    reason: reason ?? "added",
    editorEmployeeId: editorId,
    eventStaffId,
    staffShiftId,
    punchType: clean(formData.get("punch_type")) ?? "in",
    punchedAt: clean(formData.get("punched_at")),
    lat: loc.lat,
    lng: loc.lng,
    accuracyM: loc.accuracy_m,
    locationMissing: loc.location_missing,
    note: clean(formData.get("note")),
  });
  revalidateShiftPaths();
}

/**
 * Close an open punch (admin Clock out). Reason required. Uses the same
 * multi-event handoff fill as staff self-punch when closing an event assignment.
 */
export async function adminCloseOpenPunch(formData: FormData) {
  const { supabase, editorId } = await officeEditor();
  const reason = clean(formData.get("reason"));
  await requireAdminReason(supabase, reason);
  const employeeId = clean(formData.get("employee_id"));
  if (!employeeId) throw new Error("Missing employee.");
  await opsCloseOpenPunch(supabase, {
    employeeId,
    punchedAt: clean(formData.get("punched_at")),
    reason: reason ?? "admin close",
    editorEmployeeId: editorId,
  });
  revalidateShiftPaths();
}

/**
 * After an admin edits a day's real clock-in/out window, soft-delete prior
 * backfill handoffs and rewrite them with buildDayShiftHandoffPunches.
 */
export async function adminRecomputeDayHandoffs(formData: FormData) {
  const { supabase, editorId } = await officeEditor();
  const reason = clean(formData.get("reason"));
  await requireAdminReason(supabase, reason);
  const employeeId = clean(formData.get("employee_id"));
  const openEventStaffId = clean(formData.get("open_event_staff_id"));
  const realInAt = clean(formData.get("real_in_at"));
  const realOutAt = clean(formData.get("real_out_at"));
  if (!employeeId || !openEventStaffId || !realInAt || !realOutAt) {
    throw new Error("Missing employee, open assignment, or in/out times.");
  }
  await adminRecomputeDaySplit(supabase, {
    employeeId,
    openEventStaffId,
    realInAt,
    realOutAt,
    reason: reason ?? "recompute handoffs",
    editorEmployeeId: editorId,
  });
  revalidateShiftPaths();
}

/**
 * Office path: apply a timesheet change request to a general staff_shift by
 * replacing only the requested punch side(s). Unlocks approved/locked first so
 * sync recomputes hours. Field staff cannot call this.
 */
export async function applyStaffShiftTimesheetFix(input: {
  staffShiftId: string;
  requestedCheckIn: string | null;
  requestedCheckOut: string | null;
  reason: string;
}) {
  await requireModule("payroll", "edit", { mode: "throw" });
  const supabase = await createClient();
  requireOffice(await getMe(supabase));
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in.");
  const editorId = await employeeIdForUser(supabase, user.id);
  if (!editorId) throw new Error("Your login is not linked to an employee profile.");

  const { staffShiftId, requestedCheckIn, requestedCheckOut, reason } = input;
  if (!requestedCheckIn && !requestedCheckOut) {
    throw new Error("No times to apply.");
  }

  // User-session client so SQL authz sees the office login (not service_role).
  // Editor identity is taken inside the RPC from xos_current_employee_id().
  const { error } = await supabase.rpc("xos_apply_staff_shift_timesheet_fix", {
    p_staff_shift_id: staffShiftId,
    p_requested_check_in: requestedCheckIn,
    p_requested_check_out: requestedCheckOut,
    p_reason: reason,
  });
  if (error) throw new Error(error.message);

  revalidateShiftPaths();
}

function throwFirstOpError(results: { error?: string }[]) {
  const err = results.find((r) => r.error)?.error;
  if (err) throw new Error(err);
}

/** Approve + lock an hourly timesheet (required before payroll generate). */
export async function approveTimesheet(eventStaffId: string) {
  const { supabase, editorId } = await officeEditor();
  const { results } = await approveTimesheets(supabase, {
    eventStaffIds: [eventStaffId],
    staffShiftIds: [],
    editorEmployeeId: editorId,
  });
  throwFirstOpError(results);
  revalidateShiftPaths();
}

/** Approve + lock a general staff_shift (warehouse/errands) before payroll. */
export async function approveStaffShift(staffShiftId: string) {
  const { supabase, editorId } = await officeEditor();
  const { results } = await approveTimesheets(supabase, {
    eventStaffIds: [],
    staffShiftIds: [staffShiftId],
    editorEmployeeId: editorId,
  });
  throwFirstOpError(results);
  revalidateShiftPaths();
}

export async function unlockStaffShift(staffShiftId: string, formData?: FormData) {
  const { supabase, editorId } = await officeEditor();
  const reason = clean(formData?.get("reason") ?? null);
  if (!reason) throw new Error("A reason is required to unlock.");
  const { results } = await unapproveTimesheets(supabase, {
    eventStaffIds: [],
    staffShiftIds: [staffShiftId],
    reason,
    editorEmployeeId: editorId,
  });
  throwFirstOpError(results);
  revalidateShiftPaths();
}

export async function unlockTimesheet(eventStaffId: string, formData?: FormData) {
  const { supabase, editorId } = await officeEditor();
  const reason = clean(formData?.get("reason") ?? null);
  if (!reason) throw new Error("A reason is required to unlock.");
  const { results } = await unapproveTimesheets(supabase, {
    eventStaffIds: [eventStaffId],
    staffShiftIds: [],
    reason,
    editorEmployeeId: editorId,
  });
  throwFirstOpError(results);
  revalidateShiftPaths();
}
