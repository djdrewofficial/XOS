import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { isGearCaseOverdue } from "@/lib/crewGear/overdue";
import { requireModule, getMe } from "@/lib/auth";
import { redirect } from "next/navigation";
import { loadEventPageV2Flag } from "@/lib/eventPageV2/flag";

export const dynamic = "force-dynamic";

/** Today's calendar date for Xpress (event dates are New York local dates). */
function todayInNewYork(d: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(d);
}

export default async function GearBoardPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string }>;
}) {
  await requireModule("equipment", "view", { mode: "throw" });
  const me = await getMe();
  if (me?.fieldStaff) redirect("/equipment");

  const supabase = await createClient();
  if (!(await loadEventPageV2Flag(supabase))) redirect("/equipment");

  const sp = await searchParams;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(sp.date ?? "") ? sp.date! : todayInNewYork();

  const [systemsRes, { data: assignments }, { data: types }, { data: openCheckouts }, { data: shortages }] =
    await Promise.all([
      supabase
        .from("equipment_systems")
        .select("id, name, qr_code, gear_type_id, contents_qty, status, is_active")
        .order("name"),
      supabase
        .from("event_equipment")
        .select(
          "id, system_id, packed, checked_out_at, checked_in_at, event:events!inner(id, name, event_date, archived_at)",
        )
        .eq("event.event_date", date)
        .is("event.archived_at", null)
        .not("system_id", "is", null),
      supabase.from("gear_types").select("id, name").eq("is_active", true),
      // Overdue: any open checkout past noon next day (any event date)
      supabase
        .from("event_equipment")
        .select("system_id, checked_out_at, checked_in_at, event:events(id, name, event_date)")
        .not("checked_out_at", "is", null)
        .is("checked_in_at", null)
        .not("system_id", "is", null),
      supabase.rpc("gear_shortages", { p_date: date }),
    ]);

  if (systemsRes.error) {
    return (
      <div className="max-w-3xl">
        <h1 className="page-title mb-3">Gear board</h1>
        <div className="card p-5">
          <h2 className="card-title">One-time setup needed</h2>
          <p className="text-sm text-zinc-500">
            Apply migration <code>00264_gear_by_case.sql</code> to use the Gear board.
          </p>
        </div>
      </div>
    );
  }
  const systems = systemsRes.data;

  const typeName = new Map((types ?? []).map((t) => [t.id as string, t.name as string]));
  type OnDate = { event_id: string; event_name: string; packed: boolean; checked_out_at: string | null; checked_in_at: string | null };
  // A case can sit on two events the same day after an owner/admin override.
  const onDate = new Map<string, OnDate[]>();
  for (const a of assignments ?? []) {
    const sid = a.system_id as string;
    const ev = a.event as unknown as { id: string; name: string; event_date: string } | null;
    if (!sid || !ev) continue;
    const list = onDate.get(sid) ?? [];
    list.push({
      event_id: ev.id,
      event_name: ev.name,
      packed: !!a.packed,
      checked_out_at: a.checked_out_at as string | null,
      checked_in_at: a.checked_in_at as string | null,
    });
    onDate.set(sid, list);
  }

  const overdueBySystem = new Map<string, { event_name: string; event_date: string }>();
  for (const row of openCheckouts ?? []) {
    const ev = row.event as unknown as { name?: string; event_date?: string } | null;
    if (
      isGearCaseOverdue({
        eventDate: ev?.event_date,
        checkedOutAt: row.checked_out_at as string,
        checkedInAt: null,
      })
    ) {
      overdueBySystem.set(row.system_id as string, {
        event_name: ev?.name ?? "Event",
        event_date: ev?.event_date ?? "",
      });
    }
  }

  const rows = (systems ?? []).filter((s) => s.is_active !== false);

  return (
    <div className="max-w-[1700px]">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/equipment" className="text-xs font-semibold text-zinc-500 hover:underline">
            ← Equipment
          </Link>
          <h1 className="page-title mt-1">Gear board</h1>
          <p className="text-sm text-zinc-500">Every case for a date: where it goes, what is free, what is overdue.</p>
        </div>
        <form className="flex items-end gap-2">
          <div>
            <label className="label-xs">Date</label>
            <input type="date" name="date" defaultValue={date} className="input" />
          </div>
          <button className="btn-primary px-4 py-2 text-xs">Show</button>
        </form>
      </div>

      {(shortages ?? []).length > 0 && (
        <div className="mb-4 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-900 dark:text-amber-100">
          <div className="font-bold">Short on {date}</div>
          <ul className="mt-1 list-inside list-disc text-xs">
            {((shortages ?? []) as Array<{ gear_type_id: string; gear_type_name: string; needed: number; capacity: number; short_by: number }>).map((r) => (
              <li key={r.gear_type_id}>
                {r.gear_type_name}: need {r.needed}, {r.capacity} in active cases (short {r.short_by})
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-white/10">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-black/[0.03] text-[11px] uppercase tracking-wide text-zinc-500 dark:bg-white/[0.04]">
            <tr>
              <th className="px-3 py-2 font-semibold">Case</th>
              <th className="px-3 py-2 font-semibold">Type</th>
              <th className="px-3 py-2 font-semibold">Contents</th>
              <th className="px-3 py-2 font-semibold">Status</th>
              <th className="px-3 py-2 font-semibold">On {date}</th>
              <th className="px-3 py-2 font-semibold">Flags</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
            {rows.map((s) => {
              const asgList = onDate.get(s.id) ?? [];
              const asg = asgList[0];
              const overdue = overdueBySystem.get(s.id);
              const shortDate = overdue?.event_date && overdue.event_date < date;
              return (
                <tr
                  key={s.id}
                  className={
                    overdue
                      ? "bg-red-500/10"
                      : asg
                        ? "bg-brand/5"
                        : undefined
                  }
                >
                  <td className="px-3 py-2">
                    <Link href={`/equipment/system/${s.id}`} className="font-semibold text-brand hover:underline dark:text-brand-lighter">
                      {s.name}
                    </Link>
                    {s.qr_code && <div className="text-[10px] text-zinc-500">{s.qr_code as string}</div>}
                  </td>
                  <td className="px-3 py-2 text-zinc-600 dark:text-zinc-400">
                    {s.gear_type_id ? typeName.get(s.gear_type_id as string) ?? "—" : "—"}
                  </td>
                  <td className="px-3 py-2">{s.contents_qty ?? 1}</td>
                  <td className="px-3 py-2 capitalize">{(s.status as string) ?? "active"}</td>
                  <td className="px-3 py-2">
                    {asg ? (
                      <div className="flex flex-col gap-0.5">
                        {asgList.map((x) => (
                          <Link key={x.event_id} href={`/events/${x.event_id}?tab=crew`} className="font-semibold hover:underline">
                            {x.event_name}
                          </Link>
                        ))}
                        {asgList.length > 1 && (
                          <span className="text-[10px] font-bold text-amber-700 dark:text-amber-300">Double-booked (override)</span>
                        )}
                      </div>
                    ) : (
                      <span className="text-emerald-700 dark:text-emerald-300">Free</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-[11px]">
                    {overdue && (
                      <span className={`font-bold ${shortDate ? "text-red-700 dark:text-red-300" : "text-red-600"}`}>
                        Overdue · {overdue.event_name}
                        {overdue.event_date ? ` (${overdue.event_date})` : ""}
                      </span>
                    )}
                    {asg?.packed && !overdue && <span className="text-zinc-500">Packed</span>}
                    {!overdue && !asg && null}
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-zinc-500">
                  No cases yet. Add systems in Equipment and set their gear type.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
