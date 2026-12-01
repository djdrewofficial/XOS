import { createClient } from "@/lib/supabase/server";
import { findOpenPunch, formatClockTime, type PunchRowLite } from "@/lib/staffHome";

type Row = {
  employeeId: string;
  name: string;
  label: string;
  since: string;
};

/**
 * Compact "who's on the clock right now" for Staff / HR — events and general
 * shifts. Not a live tracking product beyond current open punches.
 */
export default async function OnTheClockNow({
  meEmployeeId,
  fieldStaff,
}: {
  meEmployeeId: string | null;
  fieldStaff: boolean;
}) {
  const supabase = await createClient();

  // Recent punches only — enough to find open Ins without scanning forever.
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data: punches, error } = await supabase
    .from("time_punches")
    .select("employee_id, event_staff_id, staff_shift_id, punch_type, punched_at, deleted_at")
    .is("deleted_at", null)
    .gte("punched_at", since)
    .order("punched_at");

  if (error) {
    // Table/columns missing until migrations apply — hide quietly.
    if (/relation|does not exist|schema cache|column/i.test(error.message)) return null;
    return (
      <div className="card p-4 text-sm text-zinc-500">Could not load who&apos;s on the clock.</div>
    );
  }

  const byEmp = new Map<string, PunchRowLite[]>();
  for (const p of punches ?? []) {
    const empId = (p as { employee_id: string }).employee_id;
    if (fieldStaff && meEmployeeId && empId !== meEmployeeId) continue;
    const list = byEmp.get(empId) ?? [];
    list.push({
      event_staff_id: (p as { event_staff_id: string | null }).event_staff_id,
      staff_shift_id: (p as { staff_shift_id?: string | null }).staff_shift_id ?? null,
      punch_type: (p as { punch_type: string }).punch_type,
      punched_at: (p as { punched_at: string }).punched_at,
      deleted_at: null,
    });
    byEmp.set(empId, list);
  }

  const openEmpIds: { employeeId: string; ref: ReturnType<typeof findOpenPunch>; since: string }[] = [];
  for (const [employeeId, list] of byEmp) {
    const open = findOpenPunch(list);
    if (!open) continue;
    const sinceAt = list
      .filter((p) => {
        if (open.kind === "event") return p.event_staff_id === open.eventStaffId && p.punch_type === "in";
        return p.staff_shift_id === open.staffShiftId && p.punch_type === "in";
      })
      .map((p) => p.punched_at)
      .sort()
      .at(-1);
    openEmpIds.push({ employeeId, ref: open, since: sinceAt ?? new Date().toISOString() });
  }

  if (openEmpIds.length === 0) {
    return (
      <div className="card p-4">
        <h2 className="text-sm font-bold text-zinc-900 dark:text-white">On the clock now</h2>
        <p className="mt-1 text-sm text-zinc-500">Nobody is punched in right now.</p>
      </div>
    );
  }

  const empIds = openEmpIds.map((o) => o.employeeId);
  const { data: emps } = await supabase
    .from("employees")
    .select("id, first_name, last_name, stage_name")
    .in("id", empIds);

  const nameById = new Map(
    (emps ?? []).map((e) => [
      e.id as string,
      (e.stage_name as string | null) ||
        `${e.first_name ?? ""} ${e.last_name ?? ""}`.trim() ||
        "Staff",
    ]),
  );

  const rows: Row[] = [];
  for (const o of openEmpIds) {
    let label = "On the clock";
    if (o.ref?.kind === "event") {
      const { data: es } = await supabase
        .from("event_staff")
        .select("event:events(name)")
        .eq("id", o.ref.eventStaffId)
        .maybeSingle();
      const ev = es?.event as { name?: string } | null;
      label = ev?.name ? `Event · ${ev.name}` : "Event";
    } else if (o.ref?.kind === "shift") {
      const { data: ss } = await supabase
        .from("staff_shifts")
        .select("note, work_type:work_types(name)")
        .eq("id", o.ref.staffShiftId)
        .maybeSingle();
      const wt = ss?.work_type as { name?: string } | null;
      label = wt?.name ?? "General shift";
      if (ss?.note) label = `${label} · ${ss.note}`;
    }
    rows.push({
      employeeId: o.employeeId,
      name: nameById.get(o.employeeId) ?? "Staff",
      label,
      since: o.since,
    });
  }

  rows.sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="card overflow-hidden">
      <div className="border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
        <h2 className="text-sm font-bold text-zinc-900 dark:text-white">On the clock now</h2>
        <p className="text-xs text-zinc-500">Open Clock in across events and warehouse / errands.</p>
      </div>
      <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
        {rows.map((r) => (
          <li key={r.employeeId} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
            <div>
              <p className="font-semibold text-zinc-900 dark:text-white">{r.name}</p>
              <p className="text-xs text-zinc-500">{r.label}</p>
            </div>
            <p className="text-xs text-zinc-500">Since {formatClockTime(r.since)}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
