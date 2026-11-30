import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getMe } from "@/lib/auth";
import SaveButton from "@/components/SaveButton";
import AccountNav from "../AccountNav";
import { loadTimeOffSettings } from "@/lib/timeOffService";
import { removeTimeOff, requestMyTimeOff } from "@/app/(app)/staff/time-off/actions";

export const dynamic = "force-dynamic";

/** Self-service time off for any linked staff login (including field staff who
    cannot open Staff / HR). Same request rules as /staff/time-off. */
export default async function AccountTimeOffPage() {
  const supabase = await createClient();
  const me = await getMe(supabase);
  if (!me || me.accountType !== "staff") redirect("/login");
  if (!me.employeeId) {
    return (
      <div className="max-w-[1000px]">
        <AccountNav active="time-off" />
        <div className="card p-8 text-center text-sm text-zinc-500">
          Your login isn&apos;t linked to a staff profile, so you can&apos;t request time off here.
        </div>
      </div>
    );
  }

  const settings = await loadTimeOffSettings(supabase);
  const { data: mine } = await supabase
    .from("employee_time_off")
    .select("id, start_date, end_date, status, notes")
    .eq("employee_id", me.employeeId)
    .order("start_date", { ascending: false })
    .limit(30);

  const canRequest = settings.feat_time_off && settings.time_off_mode !== "none";

  return (
    <div className="max-w-[1000px] space-y-5">
      <AccountNav active="time-off" />

      {canRequest ? (
        <div className="card p-5">
          <h2 className="card-title">Request time off</h2>
          <p className="mb-3 text-sm text-zinc-500">
            Requests go to the office for approval
            {settings.time_off_auto_approve ? " (auto-approve is currently on)" : ""}.
          </p>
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
        </div>
      ) : (
        <div className="card p-4 text-sm text-zinc-500">
          Time off requests are not available right now. Ask the office if you need time away.
        </div>
      )}

      <div className="card overflow-hidden">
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
            {(mine ?? []).map((t) => (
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
            ))}
            {(mine ?? []).length === 0 && (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-zinc-500">
                  No time off on record.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
