import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { getMe, requireModule, moduleAccess } from "@/lib/auth";
import {
  defaultScheduleRange,
  displayName,
  formatScheduleDate,
  formatScheduleTime,
  groupLinesByEmployee,
  nyToday,
  type ScheduleEmployee,
} from "@/lib/staffSchedule";
import { loadScheduleAssignments, previewStaffScheduleSend } from "@/lib/staffScheduleSend";
import SendSchedulePanel from "@/components/SendSchedulePanel";
import OnTheClockNow from "@/components/OnTheClockNow";

export const dynamic = "force-dynamic";

export default async function StaffHrDashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  await requireModule("employees", "view");
  const supabase = await createClient();
  const me = await getMe(supabase);
  const canSend = (await moduleAccess("employees", supabase)) === "edit";

  const params = await searchParams;
  const fallback = defaultScheduleRange(nyToday());
  const from = (params.from ?? fallback.from).trim() || fallback.from;
  const to = (params.to ?? fallback.to).trim() || fallback.to;

  const { employees, lines } = await loadScheduleAssignments(supabase, from, to);
  const byEmp = groupLinesByEmployee(lines);
  const empById = new Map(employees.map((e) => [e.id, e]));

  // Field staff with employees:view (unusual) still only see themselves via RLS on
  // event_staff/employees; office sees everyone. Prefer explicit filter when fieldStaff.
  const visibleEmpIds = [...byEmp.keys()].filter((id) => {
    if (me?.fieldStaff && me.employeeId) return id === me.employeeId;
    return true;
  });

  const grouped = visibleEmpIds
    .map((id) => {
      const emp = empById.get(id) ?? ({
        id,
        first_name: "Unknown",
        last_name: "",
        stage_name: null,
        email: null,
        phone: null,
        is_active: true,
      } satisfies ScheduleEmployee);
      return { emp, lines: byEmp.get(id) ?? [] };
    })
    .sort((a, b) => displayName(a.emp).localeCompare(displayName(b.emp)));

  const preview = canSend && !me?.fieldStaff ? await previewStaffScheduleSend(supabase, from, to) : [];
  const sample = preview.find((p) => p.willEmail || p.willSms) ?? preview[0];

  return (
    <div className="mx-auto max-w-[1200px] space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Staff / HR</p>
          <h1 className="page-title">Who&apos;s working</h1>
          <p className="mt-1 text-sm text-zinc-500">
            Assignments on booked / availability-counting events. Leads, cancelled, and archived
            events are left off.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 text-sm">
          <Link href="/staff/employees" className="btn-ghost px-3 py-1.5 text-xs">
            Employees
          </Link>
          <Link href="/staff/time-off" className="btn-ghost px-3 py-1.5 text-xs">
            Time Off
          </Link>
        </div>
      </div>

      <form className="card flex flex-wrap items-end gap-3 p-4" method="get">
        <div>
          <label className="label-xs" htmlFor="from">
            From
          </label>
          <input id="from" type="date" name="from" defaultValue={from} className="input" required />
        </div>
        <div>
          <label className="label-xs" htmlFor="to">
            To
          </label>
          <input id="to" type="date" name="to" defaultValue={to} className="input" required />
        </div>
        <button type="submit" className="btn-primary px-4 py-2 text-sm">
          Update range
        </button>
        <p className="w-full text-xs text-zinc-500 sm:w-auto sm:ml-auto">
          Default is the coming week in America/New_York ({fallback.from} – {fallback.to}).
        </p>
      </form>

      {canSend && !me?.fieldStaff && (
        <SendSchedulePanel
          from={from}
          to={to}
          recipients={preview.map((p) => ({
            employeeId: p.employeeId,
            name: p.name,
            email: p.email,
            phone: p.phone,
            willEmail: p.willEmail,
            willSms: p.willSms,
            skipReason: p.skipReason,
            emailSubject: p.emailSubject,
            smsBody: p.smsBody,
            lineCount: p.lines.length,
          }))}
          sampleEmailHtml={sample?.emailBodyHtml ?? "<p>No sample yet.</p>"}
          sampleSms={sample?.smsBody ?? "No sample yet."}
        />
      )}

      <OnTheClockNow meEmployeeId={me?.employeeId ?? null} fieldStaff={!!me?.fieldStaff} />

      <div className="space-y-4">
        {grouped.length === 0 && (
          <div className="card p-8 text-center text-sm text-zinc-500">
            Nobody is assigned to a working event in this range.
          </div>
        )}
        {grouped.map(({ emp, lines: empLines }) => (
          <div key={emp.id} className="card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
              <div>
                <Link
                  href={`/staff/employees/${emp.id}`}
                  className="font-semibold text-brand hover:underline dark:text-brand-lighter"
                >
                  {displayName(emp)}
                </Link>
                <p className="text-xs text-zinc-500">
                  {empLines.length} event{empLines.length === 1 ? "" : "s"}
                </p>
              </div>
            </div>
            <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {empLines.map((line) => (
                <li key={`${line.eventId}-${line.role ?? ""}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm">
                  <span className="w-36 shrink-0 font-medium text-zinc-800 dark:text-zinc-200">
                    {formatScheduleDate(line.eventDate)}
                    {line.startTime ? (
                      <span className="block text-xs font-normal text-zinc-500">
                        {formatScheduleTime(line.startTime)}
                      </span>
                    ) : null}
                  </span>
                  <Link href={`/events/${line.eventId}`} className="min-w-0 flex-1 font-medium hover:underline">
                    {line.eventName}
                  </Link>
                  <span className="text-zinc-500">{line.venueName ?? "No venue"}</span>
                  <span className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
                    {line.role ?? "Staff"}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}
