import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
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
  const t = await getTranslations("timeOff");
  const tCommon = await getTranslations("common");
  const tStatus = await getTranslations("status");
  if (!me || me.accountType !== "staff") redirect("/login");
  if (!me.employeeId) {
    return (
      <div className="max-w-[1000px]">
        <AccountNav active="time-off" />
        <div className="card p-8 text-center text-sm text-zinc-500">{t("noneYet")}</div>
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

  function statusLabel(status: string) {
    const s = status.toLowerCase();
    if (s === "pending") return tStatus("pending");
    if (s === "approved") return tStatus("approved");
    if (s === "denied" || s === "declined") return tStatus("declined");
    return status;
  }

  return (
    <div className="max-w-[1000px] space-y-5">
      <AccountNav active="time-off" />

      {canRequest ? (
        <div className="card p-5">
          <h2 className="card-title">{t("request")}</h2>
          <form action={requestMyTimeOff} className="mt-3 flex flex-wrap items-end gap-2">
            <div>
              <label className="label-xs">Start</label>
              <input type="date" name="start_date" required className="input" />
            </div>
            <div>
              <label className="label-xs">End</label>
              <input type="date" name="end_date" className="input" />
            </div>
            <div className="min-w-44 flex-1">
              <label className="label-xs">{t("reason")}</label>
              <input name="notes" className="input w-full" placeholder={tCommon("optional")} />
            </div>
            <SaveButton savedLabel={t("submit")}>{t("submit")}</SaveButton>
          </form>
        </div>
      ) : (
        <div className="card p-4 text-sm text-zinc-500">{t("noneYet")}</div>
      )}

      <div className="card overflow-hidden">
        <div className="border-b border-zinc-100 px-4 py-3 dark:border-white/[0.06]">
          <h2 className="text-sm font-semibold">{t("yourRequests")}</h2>
        </div>
        <table className="w-full text-sm">
          <thead className="table-head">
            <tr>
              <th className="px-4 py-2 text-left">{t("status")}</th>
              <th className="px-4 py-2 text-left">{t("dates")}</th>
              <th className="px-4 py-2 text-left">{t("reason")}</th>
              <th className="px-4 py-2 text-right" />
            </tr>
          </thead>
          <tbody>
            {(mine ?? []).map((row) => (
              <tr key={row.id} className="row">
                <td className="px-4 py-2 capitalize">{statusLabel(row.status as string)}</td>
                <td className="px-4 py-2 whitespace-nowrap">
                  {row.start_date}
                  {row.end_date !== row.start_date ? ` → ${row.end_date}` : ""}
                </td>
                <td className="px-4 py-2">{row.notes ?? tCommon("none")}</td>
                <td className="px-4 py-2 text-right text-xs">
                  {(row.status === "pending" || row.status === "denied") && settings.time_off_allow_delete && (
                    <form action={removeTimeOff.bind(null, me.employeeId!, row.id)} className="inline">
                      <button className="font-semibold text-zinc-500 hover:underline">Delete</button>
                    </form>
                  )}
                </td>
              </tr>
            ))}
            {(mine ?? []).length === 0 && (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-zinc-500">
                  {t("noneYet")}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
