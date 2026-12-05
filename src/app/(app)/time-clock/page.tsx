import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getMe, requireModule } from "@/lib/auth";
import { accessAtLeast } from "@/lib/permissions";
import { findOpenPunch } from "@/lib/staffHome";
import {
  clockBounds,
  computeAssignmentPay,
  defaultHistoryRange,
  discoverOpenPunches,
  empDisplayName,
  matchesStatusFilter,
  statusLabel,
  sumStaffTotals,
  type ClockedInRow,
  type HistoryAssignmentRow,
  type PunchAdminRow,
  type PunchStatusFilter,
} from "@/lib/timeClockAdmin";
import TimeClockAdminClient from "@/components/TimeClockAdminClient";

export const dynamic = "force-dynamic";

const money = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD" });

type Search = {
  from?: string;
  to?: string;
  employee?: string;
  event?: string;
  status?: string;
};

export default async function TimeClockAdminPage({
  searchParams,
}: {
  searchParams: Promise<Search>;
}) {
  const supabase = await createClient();
  await requireModule("payroll", "view", { supabase });
  const me = await getMe(supabase);
  if (!me || me.accountType !== "staff" || me.fieldStaff) redirect("/no-access");

  const canEdit = accessAtLeast(me.can.payroll ?? "none", "edit");
  const sp = await searchParams;
  const defaults = defaultHistoryRange();
  const from = (sp.from || defaults.from).slice(0, 10);
  const to = (sp.to || defaults.to).slice(0, 10);
  const employeeFilter = (sp.employee || "").trim();
  const eventFilter = (sp.event || "").trim();
  const statusFilter = ((sp.status || "all") as PunchStatusFilter);

  const [{ data: clockSettings }, { data: employees }, { data: recentEvents }] = await Promise.all([
    supabase.from("time_clock_settings").select("*").eq("id", true).maybeSingle(),
    supabase
      .from("employees")
      .select("id, first_name, last_name, stage_name, hourly_rate, active")
      .order("first_name")
      .limit(500),
    supabase
      .from("events")
      .select("id, name, event_date")
      .is("archived_at", null)
      .gte("event_date", from)
      .lte("event_date", to)
      .order("event_date", { ascending: false })
      .limit(300),
  ]);

  // ── Clocked in now (7-day punch window) ──
  const since = new Date();
  since.setUTCDate(since.getUTCDate() - 7);
  const sinceIso = since.toISOString();
  const { data: recentPunches } = await supabase
    .from("time_punches")
    .select(
      "id, employee_id, event_staff_id, staff_shift_id, event_id, punch_type, punched_at, deleted_at, location_missing, lat, lng, accuracy_m, distance_m, source, note",
    )
    .is("deleted_at", null)
    .gte("punched_at", sinceIso)
    .order("punched_at");

  const openDiscoveries = discoverOpenPunches(
    (recentPunches ?? []) as Array<{
      employee_id: string;
      event_staff_id: string | null;
      staff_shift_id?: string | null;
      punch_type: string;
      punched_at: string;
      deleted_at?: string | null;
      location_missing?: boolean | null;
    }>,
  );

  const empName = new Map(
    (employees ?? []).map((e) => [e.id as string, empDisplayName(e)]),
  );

  const clockedIn: ClockedInRow[] = [];
  for (const o of openDiscoveries) {
    let label = "On the clock";
    let eventId: string | null = null;
    if (o.kind === "event") {
      const { data: es } = await supabase
        .from("event_staff")
        .select("event_id, event:events(name)")
        .eq("id", o.parentId)
        .maybeSingle();
      const ev = es?.event as { name?: string } | null;
      label = ev?.name ? `Event · ${ev.name}` : "Event";
      eventId = (es?.event_id as string | null) ?? null;
    } else {
      const { data: ss } = await supabase
        .from("staff_shifts")
        .select("note, work_type:work_types(name)")
        .eq("id", o.parentId)
        .maybeSingle();
      const wt = ss?.work_type as { name?: string } | null;
      label = wt?.name ?? "General shift";
      if (ss?.note) label = `${label} · ${ss.note}`;
    }
    clockedIn.push({
      employeeId: o.employeeId,
      name: empName.get(o.employeeId) ?? "Staff",
      label,
      since: o.since,
      locationMissing: o.locationMissing,
      kind: o.kind,
      parentId: o.parentId,
      eventId,
    });
  }
  clockedIn.sort((a, b) => a.name.localeCompare(b.name));

  // ── History: event assignments + general shifts overlapping the date range ──
  const fromIso = `${from}T00:00:00.000Z`;
  const toIso = `${to}T23:59:59.999Z`;

  let eventStaffQuery = supabase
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

  if (employeeFilter) eventStaffQuery = eventStaffQuery.eq("employee_id", employeeFilter);
  if (eventFilter) eventStaffQuery = eventStaffQuery.eq("event_id", eventFilter);

  const [{ data: eventStaffRows }, { data: shiftRows }] = await Promise.all([
    eventStaffQuery.limit(500),
    (async () => {
      let q = supabase
        .from("staff_shifts")
        .select(
          `id, employee_id, status, timesheet_hours, timesheet_rate, timesheet_amount, note, checked_in_at, checked_out_at,
           work_type:work_types(name),
           employee:employees!staff_shifts_employee_id_fkey(id, first_name, last_name, stage_name, hourly_rate)`,
        )
        .gte("created_at", fromIso)
        .lte("created_at", toIso)
        .limit(500);
      if (employeeFilter) q = q.eq("employee_id", employeeFilter);
      return q;
    })(),
  ]);

  const esIds = (eventStaffRows ?? []).map((r) => r.id as string);
  const ssIds = (shiftRows ?? []).map((r) => r.id as string);

  const punchSelect =
    "id, employee_id, event_staff_id, staff_shift_id, event_id, punch_type, punched_at, lat, lng, accuracy_m, distance_m, location_missing, source, note, deleted_at";

  const [{ data: esPunches }, { data: ssPunches }] = await Promise.all([
    esIds.length
      ? supabase.from("time_punches").select(punchSelect).in("event_staff_id", esIds).is("deleted_at", null).order("punched_at")
      : Promise.resolve({ data: [] as never[] }),
    ssIds.length
      ? supabase.from("time_punches").select(punchSelect).in("staff_shift_id", ssIds).is("deleted_at", null).order("punched_at")
      : Promise.resolve({ data: [] as never[] }),
  ]);

  const allPunchIds = [...(esPunches ?? []), ...(ssPunches ?? [])].map((p) => p.id as string);
  const editedIds = new Set<string>();
  if (allPunchIds.length) {
    const { data: edits } = await supabase
      .from("time_punch_edits")
      .select("punch_id")
      .in("punch_id", allPunchIds.slice(0, 1000));
    for (const e of edits ?? []) {
      if (e.punch_id) editedIds.add(e.punch_id as string);
    }
  }

  const punchesByEs = new Map<string, PunchAdminRow[]>();
  for (const p of esPunches ?? []) {
    const row = mapPunch(p, editedIds);
    const list = punchesByEs.get(row.event_staff_id!) ?? [];
    list.push(row);
    punchesByEs.set(row.event_staff_id!, list);
  }
  const punchesBySs = new Map<string, PunchAdminRow[]>();
  for (const p of ssPunches ?? []) {
    const row = mapPunch(p, editedIds);
    const list = punchesBySs.get(row.staff_shift_id!) ?? [];
    list.push(row);
    punchesBySs.set(row.staff_shift_id!, list);
  }

  const history: HistoryAssignmentRow[] = [];

  for (const es of eventStaffRows ?? []) {
    const punches = punchesByEs.get(es.id as string) ?? [];
    if (punches.length === 0) continue;
    const hasOpen = !!findOpenPunch(punches);
    const status = (es.timesheet_status as string) ?? "open";
    if (!matchesStatusFilter(statusFilter, status, hasOpen)) continue;
    const ev = es.event as {
      id?: string;
      name?: string | null;
      event_date?: string | null;
      venue?: { travel_minutes?: number | null } | null;
    } | null;
    const emp = es.employee as {
      id?: string;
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

  if (!eventFilter) {
    for (const ss of shiftRows ?? []) {
      const punches = punchesBySs.get(ss.id as string) ?? [];
      if (punches.length === 0) continue;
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
  }

  history.sort((a, b) => {
    const da = a.clockIn ?? a.eventDate ?? "";
    const db = b.clockIn ?? b.eventDate ?? "";
    return db.localeCompare(da) || a.employeeName.localeCompare(b.employeeName);
  });

  const totals = [...sumStaffTotals(history).entries()].sort((a, b) => a[1].name.localeCompare(b[1].name));

  // Assignment options for reassign dropdown (employees in range + a bit more)
  const assignmentOptions: { id: string; label: string; employeeId: string; kind: "event" | "shift" }[] = [];
  for (const es of eventStaffRows ?? []) {
    const ev = es.event as { name?: string | null; event_date?: string | null } | null;
    assignmentOptions.push({
      id: es.id as string,
      employeeId: es.employee_id as string,
      kind: "event",
      label: `${ev?.event_date ?? "?"} · ${ev?.name ?? "Event"}`,
    });
  }

  return (
    <div className="max-w-[1700px] space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">Time Clock</h1>
          <p className="mt-1 text-sm text-zinc-500">
            Who&apos;s punched in, punch history, and admin edits. Approval feeds{" "}
            <Link href="/payroll" className="font-semibold text-brand underline dark:text-brand-lighter">
              Payroll
            </Link>
            .
          </p>
        </div>
        <Link
          href="/settings/time-clock"
          className="text-sm font-semibold text-brand hover:underline dark:text-brand-lighter"
        >
          Time Clock settings →
        </Link>
      </div>

      <form className="card flex flex-wrap items-end gap-3 p-4" method="get">
        <div>
          <label className="label-xs">From</label>
          <input type="date" name="from" defaultValue={from} className="input w-40" />
        </div>
        <div>
          <label className="label-xs">To</label>
          <input type="date" name="to" defaultValue={to} className="input w-40" />
        </div>
        <div>
          <label className="label-xs">Staff</label>
          <select name="employee" defaultValue={employeeFilter} className="input w-52">
            <option value="">All staff</option>
            {(employees ?? [])
              .filter((e) => e.active !== false)
              .map((e) => (
                <option key={e.id as string} value={e.id as string}>
                  {empDisplayName(e)}
                </option>
              ))}
          </select>
        </div>
        <div>
          <label className="label-xs">Event</label>
          <select name="event" defaultValue={eventFilter} className="input w-56">
            <option value="">All events</option>
            {(recentEvents ?? []).map((ev) => (
              <option key={ev.id as string} value={ev.id as string}>
                {(ev.event_date as string) ?? "?"} · {(ev.name as string) || "(unnamed)"}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label-xs">Status</label>
          <select name="status" defaultValue={statusFilter} className="input w-44">
            <option value="all">All</option>
            <option value="open">Open punch</option>
            <option value="pending">Pending approval</option>
            <option value="approved">Approved</option>
            <option value="paid">Paid</option>
          </select>
        </div>
        <button className="btn-primary px-4 py-2 text-sm">Apply</button>
      </form>

      <TimeClockAdminClient
        clockedIn={clockedIn}
        history={history}
        canEdit={canEdit}
        assignmentOptions={assignmentOptions}
      />

      {totals.length > 0 && (
        <section className="card overflow-hidden">
          <div className="border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
            <h2 className="text-sm font-bold text-zinc-900 dark:text-white">Totals by staff</h2>
            <p className="text-xs text-zinc-500">
              For {from} → {to}
              {statusFilter !== "all" ? ` · ${statusFilter}` : ""}
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-zinc-50 text-[11px] uppercase tracking-wide text-zinc-500 dark:bg-white/[0.03]">
                <tr>
                  <th className="px-3 py-2 font-semibold">Staff</th>
                  <th className="px-3 py-2 font-semibold">Rows</th>
                  <th className="px-3 py-2 font-semibold">Hours</th>
                  <th className="px-3 py-2 font-semibold">Pay</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {totals.map(([id, t]) => (
                  <tr key={id}>
                    <td className="px-3 py-2 font-medium">{t.name}</td>
                    <td className="px-3 py-2">{t.count}</td>
                    <td className="px-3 py-2">{t.hours.toFixed(2)}</td>
                    <td className="px-3 py-2">{money(t.pay)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

function mapPunch(p: Record<string, unknown>, editedIds: Set<string>): PunchAdminRow {
  return {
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
  };
}
