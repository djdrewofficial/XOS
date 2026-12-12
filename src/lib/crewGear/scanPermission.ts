/**
 * Minimum `events` access needed to scan a case on an event.
 * Field staff (events=view by default) may scan events they are assigned to;
 * the assignment check runs separately (requireEventTouch). Office logins keep
 * the edit bar they had before field-staff scanning existed.
 */
export function scanCaseMinLevel(me: { fieldStaff: boolean } | null): "view" | "edit" {
  return me?.fieldStaff ? "view" : "edit";
}

/** Whether the v2 field-staff page should show the scan form (same rule as the server). */
export function canFieldStaffScan(me: { fieldStaff: boolean; can: Record<string, string> } | null): boolean {
  if (!me) return false;
  const level = me.can.events;
  return scanCaseMinLevel(me) === "view" ? level === "view" || level === "edit" : level === "edit";
}
