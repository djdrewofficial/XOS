import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { getMe, requireModule, moduleAccess } from "@/lib/auth";
import SaveButton from "@/components/SaveButton";
import { loadTimeOffSettings } from "@/lib/timeOffService";
import {
  approveTimeOff,
  denyTimeOff,
  removeTimeOff,
  requestMyTimeOff,
} from "./actions";

export const dynamic = "force-dynamic";

export default async function StaffTimeOffPage() {
  await requireModule("employees", "view");
  const supabase = await createClient();
  const me = await getMe(supabase);
  const canEdit = (await moduleAccess("employees", supabase)) === "edit";
  const settings = await loadTimeOffSettings(supabase);

  const pendingQuery = supabase
    .from("employee_time_off")
    .select(
      "id, employee_id, start_date, end_date, status, notes, created_at, employee:employees(id, first_name, last_name, stage_name)",
    )
    .eq("status", "pending")
    .order("start_date");

  const mineQuery = me?.employeeId
    ? supabase
        .from("employee_time_off")
        .select("id, start_date, end_date, status, notes, created_at")
        .eq("employee_id", me.employeeId)
        .order("start_date", { ascending: false })
        .limit(20)
    : Promise.resolve({ data: [] as unknown[] });

  const [{ data: pending }, { data: mine }] = await Promise.all([pendingQuery, mineQuery]);

  type PendingRow = {
    id: string;
    employee_id: string;
    start_date: string;
    end_date: string;
    status: string;
    notes: string | null;
    employee:
      | { id: string; first_name: string | null; last_name: string | null; stage_name: string | null }
      | { id: string; first_name: string | null; last_name: string | null; stage_name: string | null }[]
      | null;
  };

  const pendingRows = (pending ?? []) as unknown as PendingRow[];

  function empName(row: PendingRow) {
    const e = Array.isArray(row.employee) ? row.employee[0] : row.employee;
    if (!e) return "Employee";
    return `${e.first_name ?? ""} ${e.last_name ?? ""}`.trim() || e.stage_name || "Employee";
  }

  const canRequest =
    !!me?.employeeId && settings.feat_time_off && settings.time_off_mode !== "none";

  return (
    <div className="mx-auto max-w-[1100px] space-y-5">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Staff / HR</p>
        <h1 className="page-title">Time Off</h1>
        <p className="mt-1 text-sm text-zinc-500">
          Staff request time off here (or under My Account). Admins approve or deny pending requests.
          {settings.time_off_auto_approve
            ? " Auto-approve is on, so new requests may skip the queue."
            : " Auto-approve is off, so new requests stay pending until you decide."}
        </p>
      </div>

      {canRequest && (
        <div className="card max-w-3xl p-5">
          <h2 className="card-title">Request time off</h2>
          <form action={requestMyTimeOff} className="flex flex-wrap items-end gap-2">
            <div>
              <label className="label-xs">Start</label>
              <input type="date" name="start_date" required className="input" />
            </div>
            <div>
              <label className="label-xs">End</label>
              <input type="date" name="end_date" className="input" />
            </div>
            <div className="min-w-44 flex-1">
              <label className="label-xs">Reason</label>
              <input name="notes" className="input w-full" placeholder="Optional note" />
            </div>
            <SaveButton savedLabel="Requested">Request</SaveButton>
          </form>
          {settings.time_off_mode === "advance_notice" && (
            <p className="mt-2 text-xs text-zinc-500">
              Advance notice: {settings.time_off_advance_days ?? 0} day
              {(settings.time_off_advance_days ?? 0) === 1 ? "" : "s"}.
            </p>
          )}
        </div>
      )}

      {!settings.feat_time_off && (
        <div className="card p-4 text-sm text-amber-800 dark:text-amber-200">
          The Time Off System feature is turned off in{" "}
          <Link href="/staff/settings" className="font-semibold underline">
            Staff Settings
          </Link>
          .
        </div>
      )}

      {canEdit && (
        <div className="card overflow-hidden">
          <div className="border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
            <h2 className="font-semibold">Pending approval</h2>
          </div>
          <table className="w-full text-sm">
            <thead className="table-head">
              <tr>
                <th className="px-4 py-2 text-left">Employee</th>
                <th className="px-4 py-2 text-left">Dates</th>
                <th className="px-4 py-2 text-left">Reason</th>
                <th className="px-4 py-2 text-right">Decide</th>
              </tr>
            </thead>
            <tbody>
              {pendingRows.map((t) => (
                <tr key={t.id} className="row">
                  <td className="px-4 py-2">
                    <Link
                      href={`/staff/employees/${t.employee_id}`}
                      className="font-medium text-brand hover:underline dark:text-brand-lighter"
                    >
                      {empName(t)}
                    </Link>
                  </td>
                  <td className="px-4 py-2 whitespace-nowrap">
                    {t.start_date}
                    {t.end_date !== t.start_date ? ` → ${t.end_date}` : ""}
                  </td>
                  <td className="px-4 py-2">{t.notes ?? "—"}</td>
                  <td className="px-4 py-2 text-right text-xs">
                    <form action={approveTimeOff.bind(null, t.employee_id, t.id)} className="inline">
                      <button className="font-semibold text-emerald-600 hover:underline dark:text-emerald-400">
                        Approve
                      </button>
                    </form>
                    <form action={denyTimeOff.bind(null, t.employee_id, t.id)} className="ml-3 inline">
                      <button className="font-semibold text-red-600 hover:underline dark:text-red-400">
                        Deny
                      </button>
                    </form>
                  </td>
                </tr>
              ))}
              {pendingRows.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-zinc-500">
                    No pending requests.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {me?.employeeId && (
        <div className="card overflow-hidden">
          <div className="border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
            <h2 className="font-semibold">My requests</h2>
          </div>
          <table className="w-full text-sm">
            <thead className="table-head">
              <tr>
                <th className="px-4 py-2 text-left">Status</th>
                <th className="px-4 py-2 text-left">Dates</th>
                <th className="px-4 py-2 text-left">Reason</th>
                <th className="px-4 py-2 text-right">Manage</th>
              </tr>
            </thead>
            <tbody>
              {((mine ?? []) as { id: string; start_date: string; end_date: string; status: string; notes: string | null }[]).map(
                (t) => (
                  <tr key={t.id} className="row">
                    <td className="px-4 py-2 capitalize">{t.status}</td>
                    <td className="px-4 py-2 whitespace-nowrap">
                      {t.start_date}
                      {t.end_date !== t.start_date ? ` → ${t.end_date}` : ""}
                    </td>
                    <td className="px-4 py-2">{t.notes ?? "—"}</td>
                    <td className="px-4 py-2 text-right text-xs">
                      {(t.status === "pending" || t.status === "denied") && settings.time_off_allow_delete && (
                        <form action={removeTimeOff.bind(null, me.employeeId!, t.id)} className="inline">
                          <button className="font-semibold text-zinc-500 hover:underline">Delete</button>
                        </form>
                      )}
                    </td>
                  </tr>
                ),
              )}
              {(mine ?? []).length === 0 && (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-zinc-500">
                    You have no time off on record.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
