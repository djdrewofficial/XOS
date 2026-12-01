import { createClient } from "@/lib/supabase/server";
import { money } from "@/lib/types";
import { approveStaffShift } from "@/app/(app)/time-clock/actions";
import { formatClockTime } from "@/lib/staffHome";

/** Office payroll: approve completed warehouse/errands shifts before generate. */
export default async function GeneralShiftsApproval() {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("staff_shifts")
    .select(
      "id, status, timesheet_hours, timesheet_rate, timesheet_amount, checked_in_at, checked_out_at, note, work_type:work_types(name), employee:employees!staff_shifts_employee_id_fkey(first_name, last_name, stage_name)",
    )
    .eq("status", "open")
    .not("checked_out_at", "is", null)
    .order("checked_out_at", { ascending: false })
    .limit(50);

  if (error) {
    if (/relation|does not exist|schema cache/i.test(error.message)) return null;
    return (
      <div className="card p-4 text-sm text-zinc-500">Could not load general shifts: {error.message}</div>
    );
  }
  if (!data?.length) return null;

  return (
    <div className="card p-5">
      <h2 className="card-title">General shifts to approve</h2>
      <p className="mb-3 text-xs text-zinc-500">
        Warehouse / errands time. Approve before Generate Payables (same rule as event hourly).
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
          return (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
              <div>
                <span className="font-medium">{who}</span>
                {" · "}
                {wt?.name ?? "Shift"}
                {row.note ? ` · ${row.note}` : ""}
                <div className="text-xs text-zinc-500">
                  {formatClockTime(row.checked_in_at as string)} – {formatClockTime(row.checked_out_at as string)}
                  {hours != null ? ` · ${hours.toFixed(2)}h` : ""}
                  {amount != null ? ` · ${money(amount)}` : ""}
                </div>
              </div>
              <form action={approveStaffShift.bind(null, row.id)}>
                <button className="rounded-md bg-emerald-600 px-2 py-1 text-xs font-semibold text-white hover:bg-emerald-700">
                  Approve
                </button>
              </form>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
