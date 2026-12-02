import { createClient } from "@/lib/supabase/server";
import { getMe } from "@/lib/auth";
import { accessAtLeast } from "@/lib/permissions";
import { money } from "@/lib/types";
import { approveStaffShift } from "@/app/(app)/time-clock/actions";
import { formatClockTime } from "@/lib/staffHome";
import AdminPunchPanel, { type PunchRow } from "@/components/AdminPunchPanel";

/** Office payroll: approve completed warehouse/errands shifts before generate.
    Includes punch add/edit/delete for general shifts (pay is punch-derived). */
export default async function GeneralShiftsApproval() {
  const supabase = await createClient();
  const me = await getMe(supabase);
  const canEdit = accessAtLeast(me?.can?.payroll ?? "none", "edit");

  const { data, error } = await supabase
    .from("staff_shifts")
    .select(
      "id, status, timesheet_hours, timesheet_rate, timesheet_amount, checked_in_at, checked_out_at, note, work_type:work_types(name), employee:employees!staff_shifts_employee_id_fkey(first_name, last_name, stage_name)",
    )
    .in("status", ["open", "submitted", "approved", "locked"])
    .order("checked_out_at", { ascending: false, nullsFirst: false })
    .limit(50);

  if (error) {
    if (/relation|does not exist|schema cache/i.test(error.message)) return null;
    return (
      <div className="card p-4 text-sm text-zinc-500">Could not load general shifts: {error.message}</div>
    );
  }
  if (!data?.length) return null;

  const shiftIds = data.map((r) => r.id as string);
  const { data: punchRows } = await supabase
    .from("time_punches")
    .select(
      "id, staff_shift_id, punch_type, punched_at, lat, lng, accuracy_m, distance_m, location_missing, source, note, deleted_at",
    )
    .in("staff_shift_id", shiftIds)
    .order("punched_at", { ascending: true });

  const punchesByShift = new Map<string, PunchRow[]>();
  for (const p of punchRows ?? []) {
    const sid = (p as { staff_shift_id?: string | null }).staff_shift_id;
    if (!sid) continue;
    const list = punchesByShift.get(sid) ?? [];
    list.push({
      id: p.id as string,
      punch_type: p.punch_type as string,
      punched_at: p.punched_at as string,
      lat: p.lat != null ? Number(p.lat) : null,
      lng: p.lng != null ? Number(p.lng) : null,
      accuracy_m: p.accuracy_m != null ? Number(p.accuracy_m) : null,
      distance_m: p.distance_m != null ? Number(p.distance_m) : null,
      location_missing: Boolean(p.location_missing),
      source: (p.source as string) ?? "self",
      note: (p.note as string | null) ?? null,
      deleted_at: (p.deleted_at as string | null) ?? null,
    });
    punchesByShift.set(sid, list);
  }

  return (
    <div className="card p-5">
      <h2 className="card-title">General shifts to approve</h2>
      <p className="mb-3 text-xs text-zinc-500">
        Warehouse / errands time. Fix punches here when needed — pay follows the clock. Approve before
        Generate Payables (same rule as event hourly).
      </p>
      <ul className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
        {data.map((row) => {
          const emp = row.employee as {
            first_name?: string;
            last_name?: string;
            stage_name?: string | null;
          } | null;
          const who =
            emp?.stage_name ||
            `${emp?.first_name ?? ""} ${emp?.last_name ?? ""}`.trim() ||
            "Staff";
          const wt = row.work_type as { name?: string } | null;
          const hours = row.timesheet_hours != null ? Number(row.timesheet_hours) : null;
          const amount = row.timesheet_amount != null ? Number(row.timesheet_amount) : null;
          const canApprove =
            (row.status === "open" || row.status === "submitted") && row.checked_out_at != null;
          return (
            <li key={row.id} className="py-2.5 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-medium">{who}</span>
                  {" · "}
                  {wt?.name ?? "Shift"}
                  {row.note ? ` · ${row.note}` : ""}
                  <div className="text-xs text-zinc-500">
                    {row.checked_in_at ? formatClockTime(row.checked_in_at as string) : "—"} –{" "}
                    {row.checked_out_at ? formatClockTime(row.checked_out_at as string) : "open"}
                    {hours != null ? ` · ${hours.toFixed(2)}h` : ""}
                    {amount != null ? ` · ${money(amount)}` : ""}
                    {" · "}
                    {row.status}
                  </div>
                </div>
                {canApprove && (
                  <form action={approveStaffShift.bind(null, row.id)}>
                    <button className="rounded-md bg-emerald-600 px-2 py-1 text-xs font-semibold text-white hover:bg-emerald-700">
                      Approve
                    </button>
                  </form>
                )}
              </div>
              <AdminPunchPanel
                staffShiftId={row.id as string}
                punches={punchesByShift.get(row.id as string) ?? []}
                timesheetStatus={row.status as string}
                timesheetHours={hours}
                timesheetAmount={amount}
                canEdit={canEdit}
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
