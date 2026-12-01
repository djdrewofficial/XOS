/* Loads the field-staff home: today's assignments (money-free), open punch
   (event or general shift), work types, and upcoming list. */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Me } from "@/lib/auth";
import { eventSource } from "@/lib/eventSource";
import { loadOwnPunches } from "@/lib/loadOwnPunches";
import {
  findOpenPunch,
  mapsSearchUrl,
  nyToday,
  openPunchInAt,
  pickClockInAssignment,
  plainText,
  sortAssignmentsForDay,
  type OpenPunchRef,
  type StaffHomeAssignment,
} from "@/lib/staffHome";

export type StaffHomeCoworker = {
  name: string;
  role: string | null;
  start: string | null;
  end: string | null;
};

export type StaffHomeAddon = {
  id: string;
  name: string;
  quantity: number;
  description: string | null;
};

export type StaffHomeEventCard = {
  assignment: StaffHomeAssignment;
  eventTypeName: string | null;
  venueName: string | null;
  venueAddressLine: string | null;
  mapsUrl: string | null;
  packageName: string | null;
  packageHours: number | null;
  packageDescription: string | null;
  addons: StaffHomeAddon[];
  coworkers: StaffHomeCoworker[];
  logisticsNotes: string[];
  loadIn: string | null;
  drivingNotes: string | null;
  assignmentNote: string | null;
  hasTimeline: boolean;
  hasPlanning: boolean;
};

export type StaffHomeWorkType = {
  id: string;
  name: string;
  slug: string;
};

export type StaffHomeOpenPunch = {
  ref: OpenPunchRef;
  punchedAt: string;
  label: string;
  coveredEventNames: string[];
  coveredEventIds: string[];
  /** @deprecated use ref — kept for StaffShiftClock event path */
  eventStaffId: string | null;
  staffShiftId: string | null;
  eventId: string | null;
};

export type StaffHomeData = {
  today: string;
  clockEnabled: boolean;
  openPunch: StaffHomeOpenPunch | null;
  todayCards: StaffHomeEventCard[];
  upcomingCards: StaffHomeEventCard[];
  clockInTargetId: string | null;
  /** @deprecated prefer upcomingCards — single next card when today empty */
  nextUp: StaffHomeEventCard | null;
  fixRequestEventStaffId: string | null;
  fixRequestStaffShiftId: string | null;
  workTypes: StaffHomeWorkType[];
  workTypesAvailable: boolean;
};

type VenueLite = {
  name: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  load_in_details: string | null;
  driving_notes: string | null;
};

function mapsUrlFor(v: VenueLite | null): string | null {
  if (!v) return null;
  return mapsSearchUrl(v);
}

function addressLine(v: VenueLite | null): string | null {
  if (!v) return null;
  const line = [v.address, v.city, v.state, v.zip].filter(Boolean).join(", ");
  return line || null;
}

function staffDisplayName(row: {
  stage_name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
}): string {
  return row.stage_name || `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim() || "Staff";
}

async function buildCard(
  supabase: SupabaseClient,
  src: ReturnType<typeof eventSource>,
  a: {
    id: string;
    role: string | null;
    notes: string | null;
    start_time: string | null;
    end_time: string | null;
    timesheet_status: string | null;
    employee_id: string;
    event: {
      id: string;
      name: string | null;
      event_date: string;
      setup_time: string | null;
      start_time: string | null;
      end_time: string | null;
      package_description_override: string | null;
      planning_seeded: boolean | null;
      event_type: { name: string } | null;
      package: { name: string; description: string | null; included_hours: number | null } | null;
      venue: VenueLite | null;
    };
  },
  meEmployeeId: string,
): Promise<StaffHomeEventCard> {
  const ev = a.event;
  const assignment: StaffHomeAssignment = {
    eventStaffId: a.id,
    eventId: ev.id,
    eventDate: ev.event_date,
    role: a.role,
    assignStart: a.start_time,
    assignEnd: a.end_time,
    eventSetup: ev.setup_time,
    eventStart: ev.start_time,
    eventEnd: ev.end_time,
    eventName: ev.name,
    timesheetStatus: a.timesheet_status,
  };

  const [{ data: staffRows }, { data: addonRows }, { data: noteRows }, { data: fileRows }] = await Promise.all([
    supabase
      .from(src.eventStaff)
      .select("id, employee_id, role, start_time, end_time, first_name, last_name, stage_name")
      .eq("event_id", ev.id),
    supabase.from(src.eventAddons).select("id, name, description, quantity").eq("event_id", ev.id),
    supabase
      .from("event_notes")
      .select("id, body, kind")
      .eq("event_id", ev.id)
      .eq("kind", "logistics"),
    supabase
      .from("event_files")
      .select("id, source, label:file_label_definitions(slug)")
      .eq("event_id", ev.id)
      .is("hidden_at", null),
  ]);

  const coworkers: StaffHomeCoworker[] = ((staffRows ?? []) as Array<{
    employee_id: string | null;
    role: string | null;
    start_time: string | null;
    end_time: string | null;
    first_name: string | null;
    last_name: string | null;
    stage_name: string | null;
  }>)
    .filter((s) => s.employee_id && s.employee_id !== meEmployeeId)
    .map((s) => ({
      name: staffDisplayName(s),
      role: s.role,
      start: s.start_time ?? ev.start_time,
      end: s.end_time ?? ev.end_time,
    }));

  const addons: StaffHomeAddon[] = ((addonRows ?? []) as Array<{
    id: string;
    name: string | null;
    description: string | null;
    quantity: number;
  }>).map((r) => ({
    id: r.id,
    name: r.name ?? "Add-on",
    quantity: r.quantity ?? 1,
    description: plainText(r.description) || null,
  }));

  const logisticsNotes = ((noteRows ?? []) as Array<{ body: string }>)
    .map((n) => n.body)
    .filter(Boolean);

  type FileRow = { source: string | null; label: { slug?: string } | null };
  const hasTimeline = ((fileRows ?? []) as unknown as FileRow[]).some(
    (f) => f.source === "planner_timeline" || f.label?.slug === "timeline",
  );

  const venue = ev.venue;
  const pkgDesc = plainText(ev.package_description_override ?? ev.package?.description) || null;

  return {
    assignment,
    eventTypeName: ev.event_type?.name ?? null,
    venueName: venue?.name ?? null,
    venueAddressLine: addressLine(venue),
    mapsUrl: mapsUrlFor(venue),
    packageName: ev.package?.name ?? null,
    packageHours: ev.package?.included_hours ?? null,
    packageDescription: pkgDesc,
    addons,
    coworkers,
    logisticsNotes,
    loadIn: venue?.load_in_details?.trim() || null,
    drivingNotes: venue?.driving_notes?.trim() || null,
    assignmentNote: a.notes?.trim() || null,
    hasTimeline,
    hasPlanning: !!ev.planning_seeded,
  };
}

export async function loadStaffHome(supabase: SupabaseClient, me: Me): Promise<StaffHomeData> {
  const today = nyToday();
  const empty: StaffHomeData = {
    today,
    clockEnabled: true,
    openPunch: null,
    todayCards: [],
    upcomingCards: [],
    clockInTargetId: null,
    nextUp: null,
    fixRequestEventStaffId: null,
    fixRequestStaffShiftId: null,
    workTypes: [],
    workTypesAvailable: false,
  };
  if (!me.employeeId) return empty;

  const src = eventSource(true);
  const [
    { data: staffFeat },
    { data: clockSettings },
    { data: myAssignments },
    punches,
    workTypesRes,
  ] = await Promise.all([
    supabase.from("staff_settings").select("feat_check_in_out").eq("id", true).maybeSingle(),
    supabase.from("time_clock_settings").select("enabled").eq("id", true).maybeSingle(),
    supabase
      .from(src.eventStaff)
      .select(
        `id, role, notes, start_time, end_time, timesheet_status, employee_id,
         event:${src.events}(
           id, name, event_date, setup_time, start_time, end_time, archived_at,
           package_description_override, planning_seeded,
           event_type:event_types(name),
           package:${src.packages}(name, description, included_hours),
           venue:${src.venues}(name, address, city, state, zip, load_in_details, driving_notes)
         )`,
      )
      .eq("employee_id", me.employeeId),
    loadOwnPunches(supabase, me.employeeId),
    supabase
      .from("work_types")
      .select("id, name, slug")
      .eq("active", true)
      .order("sort_order"),
  ]);

  const workTypesMissing =
    !!workTypesRes.error && /relation|does not exist|schema cache/i.test(workTypesRes.error.message);
  const workTypes: StaffHomeWorkType[] = workTypesMissing
    ? []
    : ((workTypesRes.data ?? []) as StaffHomeWorkType[]);

  const clockEnabled = staffFeat?.feat_check_in_out !== false && clockSettings?.enabled !== false;
  const openRef = findOpenPunch(punches);

  type RawAssign = {
    id: string;
    role: string | null;
    notes: string | null;
    start_time: string | null;
    end_time: string | null;
    timesheet_status: string | null;
    employee_id: string;
    event: {
      id: string;
      name: string | null;
      event_date: string | null;
      setup_time: string | null;
      start_time: string | null;
      end_time: string | null;
      archived_at: string | null;
      package_description_override: string | null;
      planning_seeded: boolean | null;
      event_type: { name: string } | null;
      package: { name: string; description: string | null; included_hours: number | null } | null;
      venue: VenueLite | null;
    } | null;
  };

  const live = ((myAssignments ?? []) as unknown as RawAssign[]).filter(
    (a) => a.event && a.event.event_date && !a.event.archived_at,
  );

  const todayRaw = live
    .filter((a) => a.event!.event_date === today)
    .map((a) => ({ ...a, event: { ...a.event!, event_date: a.event!.event_date! } }));

  const todayCards = await Promise.all(
    todayRaw.map((a) => buildCard(supabase, src, a, me.employeeId!)),
  );
  todayCards.sort((a, b) => {
    const sa = sortAssignmentsForDay([a.assignment, b.assignment]);
    return sa[0]?.eventStaffId === a.assignment.eventStaffId ? -1 : 1;
  });

  const todayAssignments = todayCards.map((c) => c.assignment);
  const clockInTarget = pickClockInAssignment(todayAssignments);
  const clockInTargetId = clockInTarget?.eventStaffId ?? null;

  let openPunch: StaffHomeOpenPunch | null = null;
  if (openRef?.kind === "event") {
    const punchedAt = openPunchInAt(punches, openRef);
    const openRow = live.find((a) => a.id === openRef.eventStaffId);
    const covered: { id: string; name: string }[] = [];
    if (openRow?.event) {
      covered.push({ id: openRow.event.id, name: openRow.event.name || "Event" });
    }
    for (const c of todayCards) {
      if (!covered.some((x) => x.id === c.assignment.eventId)) {
        covered.push({ id: c.assignment.eventId, name: c.assignment.eventName || "Event" });
      }
    }
    openPunch = {
      ref: openRef,
      punchedAt: punchedAt ?? new Date().toISOString(),
      label: covered.map((c) => c.name).join(" · ") || "On the clock",
      coveredEventNames: covered.map((c) => c.name),
      coveredEventIds: covered.map((c) => c.id),
      eventStaffId: openRef.eventStaffId,
      staffShiftId: null,
      eventId: openRow?.event?.id ?? covered[0]?.id ?? null,
    };
  } else if (openRef?.kind === "shift") {
    const punchedAt = openPunchInAt(punches, openRef);
    let label = "General shift";
    const { data: shift } = await supabase
      .from("staff_shifts")
      .select("id, note, work_type:work_types(name)")
      .eq("id", openRef.staffShiftId)
      .maybeSingle();
    if (shift) {
      const wt = shift.work_type as { name?: string } | null;
      label = wt?.name ?? "General shift";
      if (shift.note) label = `${label} · ${shift.note}`;
    }
    openPunch = {
      ref: openRef,
      punchedAt: punchedAt ?? new Date().toISOString(),
      label,
      coveredEventNames: [label],
      coveredEventIds: [],
      eventStaffId: null,
      staffShiftId: openRef.staffShiftId,
      eventId: null,
    };
  }

  const futureRaw = live
    .filter((a) => a.event!.event_date! > today)
    .sort((a, b) => {
      const da = a.event!.event_date!;
      const db = b.event!.event_date!;
      if (da !== db) return da < db ? -1 : 1;
      return (a.event!.start_time ?? "").localeCompare(b.event!.start_time ?? "");
    })
    .slice(0, 5);

  const upcomingCards = await Promise.all(
    futureRaw.map((a) =>
      buildCard(
        supabase,
        src,
        { ...a, event: { ...a.event!, event_date: a.event!.event_date! } },
        me.employeeId!,
      ),
    ),
  );

  const nextUp = todayCards.length === 0 ? upcomingCards[0] ?? null : null;

  const fixRequestEventStaffId =
    openPunch?.eventStaffId ??
    clockInTargetId ??
    todayCards[0]?.assignment.eventStaffId ??
    upcomingCards[0]?.assignment.eventStaffId ??
    null;
  const fixRequestStaffShiftId = openPunch?.staffShiftId ?? null;

  return {
    today,
    clockEnabled,
    openPunch,
    todayCards,
    upcomingCards,
    clockInTargetId,
    nextUp,
    fixRequestEventStaffId,
    fixRequestStaffShiftId,
    workTypes,
    workTypesAvailable: !workTypesMissing,
  };
}
