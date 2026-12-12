/**
 * Case picker / conflict helpers for assigning a system (case) to an event.
 */

export type CaseOnDate = {
  system_id: string;
  event_id: string;
  event_name: string;
  event_equipment_id?: string;
};

export type CasePickerRow = {
  id: string;
  name: string;
  qr_code: string | null;
  gear_type_id: string | null;
  contents_qty: number;
  status: string | null;
  /** Taken by another event on this date. */
  takenBy: { event_id: string; event_name: string } | null;
  /** Checked out elsewhere and not checked in (overdue or still out). */
  notCheckedIn: boolean;
  overdue: boolean;
  /** Taken on this date or overdue: needs an owner/admin override reason. */
  blocked: boolean;
  pickable: boolean;
};

export function conflictForCase(
  systemId: string,
  casesOnDate: CaseOnDate[],
  currentEventId: string,
): CaseOnDate | null {
  return (
    casesOnDate.find((c) => c.system_id === systemId && c.event_id !== currentEventId) ?? null
  );
}

export function buildCasePickerRows(args: {
  systems: Array<{
    id: string;
    name: string;
    qr_code?: string | null;
    gear_type_id?: string | null;
    contents_qty?: number | null;
    status?: string | null;
    is_active?: boolean;
  }>;
  gearTypeId: string;
  casesOnDate: CaseOnDate[];
  currentEventId: string;
  /** system_id → overdue / not checked in */
  checkoutFlags?: Map<string, { notCheckedIn: boolean; overdue: boolean }>;
  /** Owner/admin may still pick taken/overdue with override. */
  allowOverride?: boolean;
}): CasePickerRow[] {
  const out: CasePickerRow[] = [];
  for (const s of args.systems) {
    if (s.gear_type_id !== args.gearTypeId) continue;
    if (s.is_active === false) continue;
    if (s.status && s.status !== "active") continue;
    const taken = conflictForCase(s.id, args.casesOnDate, args.currentEventId);
    const flags = args.checkoutFlags?.get(s.id);
    const notCheckedIn = flags?.notCheckedIn ?? false;
    const overdue = flags?.overdue ?? false;
    const blocked = !!taken || overdue;
    out.push({
      id: s.id,
      name: s.name,
      qr_code: s.qr_code ?? null,
      gear_type_id: s.gear_type_id ?? null,
      contents_qty: Math.max(1, Number(s.contents_qty ?? 1)),
      status: s.status ?? "active",
      takenBy: taken ? { event_id: taken.event_id, event_name: taken.event_name } : null,
      notCheckedIn,
      overdue,
      blocked,
      pickable: !blocked || !!args.allowOverride,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Match a QR / code string to a system (case-insensitive, trimmed). */
export function findSystemByQrCode<T extends { qr_code?: string | null; id: string }>(
  systems: T[],
  code: string,
): T | null {
  const want = code.trim().toLowerCase();
  if (!want) return null;
  return systems.find((s) => (s.qr_code ?? "").trim().toLowerCase() === want) ?? null;
}
