/**
 * "Who is free on this date" — active employees not assigned to another event
 * that day (and not already on this event).
 */

export type FreeStaffCandidate = {
  id: string;
  first_name: string;
  last_name: string;
  stage_name?: string | null;
  role_hint?: string | null;
};

export function staffFreeOnDate(args: {
  employees: Array<{
    id: string;
    first_name: string;
    last_name: string;
    stage_name?: string | null;
    is_active?: boolean | null;
  }>;
  /** employee_id → events they are on for this date (any event). */
  assignedByEmployee: Map<string, Array<{ event_id: string; event_name?: string }>>;
  currentEventId: string;
  /** Employee ids already on the current event. */
  onThisEvent: Set<string>;
}): FreeStaffCandidate[] {
  const out: FreeStaffCandidate[] = [];
  for (const e of args.employees) {
    if (e.is_active === false) continue;
    if (args.onThisEvent.has(e.id)) continue;
    const assignments = args.assignedByEmployee.get(e.id) ?? [];
    const onOther = assignments.some((a) => a.event_id !== args.currentEventId);
    if (onOther) continue;
    out.push({
      id: e.id,
      first_name: e.first_name,
      last_name: e.last_name,
      stage_name: e.stage_name ?? null,
    });
  }
  return out.sort((a, b) =>
    `${a.first_name} ${a.last_name}`.localeCompare(`${b.first_name} ${b.last_name}`),
  );
}

export function displayStaffName(e: {
  first_name?: string | null;
  last_name?: string | null;
  stage_name?: string | null;
}): string {
  if (e.stage_name?.trim()) return e.stage_name.trim();
  return [e.first_name, e.last_name].filter(Boolean).join(" ") || "Staff";
}
