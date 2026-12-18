import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getMe } from "@/lib/auth";
import { resolveEventSource } from "@/lib/eventSource";
import { loadOwnPunches } from "@/lib/loadOwnPunches";
import SaveButton from "@/components/SaveButton";
import {
  formatStatusLabel,
  groupHoursByMonth,
  hoursFromPunchPairs,
  type HoursRow,
} from "@/lib/myHours";
import { requestHoursChange } from "./actions";

export const dynamic = "force-dynamic";

const fmtDT = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZone: "America/New_York",
      })
    : "—";

function statusChip(status: string) {
  const label = formatStatusLabel(status);
  const s = status.toLowerCase();
  const cls =
    s === "approved" || s === "paid" || s === "locked"
      ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300"
      : s === "pending" || s === "submitted" || s === "open"
        ? "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300"
        : s === "denied" || s === "declined"
          ? "bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-300"
          : "bg-zinc-200 text-zinc-700 dark:bg-white/10 dark:text-zinc-300";
  return <span className={`inline-block rounded px-2 py-0.5 text-[11px] font-semibold ${cls}`}>{label}</span>;
}

function isMissingRelation(message: string | undefined): boolean {
  return !!message && /relation|does not exist|schema cache|column/i.test(message);
}

export default async function MyHoursPage() {
  const supabase = await createClient();
  const me = await getMe(supabase);
  if (!me || me.accountType !== "staff") redirect("/login");
  if (!me.employeeId) {
    return (
      <div className="mx-auto max-w-lg space-y-4">
        <h1 className="page-title">My Hours</h1>
        <p className="card p-5 text-sm text-zinc-500">
          Your login isn&apos;t linked to a staff profile, so hours aren&apos;t available here.
        </p>
      </div>
    );
  }

  const src = await resolveEventSource(supabase, me.fieldStaff);
  const empId = me.employeeId;

  // Punches: same fallback as home (works before staff_shift_id exists).
  let punchList: {
    event_staff_id: string | null;
    staff_shift_id?: string | null;
    punch_type: string;
    punched_at: string;
    deleted_at?: string | null;
  }[] = [];
  let punchesUnavailable = false;
  try {
    punchList = await loadOwnPunches(supabase, empId);
  } catch {
    punchesUnavailable = true;
  }

  const { data: assignments } = await supabase
    .from(src.eventStaff)
    .select(
      `id, role, checked_in_at, checked_out_at, timesheet_status, timesheet_hours, event:${src.events}(id, name, event_date)`,
    )
    .eq("employee_id", empId);

  // General shifts are optional until warehouse/errands tables exist — never hide event hours.
  const shiftsRes = await supabase
    .from("staff_shifts")
    .select("id, status, timesheet_hours, checked_in_at, checked_out_at, work_type:work_types(name)")
    .eq("employee_id", empId)
    .order("checked_in_at", { ascending: false, nullsFirst: false });
  const generalShiftsReady = !shiftsRes.error || !isMissingRelation(shiftsRes.error.message);
  const shifts = generalShiftsReady ? (shiftsRes.data ?? []) : [];

  // Change requests: try with staff_shift_id; fall back without it.
  let changeReqs: Array<{
    id: string;
    event_staff_id: string | null;
    staff_shift_id?: string | null;
    requested_check_in: string | null;
    requested_check_out: string | null;
    reason: string | null;
    status: string;
    created_at: string;
  }> = [];
  {
    const withShift = await supabase
      .from("timesheet_change_requests")
      .select(
        "id, event_staff_id, staff_shift_id, requested_check_in, requested_check_out, reason, status, created_at",
      )
      .order("created_at", { ascending: false })
      .limit(40);
    if (!withShift.error) {
      changeReqs = (withShift.data ?? []) as typeof changeReqs;
    } else if (isMissingRelation(withShift.error.message)) {
      const legacy = await supabase
        .from("timesheet_change_requests")
        .select("id, event_staff_id, requested_check_in, requested_check_out, reason, status, created_at")
        .order("created_at", { ascending: false })
        .limit(40);
      if (!legacy.error) {
        changeReqs = ((legacy.data ?? []) as typeof changeReqs).map((r) => ({
          ...r,
          staff_shift_id: null,
        }));
      }
    }
  }

  if (punchesUnavailable && !(assignments ?? []).length) {
    return (
      <div className="mx-auto max-w-lg space-y-4">
        <h1 className="page-title">My Hours</h1>
        <div className="card p-5 text-sm text-zinc-600 dark:text-zinc-400">
          <p className="mb-2 font-semibold text-zinc-800 dark:text-zinc-200">Hours aren&apos;t available yet</p>
          <p>Ask the office if the time clock is set up for your account.</p>
        </div>
      </div>
    );
  }

  type Punch = {
    punch_type: string;
    punched_at: string;
    deleted_at?: string | null;
    event_staff_id: string | null;
    staff_shift_id?: string | null;
  };

  const punchesByEventStaff = new Map<string, Punch[]>();
  const punchesByShift = new Map<string, Punch[]>();
  for (const p of punchList) {
    if (p.event_staff_id) {
      const list = punchesByEventStaff.get(p.event_staff_id) ?? [];
      list.push(p);
      punchesByEventStaff.set(p.event_staff_id, list);
    } else if (p.staff_shift_id) {
      const list = punchesByShift.get(p.staff_shift_id) ?? [];
      list.push(p);
      punchesByShift.set(p.staff_shift_id, list);
    }
  }

  const rows: HoursRow[] = [];

  for (const a of assignments ?? []) {
    const ev = a.event as { id?: string; name?: string; event_date?: string } | null;
    const ps = punchesByEventStaff.get(a.id) ?? [];
    const fromPunches = hoursFromPunchPairs(ps);
    const hours =
      fromPunches > 0
        ? fromPunches
        : a.timesheet_hours != null
          ? Number(a.timesheet_hours)
          : a.checked_in_at && a.checked_out_at
            ? Math.max(
                0,
                (new Date(a.checked_out_at).getTime() - new Date(a.checked_in_at).getTime()) / 3_600_000,
              )
            : 0;
    const dateKey =
      (ev?.event_date as string | undefined) ??
      (a.checked_in_at as string | null) ??
      ps[0]?.punched_at ??
      "";
    if (!dateKey) continue;
    rows.push({
      id: a.id,
      kind: "event",
      label: ev?.name ?? a.role ?? "Event",
      dateKey,
      hours: Math.round(hours * 10000) / 10000,
      checkedInAt: (a.checked_in_at as string | null) ?? null,
      checkedOutAt: (a.checked_out_at as string | null) ?? null,
      status: (a.timesheet_status as string | null) ?? null,
      eventStaffId: a.id,
      staffShiftId: null,
    });
  }

  for (const s of shifts) {
    const wt = s.work_type as { name?: string } | null;
    const ps = punchesByShift.get(s.id) ?? [];
    const fromPunches = hoursFromPunchPairs(ps);
    const hours =
      fromPunches > 0
        ? fromPunches
        : s.timesheet_hours != null
          ? Number(s.timesheet_hours)
          : s.checked_in_at && s.checked_out_at
            ? Math.max(
                0,
                (new Date(s.checked_out_at).getTime() - new Date(s.checked_in_at).getTime()) / 3_600_000,
              )
            : 0;
    const dateKey = (s.checked_in_at as string | null) ?? ps[0]?.punched_at ?? "";
    if (!dateKey) continue;
    rows.push({
      id: s.id,
      kind: "shift",
      label: wt?.name ?? "General shift",
      dateKey,
      hours: Math.round(hours * 10000) / 10000,
      checkedInAt: (s.checked_in_at as string | null) ?? null,
      checkedOutAt: (s.checked_out_at as string | null) ?? null,
      status: (s.status as string | null) ?? null,
      eventStaffId: null,
      staffShiftId: s.id,
    });
  }

  const periods = groupHoursByMonth(rows);
  const ownEsIds = new Set((assignments ?? []).map((a) => a.id as string));
  const ownSsIds = new Set(shifts.map((s) => s.id as string));
  const myReqs = changeReqs.filter(
    (r) =>
      (r.event_staff_id && ownEsIds.has(r.event_staff_id)) ||
      (r.staff_shift_id && ownSsIds.has(r.staff_shift_id)),
  );

  return (
    <div className="mx-auto max-w-lg space-y-5">
      <div>
        <h1 className="page-title">My Hours</h1>
        <p className="mt-1 text-sm text-zinc-500">
          Your clocked time by month. Request a change if something looks wrong.
        </p>
      </div>

      {!generalShiftsReady && (
        <p className="rounded-lg border border-dashed border-zinc-300 px-3 py-2 text-xs text-zinc-500 dark:border-white/15">
          Warehouse and errands clock-in is not set up yet. Your event hours still show below.
        </p>
      )}

      {periods.length === 0 ? (
        <div className="card p-6 text-center text-sm text-zinc-500">No hours recorded yet.</div>
      ) : (
        periods.map((period) => (
          <section key={period.key} className="card overflow-hidden">
            <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-3 dark:border-white/[0.06]">
              <h2 className="text-sm font-semibold text-zinc-800 dark:text-zinc-100">{period.label}</h2>
              <span className="text-sm font-semibold text-brand dark:text-brand-lighter">
                {period.totalHours.toFixed(2)} hrs
              </span>
            </div>
            <ul className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
              {period.items.map((row) => (
                <li key={`${row.kind}-${row.id}`} className="px-4 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-zinc-800 dark:text-zinc-100">{row.label}</div>
                      <div className="mt-0.5 text-xs text-zinc-500">
                        In {fmtDT(row.checkedInAt)} · Out {fmtDT(row.checkedOutAt)}
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-sm font-semibold">{row.hours.toFixed(2)}h</div>
                      {row.status && <div className="mt-1">{statusChip(row.status)}</div>}
                    </div>
                  </div>
                  <details className="mt-2">
                    <summary className="cursor-pointer text-xs font-semibold text-brand dark:text-brand-lighter">
                      Request change
                    </summary>
                    <form action={requestHoursChange} className="mt-2 space-y-2 rounded-md bg-zinc-50 p-3 dark:bg-white/[0.04]">
                      {row.eventStaffId ? (
                        <input type="hidden" name="event_staff_id" value={row.eventStaffId} />
                      ) : (
                        <input type="hidden" name="staff_shift_id" value={row.staffShiftId ?? ""} />
                      )}
                      <div>
                        <label className="label-xs">New check-in</label>
                        <input type="datetime-local" name="check_in" className="input w-full" />
                      </div>
                      <div>
                        <label className="label-xs">New check-out</label>
                        <input type="datetime-local" name="check_out" className="input w-full" />
                      </div>
                      <div>
                        <label className="label-xs">Reason</label>
                        <input name="reason" required className="input w-full" placeholder="What should change?" />
                      </div>
                      <SaveButton savedLabel="Requested">Submit request</SaveButton>
                    </form>
                  </details>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}

      {myReqs.length > 0 && (
        <section className="card overflow-hidden">
          <div className="border-b border-zinc-100 px-4 py-3 dark:border-white/[0.06]">
            <h2 className="text-sm font-semibold">Change requests</h2>
          </div>
          <ul className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
            {myReqs.map((req) => (
              <li key={req.id} className="flex items-start justify-between gap-3 px-4 py-3 text-sm">
                <div>
                  <div className="text-xs text-zinc-500">
                    In {fmtDT(req.requested_check_in)} · Out {fmtDT(req.requested_check_out)}
                  </div>
                  {req.reason && <div className="mt-0.5 text-zinc-700 dark:text-zinc-300">{req.reason}</div>}
                </div>
                {statusChip(req.status)}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
