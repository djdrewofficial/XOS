import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getMe, requireModule } from "@/lib/auth";
import { accessAtLeast } from "@/lib/permissions";
import { defaultHistoryRange, empDisplayName, type PunchStatusFilter } from "@/lib/timeClockAdmin";
import { listClockedInNow, listPunchHistory } from "@/lib/timeClockOps";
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
  const statusFilter = (sp.status || "all") as PunchStatusFilter;

  const [{ data: employees }, { data: recentEvents }, clockedIn, historyResult] = await Promise.all([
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
    listClockedInNow(supabase),
    listPunchHistory(supabase, {
      from,
      to,
      employeeId: employeeFilter || null,
      eventId: eventFilter || null,
      status: statusFilter,
    }),
  ]);

  const history = historyResult.rows;
  const totals = [...historyResult.totals.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name));
  const assignmentOptions = historyResult.assignmentOptions;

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
