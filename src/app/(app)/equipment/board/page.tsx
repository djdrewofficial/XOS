import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { isGearCaseOverdue } from "@/lib/crewGear/overdue";
import { requireModule, getMe } from "@/lib/auth";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

function ymd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export default async function GearBoardPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string }>;
}) {
  await requireModule("equipment", "view", { mode: "throw" });
  const me = await getMe();
  if (me?.fieldStaff) redirect("/equipment");

  const sp = await searchParams;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(sp.date ?? "") ? sp.date! : ymd(new Date());

  const supabase = await createClient();
  const [{ data: systems }, { data: assignments }, { data: types }] = await Promise.all([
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
  ]);

  const typeName = new Map((types ?? []).map((t) => [t.id as string, t.name as string]));
  const onDate = new Map<string, { event_id: string; event_name: string; packed: boolean; checked_out_at: string | null; checked_in_at: string | null }>();
  for (const a of assignments ?? []) {
    const sid = a.system_id as string;
    const ev = a.event as unknown as { id: string; name: string; event_date: string } | null;
    if (!sid || !ev) continue;
    onDate.set(sid, {
      event_id: ev.id,
      event_name: ev.name,
      packed: !!a.packed,
      checked_out_at: a.checked_out_at as string | null,
      checked_in_at: a.checked_in_at as string | null,
    });
  }

  // Overdue: any open checkout past noon next day (any event date)
  const { data: openCheckouts } = await supabase
    .from("event_equipment")
    .select("system_id, checked_out_at, checked_in_at, event:events(id, name, event_date)")
    .not("checked_out_at", "is", null)
    .is("checked_in_at", null)
    .not("system_id", "is", null);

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
              const asg = onDate.get(s.id);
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
                      <Link href={`/events/${asg.event_id}?tab=crew`} className="font-semibold hover:underline">
                        {asg.event_name}
                      </Link>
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
