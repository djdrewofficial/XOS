"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getMe, requireModule } from "@/lib/auth";
import { requireOffice } from "@/lib/fieldStaff";
import { eventSource } from "@/lib/eventSource";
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
  effectiveHourlyRate,
  hourlyAmount,
  nextPunchType,
  payableHoursFromPunches,
  type TimeClockSettingsLite,
} from "@/lib/timeClock";
import { loadOwnPunches } from "@/lib/loadOwnPunches";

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
  const src = eventSource(fieldStaff);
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
  const src = eventSource(fieldStaff);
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

async function unlockEventStaffOnPunchEdit(
  supabase: Awaited<ReturnType<typeof createClient>>,
  eventStaffId: string | null | undefined,
) {
  if (!eventStaffId) return;
  await supabase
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

async function unlockStaffShiftOnPunchEdit(
  supabase: Awaited<ReturnType<typeof createClient>>,
  staffShiftId: string | null | undefined,
) {
  if (!staffShiftId) return;
  const now = new Date().toISOString();
  await supabase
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

function revalidateShiftPaths() {
  revalidatePath("/");
  revalidatePath("/my/hours");
  revalidatePath("/payroll");
  revalidatePath("/staff");
}

/** Admin insert/update/soft-delete a punch (event assignment OR general staff_shift).
    Reason required. Audited. Field staff cannot call this (office-only gate). */
export async function adminUpsertPunch(formData: FormData) {
  await requireModule("payroll", "edit", { mode: "throw" });
  const supabase = await createClient();
  requireOffice(await getMe(supabase));
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in.");
  const editorId = await employeeIdForUser(supabase, user.id);
  if (!editorId) throw new Error("Your login is not linked to an employee profile.");

  const settings = await loadSettings(supabase);
  const reason = clean(formData.get("reason"));
  if ((settings?.admin_edit_requires_reason !== false) && !reason) {
    throw new Error("A reason is required for punch edits.");
  }

  const action = clean(formData.get("action")) ?? "insert";
  const punchId = clean(formData.get("punch_id"));
  const eventStaffId = clean(formData.get("event_staff_id"));
  const staffShiftId = clean(formData.get("staff_shift_id"));

  if (action === "delete") {
    if (!punchId) throw new Error("Missing punch.");
    const { data: before } = await supabase.from("time_punches").select("*").eq("id", punchId).maybeSingle();
    if (!before) throw new Error("Punch not found.");
    if (before.deleted_at) throw new Error("Punch already deleted.");
    // RPC sets edit reason and soft-deletes in one tx; audit trigger writes time_punch_edits.
    const { error } = await supabase.rpc("xos_time_punch_admin_soft_delete", {
      p_id: punchId,
      p_reason: reason ?? "deleted",
    });
    if (error) throw new Error(error.message);
    await unlockEventStaffOnPunchEdit(supabase, before.event_staff_id as string | null);
    await unlockStaffShiftOnPunchEdit(supabase, before.staff_shift_id as string | null);
    if (before.event_id) revalidateStaff(before.event_id as string);
    else revalidateShiftPaths();
    revalidatePath("/time-clock");
    return;
  }

  if (action === "update") {
    if (!punchId) throw new Error("Missing punch.");
    const { data: before } = await supabase.from("time_punches").select("*").eq("id", punchId).maybeSingle();
    if (!before || before.deleted_at) throw new Error("Punch not found.");
    const loc = locFromForm(formData);
    const punched_at = clean(formData.get("punched_at")) ?? before.punched_at;
    const punch_type = clean(formData.get("punch_type")) ?? before.punch_type;
    const reassignEventStaffId = clean(formData.get("event_staff_id"));
    const reassignStaffShiftId = clean(formData.get("staff_shift_id"));
    const targetEventId =
      reassignEventStaffId && reassignEventStaffId !== before.event_staff_id
        ? (
            await supabase
              .from("event_staff")
              .select("event_id")
              .eq("id", reassignEventStaffId)
              .maybeSingle()
          ).data?.event_id as string | null
        : (before.event_id as string | null);
    const venue = targetEventId
      ? await venueCoords(supabase, targetEventId)
      : { lat: null as number | null, lng: null as number | null };
    const distance_m =
      !loc.location_missing ? distanceMeters(loc.lat, loc.lng, venue.lat ?? before.venue_lat, venue.lng ?? before.venue_lng) : null;
    const patch: Record<string, unknown> = {
      punch_type,
      punched_at,
      lat: loc.location_missing ? null : loc.lat,
      lng: loc.location_missing ? null : loc.lng,
      accuracy_m: loc.accuracy_m,
      venue_lat: venue.lat ?? before.venue_lat,
      venue_lng: venue.lng ?? before.venue_lng,
      distance_m: distance_m != null ? Math.round(distance_m * 100) / 100 : null,
      location_missing: loc.location_missing,
      note: clean(formData.get("note")),
      source: "admin",
    };
    if (reassignEventStaffId) patch.event_staff_id = reassignEventStaffId;
    if (reassignStaffShiftId) patch.staff_shift_id = reassignStaffShiftId;
    // RPC sets edit reason and updates in one tx; audit trigger writes time_punch_edits.
    // 00253 extends the RPC to accept event_staff_id / staff_shift_id reassignment.
    const { error } = await supabase.rpc("xos_time_punch_admin_update", {
      p_id: punchId,
      p_patch: patch,
      p_reason: reason ?? "updated",
    });
    if (error) throw new Error(error.message);
    await unlockEventStaffOnPunchEdit(supabase, before.event_staff_id as string | null);
    await unlockStaffShiftOnPunchEdit(supabase, before.staff_shift_id as string | null);
    if (reassignEventStaffId) await unlockEventStaffOnPunchEdit(supabase, reassignEventStaffId);
    if (reassignStaffShiftId) await unlockStaffShiftOnPunchEdit(supabase, reassignStaffShiftId);
    const eventIds = [before.event_id as string | null, targetEventId].filter(Boolean) as string[];
    for (const eid of new Set(eventIds)) revalidateStaff(eid);
    if (!eventIds.length) revalidateShiftPaths();
    revalidatePath("/time-clock");
    return;
  }

  // insert — event assignment OR general staff_shift
  if (staffShiftId) {
    const { data: shift } = await supabase
      .from("staff_shifts")
      .select("id, employee_id, status")
      .eq("id", staffShiftId)
      .maybeSingle();
    if (!shift) throw new Error("Shift not found.");
    if (shift.status === "paid") throw new Error("This shift was already paid.");
    const loc = locFromForm(formData);
    const punch_type = clean(formData.get("punch_type")) ?? "in";
    const punched_at = clean(formData.get("punched_at")) ?? new Date().toISOString();
    const { data: after, error } = await supabase
      .from("time_punches")
      .insert({
        staff_shift_id: staffShiftId,
        event_staff_id: null,
        event_id: null,
        employee_id: shift.employee_id,
        punch_type,
        punched_at,
        lat: loc.lat,
        lng: loc.lng,
        accuracy_m: loc.accuracy_m,
        venue_lat: null,
        venue_lng: null,
        distance_m: null,
        location_missing: loc.location_missing || loc.lat == null,
        source: "admin",
        note: clean(formData.get("note")),
        created_by: editorId,
      })
      .select("*")
      .maybeSingle();
    if (error) throw new Error(error.message);
    await supabase.from("time_punch_edits").insert({
      punch_id: after?.id ?? null,
      event_staff_id: null,
      staff_shift_id: staffShiftId,
      action: "insert",
      before_row: null,
      after_row: after,
      reason: reason ?? "added",
      edited_by: editorId,
    });
    await unlockStaffShiftOnPunchEdit(supabase, staffShiftId);
    revalidateShiftPaths();
    revalidatePath("/time-clock");
    return;
  }

  if (!eventStaffId) throw new Error("Missing assignment.");
  const { data: row } = await supabase
    .from("event_staff")
    .select("id, employee_id, event_id")
    .eq("id", eventStaffId)
    .maybeSingle();
  if (!row) throw new Error("Assignment not found.");
  const loc = locFromForm(formData);
  const punch_type = clean(formData.get("punch_type")) ?? "in";
  const punched_at = clean(formData.get("punched_at")) ?? new Date().toISOString();
  const venue = await venueCoords(supabase, row.event_id as string);
  const distance_m =
    !loc.location_missing ? distanceMeters(loc.lat, loc.lng, venue.lat, venue.lng) : null;
  const { data: after, error } = await supabase
    .from("time_punches")
    .insert({
      event_staff_id: eventStaffId,
      employee_id: row.employee_id,
      event_id: row.event_id,
      punch_type,
      punched_at,
      lat: loc.lat,
      lng: loc.lng,
      accuracy_m: loc.accuracy_m,
      venue_lat: venue.lat,
      venue_lng: venue.lng,
      distance_m: distance_m != null ? Math.round(distance_m * 100) / 100 : null,
      location_missing: loc.location_missing,
      source: "admin",
      note: clean(formData.get("note")),
      created_by: editorId,
    })
    .select("*")
    .maybeSingle();
  if (error) throw new Error(error.message);
  await supabase.from("time_punch_edits").insert({
    punch_id: after?.id ?? null,
    event_staff_id: eventStaffId,
    action: "insert",
    before_row: null,
    after_row: after,
    reason: reason ?? "added",
    edited_by: editorId,
  });
  await unlockEventStaffOnPunchEdit(supabase, eventStaffId);
  revalidateStaff(row.event_id as string);
  revalidatePath("/time-clock");
}

/**
 * Close an open punch (admin Clock out). Reason required. Uses the same
 * multi-event handoff fill as staff self-punch when closing an event assignment.
 */
export async function adminCloseOpenPunch(formData: FormData) {
  await requireModule("payroll", "edit", { mode: "throw" });
  const supabase = await createClient();
  requireOffice(await getMe(supabase));
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in.");
  const editorId = await employeeIdForUser(supabase, user.id);
  if (!editorId) throw new Error("Your login is not linked to an employee profile.");

  const settings = await loadSettings(supabase);
  const reason = clean(formData.get("reason"));
  if ((settings?.admin_edit_requires_reason !== false) && !reason) {
    throw new Error("A reason is required for punch edits.");
  }

  const employeeId = clean(formData.get("employee_id"));
  if (!employeeId) throw new Error("Missing employee.");
  const punched_at = clean(formData.get("punched_at")) ?? new Date().toISOString();

  const punches = await loadOwnPunches(supabase, employeeId);
  const openRef = findOpenPunch(punches);
  if (!openRef) throw new Error("No open punch to close.");

  if (openRef.kind === "shift") {
    const fd = new FormData();
    fd.set("action", "insert");
    fd.set("staff_shift_id", openRef.staffShiftId);
    fd.set("punch_type", "out");
    fd.set("punched_at", punched_at);
    fd.set("location_missing", "1");
    fd.set("reason", reason ?? "admin close");
    await adminUpsertPunch(fd);
    return;
  }

  // Event open punch — fill handoffs then write final Out (same math as selfPunch).
  const openAssignment = await loadAssignmentById(supabase, employeeId, false, openRef.eventStaffId);
  if (!openAssignment) throw new Error("Open assignment not found.");
  const realInAt = openPunchInAt(punches, openRef) ?? punched_at;
  const allMine = await loadEmployeeAssignments(supabase, employeeId, false);
  const today = nyToday();
  const chainCandidates = allMine.filter(
    (a) =>
      a.eventStaffId === openAssignment.eventStaffId ||
      a.eventDate === openAssignment.eventDate ||
      a.eventDate === today,
  );
  const { handoffs, finalOutAssignment } = buildDayShiftHandoffPunches({
    employeeId,
    openAssignment,
    chainCandidates,
    realInAt,
    realOutAt: punched_at,
  });

  const admin = createAdminClient();
  const handoffIds: string[] = [];
  try {
    for (const h of handoffs) {
      const { data: inserted, error: hErr } = await admin
        .from("time_punches")
        .insert({
          event_staff_id: h.eventStaffId,
          employee_id: employeeId,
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
          created_by: editorId,
        })
        .select("id")
        .maybeSingle();
      if (hErr) throw new Error(hErr.message);
      if (inserted?.id) {
        handoffIds.push(inserted.id as string);
        await supabase.from("time_punch_edits").insert({
          punch_id: inserted.id,
          event_staff_id: h.eventStaffId,
          action: "insert",
          before_row: null,
          after_row: inserted,
          reason: reason ?? "admin close handoff",
          edited_by: editorId,
        });
      }
    }

    const fd = new FormData();
    fd.set("action", "insert");
    fd.set("event_staff_id", finalOutAssignment.eventStaffId);
    fd.set("punch_type", "out");
    fd.set("punched_at", punched_at);
    fd.set("location_missing", "1");
    fd.set("reason", reason ?? "admin close");
    await adminUpsertPunch(fd);
  } catch (err) {
    await undoHandoffInserts(handoffIds).catch(() => {});
    throw err;
  }
}

/**
 * After an admin edits a day's real clock-in/out window, soft-delete prior
 * backfill handoffs and rewrite them with buildDayShiftHandoffPunches.
 */
export async function adminRecomputeDayHandoffs(formData: FormData) {
  await requireModule("payroll", "edit", { mode: "throw" });
  const supabase = await createClient();
  requireOffice(await getMe(supabase));
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in.");
  const editorId = await employeeIdForUser(supabase, user.id);
  if (!editorId) throw new Error("Your login is not linked to an employee profile.");

  const settings = await loadSettings(supabase);
  const reason = clean(formData.get("reason"));
  if ((settings?.admin_edit_requires_reason !== false) && !reason) {
    throw new Error("A reason is required for punch edits.");
  }

  const employeeId = clean(formData.get("employee_id"));
  const openEventStaffId = clean(formData.get("open_event_staff_id"));
  const realInAt = clean(formData.get("real_in_at"));
  const realOutAt = clean(formData.get("real_out_at"));
  if (!employeeId || !openEventStaffId || !realInAt || !realOutAt) {
    throw new Error("Missing employee, open assignment, or in/out times.");
  }

  const openAssignment = await loadAssignmentById(supabase, employeeId, false, openEventStaffId);
  if (!openAssignment) throw new Error("Open assignment not found.");

  const allMine = await loadEmployeeAssignments(supabase, employeeId, false);
  const chainCandidates = allMine.filter(
    (a) =>
      a.eventStaffId === openAssignment.eventStaffId ||
      a.eventDate === openAssignment.eventDate,
  );

  // Soft-delete existing auto handoffs on the day's assignments (keep real in/out).
  const dayIds = chainCandidates.map((a) => a.eventStaffId);
  if (dayIds.length) {
    const { data: priorHandoffCandidates } = await supabase
      .from("time_punches")
      .select("id, source, note, event_staff_id")
      .in("event_staff_id", dayIds)
      .eq("employee_id", employeeId)
      .is("deleted_at", null);
    for (const p of priorHandoffCandidates ?? []) {
      const isHandoff =
        p.source === "backfill" ||
        (typeof p.note === "string" && /day shift handoff/i.test(p.note));
      if (!isHandoff) continue;
      const { error } = await supabase.rpc("xos_time_punch_admin_soft_delete", {
        p_id: p.id,
        p_reason: reason ?? "recompute handoffs",
      });
      if (error) throw new Error(error.message);
    }
  }

  const { handoffs, finalOutAssignment } = buildDayShiftHandoffPunches({
    employeeId,
    openAssignment,
    chainCandidates,
    realInAt,
    realOutAt,
  });

  const admin = createAdminClient();
  for (const h of handoffs) {
    const { data: inserted, error } = await admin
      .from("time_punches")
      .insert({
        event_staff_id: h.eventStaffId,
        employee_id: employeeId,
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
        created_by: editorId,
      })
      .select("*")
      .maybeSingle();
    if (error) throw new Error(error.message);
    await supabase.from("time_punch_edits").insert({
      punch_id: inserted?.id ?? null,
      event_staff_id: h.eventStaffId,
      action: "insert",
      before_row: null,
      after_row: inserted,
      reason: reason ?? "recompute handoffs",
      edited_by: editorId,
    });
    await unlockEventStaffOnPunchEdit(supabase, h.eventStaffId);
  }

  // Ensure the real Out sits on the final assignment in the chain.
  const { data: outs } = await supabase
    .from("time_punches")
    .select("id, event_staff_id, punched_at, source, note")
    .eq("employee_id", employeeId)
    .eq("punch_type", "out")
    .is("deleted_at", null)
    .in(
      "event_staff_id",
      chainCandidates.map((a) => a.eventStaffId),
    );
  const realOut = (outs ?? [])
    .filter((p) => p.source !== "backfill" && !(typeof p.note === "string" && /day shift handoff/i.test(p.note ?? "")))
    .sort((a, b) => String(b.punched_at).localeCompare(String(a.punched_at)))[0];
  if (realOut && realOut.event_staff_id !== finalOutAssignment.eventStaffId) {
    const { error } = await supabase.rpc("xos_time_punch_admin_update", {
      p_id: realOut.id,
      p_patch: {
        event_staff_id: finalOutAssignment.eventStaffId,
        punched_at: realOutAt,
        source: "admin",
      },
      p_reason: reason ?? "recompute handoffs — move out",
    });
    if (error) throw new Error(error.message);
    await unlockEventStaffOnPunchEdit(supabase, realOut.event_staff_id as string);
    await unlockEventStaffOnPunchEdit(supabase, finalOutAssignment.eventStaffId);
  }

  for (const eid of new Set(chainCandidates.map((a) => a.eventId))) {
    revalidateStaff(eid);
  }
  revalidatePath("/time-clock");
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

/** Approve + lock an hourly timesheet (required before payroll generate). */
export async function approveTimesheet(eventStaffId: string) {
  await requireModule("payroll", "edit", { mode: "throw" });
  const supabase = await createClient();
  requireOffice(await getMe(supabase));
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in.");
  const editorId = await employeeIdForUser(supabase, user.id);

  const { data: row } = await supabase
    .from("event_staff")
    .select("id, event_id, pay_type, flat_wage, hourly_rate_override, timesheet_status, employee:employees!event_staff_employee_id_fkey(hourly_rate)")
    .eq("id", eventStaffId)
    .maybeSingle();
  if (!row) throw new Error("Assignment not found.");
  if ((row.pay_type ?? "flat") !== "hourly") throw new Error("Only hourly assignments need timesheet approval.");

  const { data: punches } = await supabase
    .from("time_punches")
    .select("punch_type, punched_at, deleted_at")
    .eq("event_staff_id", eventStaffId)
    .is("deleted_at", null);
  const settings = await loadSettings(supabase);
  const hours = payableHoursFromPunches((punches ?? []) as { punch_type: string; punched_at: string; deleted_at: string | null }[], settings, 0);
  const emp = row.employee as { hourly_rate?: number | null } | null;
  const rate = effectiveHourlyRate(row, emp);
  const amount = hourlyAmount(hours, rate);
  const now = new Date().toISOString();

  const { error } = await supabase
    .from("event_staff")
    .update({
      timesheet_status: "locked",
      timesheet_hours: hours,
      timesheet_rate: rate,
      timesheet_amount: amount,
      timesheet_approved_by: editorId,
      timesheet_approved_at: now,
      timesheet_locked_at: now,
    })
    .eq("id", eventStaffId);
  if (error) throw new Error(error.message);
  revalidateStaff(row.event_id as string);
  revalidatePath("/time-clock");
}

/** Approve + lock a general staff_shift (warehouse/errands) before payroll. */
export async function approveStaffShift(staffShiftId: string) {
  await requireModule("payroll", "edit", { mode: "throw" });
  const supabase = await createClient();
  requireOffice(await getMe(supabase));
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in.");
  const editorId = await employeeIdForUser(supabase, user.id);

  const { data: row } = await supabase
    .from("staff_shifts")
    .select(
      "id, employee_id, status, timesheet_hours, timesheet_rate, checked_in_at, checked_out_at, employee:employees!staff_shifts_employee_id_fkey(hourly_rate)",
    )
    .eq("id", staffShiftId)
    .maybeSingle();
  if (!row) throw new Error("Shift not found.");
  if (row.status !== "open" && row.status !== "submitted") {
    throw new Error("Only open or submitted shifts can be approved.");
  }
  if (editorId && row.employee_id === editorId) {
    throw new Error("You can't approve your own shift.");
  }

  const { data: punches } = await supabase
    .from("time_punches")
    .select("punch_type, punched_at, deleted_at, staff_shift_id, event_staff_id")
    .eq("staff_shift_id", staffShiftId)
    .is("deleted_at", null);
  const punchRows = (punches ?? []).map((p) => ({
    punch_type: p.punch_type as string,
    punched_at: p.punched_at as string,
    deleted_at: (p.deleted_at as string | null) ?? null,
    staff_shift_id: (p.staff_shift_id as string | null) ?? null,
    event_staff_id: (p.event_staff_id as string | null) ?? null,
  }));
  // Refuse unmatched In — stamps alone are not enough (punch sync can lag).
  if (findOpenPunch(punchRows)) {
    throw new Error("Clock out first before approving.");
  }
  if (!row.checked_out_at) throw new Error("Clock out first before approving.");

  const settings = await loadSettings(supabase);
  const hours = payableHoursFromPunches(punchRows, settings, 0);
  const emp = row.employee as { hourly_rate?: number | null } | null;
  // Rate from employees.hourly_rate only — never a staff-written timesheet_rate.
  const rate = Number(emp?.hourly_rate) || 0;
  const amount = hourlyAmount(hours, rate);
  const now = new Date().toISOString();

  const { error } = await supabase
    .from("staff_shifts")
    .update({
      status: "locked",
      timesheet_hours: hours,
      timesheet_rate: rate,
      timesheet_amount: amount,
      approved_by: editorId,
      approved_at: now,
      locked_at: now,
      updated_at: now,
    })
    .eq("id", staffShiftId);
  if (error) throw new Error(error.message);
  revalidateShiftPaths();
  revalidatePath("/time-clock");
}

export async function unlockStaffShift(staffShiftId: string, formData?: FormData) {
  await requireModule("payroll", "edit", { mode: "throw" });
  const supabase = await createClient();
  requireOffice(await getMe(supabase));
  const reason = clean(formData?.get("reason") ?? null);
  if (!reason) throw new Error("A reason is required to unlock.");

  const { data: row } = await supabase
    .from("staff_shifts")
    .select("id, status")
    .eq("id", staffShiftId)
    .maybeSingle();
  if (!row) throw new Error("Shift not found.");
  if (row.status === "paid") throw new Error("This shift was already paid.");

  const {
    data: { user },
  } = await supabase.auth.getUser();
  const editorId = user ? await employeeIdForUser(supabase, user.id) : null;

  const now = new Date().toISOString();
  const { error } = await supabase
    .from("staff_shifts")
    .update({
      status: "open",
      approved_at: null,
      approved_by: null,
      locked_at: null,
      payable_id: null,
      updated_at: now,
    })
    .eq("id", staffShiftId);
  if (error) throw new Error(error.message);

  if (editorId) {
    await supabase.from("time_punch_edits").insert({
      punch_id: null,
      event_staff_id: null,
      staff_shift_id: staffShiftId,
      action: "update",
      before_row: { status: row.status },
      after_row: { status: "open", unlock_reason: reason },
      reason,
      edited_by: editorId,
    });
  }
  revalidateShiftPaths();
  revalidatePath("/time-clock");
}

export async function unlockTimesheet(eventStaffId: string, formData?: FormData) {
  await requireModule("payroll", "edit", { mode: "throw" });
  const supabase = await createClient();
  requireOffice(await getMe(supabase));
  const reason = clean(formData?.get("reason") ?? null);
  if (!reason) throw new Error("A reason is required to unlock.");

  const { data: row } = await supabase
    .from("event_staff")
    .select("id, event_id, timesheet_status")
    .eq("id", eventStaffId)
    .maybeSingle();
  if (!row) throw new Error("Assignment not found.");
  if (row.timesheet_status === "paid") throw new Error("This timesheet was already paid.");

  const {
    data: { user },
  } = await supabase.auth.getUser();
  const editorId = user ? await employeeIdForUser(supabase, user.id) : null;

  const { error } = await supabase
    .from("event_staff")
    .update({
      timesheet_status: "open",
      timesheet_approved_at: null,
      timesheet_approved_by: null,
      timesheet_locked_at: null,
      // keep hours/amount as last snapshot until re-approved; clear payable link
      timesheet_payable_id: null,
    })
    .eq("id", eventStaffId);
  if (error) throw new Error(error.message);

  if (editorId) {
    await supabase.from("time_punch_edits").insert({
      punch_id: null,
      event_staff_id: eventStaffId,
      action: "update",
      before_row: { timesheet_status: row.timesheet_status },
      after_row: { timesheet_status: "open", unlock_reason: reason },
      reason,
      edited_by: editorId,
    });
  }
  revalidateStaff(row.event_id as string);
  revalidatePath("/time-clock");
}
