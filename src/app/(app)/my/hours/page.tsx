import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getMe } from "@/lib/auth";
import { eventSource } from "@/lib/eventSource";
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

  const src = eventSource(me.fieldStaff);
  const empId = me.employeeId;

  const [
    { data: punches, error: punchErr },
    { data: assignments },
    { data: shifts, error: shiftErr },
    { data: changeReqs },
  ] = await Promise.all([
    supabase
      .from("time_punches")
      .select("id, punch_type, punched_at, deleted_at, event_staff_id, staff_shift_id, event_id")
      .eq("employee_id", empId)
      .is("deleted_at", null)
      .order("punched_at"),
    supabase
      .from(src.eventStaff)
      .select(`id, role, checked_in_at, checked_out_at, timesheet_status, timesheet_hours, event:${src.events}(id, name, event_date)`)
      .eq("employee_id", empId),
    supabase
      .from("staff_shifts")
      .select("id, status, timesheet_hours, checked_in_at, checked_out_at, work_type:work_types(name)")
      .eq("employee_id", empId)
      .order("checked_in_at", { ascending: false, nullsFirst: false }),
    supabase
      .from("timesheet_change_requests")
      .select("id, event_staff_id, staff_shift_id, requested_check_in, requested_check_out, reason, status, created_at")
      .order("created_at", { ascending: false })
      .limit(40),
  ]);

  const tableMissing =
    (punchErr && /relation|does not exist|schema cache/i.test(punchErr.message)) ||
    (shiftErr && /relation|does not exist|schema cache/i.test(shiftErr.message));

  if (tableMissing) {
    return (
      <div className="mx-auto max-w-lg space-y-4">
        <h1 className="page-title">My Hours</h1>
        <div className="card p-5 text-sm text-zinc-600 dark:text-zinc-400">
          <p className="mb-2 font-semibold text-zinc-800 dark:text-zinc-200">One-time setup needed</p>
          <p>
            Apply migrations{" "}
            <code className="rounded bg-black/5 px-1.5 py-0.5 dark:bg-white/10">00230</code>–
            <code className="rounded bg-black/5 px-1.5 py-0.5 dark:bg-white/10">00247</code> for time
            punches and general shifts, then refresh.
          </p>
        </div>
      </div>
    );
  }

  type Punch = {
    id: string;
    punch_type: string;
    punched_at: string;
    deleted_at: string | null;
    event_staff_id: string | null;
    staff_shift_id: string | null;
    event_id: string | null;
  };
  const punchList = (punches ?? []) as Punch[];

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

  for (const s of shifts ?? []) {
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
  const ownSsIds = new Set((shifts ?? []).map((s) => s.id as string));
  const myReqs = (changeReqs ?? []).filter(
    (r) =>
      (r.event_staff_id && ownEsIds.has(r.event_staff_id as string)) ||
      (r.staff_shift_id && ownSsIds.has(r.staff_shift_id as string)),
  );

  return (
    <div className="mx-auto max-w-lg space-y-5">
      <div>
        <h1 className="page-title">My Hours</h1>
        <p className="mt-1 text-sm text-zinc-500">Your clocked time by month. Request a change if something looks wrong.</p>
      </div>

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
                {statusChip(req.status as string)}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
