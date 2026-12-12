/**
 * Wage / pay field gating for the v2 Crew & Gear tab.
 *
 * When event_page_v2 is on, per-assignment wages must only leave the server for
 * owner/admin. Sales and other office roles get the rest of the staff row
 * without pay fields. Field staff keep their own classic path (own row only).
 */

export type WageViewer = {
  accountType: string;
  role: string;
  fieldStaff?: boolean;
  employeeId?: string | null;
};

/** Owner (master_admin) or admin — same bar as Money profit / billing edit. */
export function canViewCrewWages(me: WageViewer | null | undefined): boolean {
  return !!me && me.accountType === "staff" && (me.role === "master_admin" || me.role === "admin");
}

const WAGE_KEYS = [
  "flat_wage",
  "hourly_rate_override",
  "pay_type",
  "timesheet_amount",
  "timesheet_rate",
  "timesheet_hours",
] as const;

/** Pay-related columns on employees (rate + commissions). */
const EMPLOYEE_PAY_KEYS = ["hourly_rate", "addon_commission_pct", "sales_commission_pct"] as const;

export function stripEmployeePay<T extends Record<string, unknown>>(emp: T): T {
  const next: Record<string, unknown> = { ...emp };
  for (const key of EMPLOYEE_PAY_KEYS) {
    if (key in next) next[key] = null;
  }
  return next as T;
}

export type StaffWageRow = Record<string, unknown> & {
  employee_id?: string | null;
  employee?: Record<string, unknown> | null;
};

/**
 * Strip pay fields from staff rows when the viewer must not see them.
 * When `eventPageV2` is false, rows are returned unchanged (classic behavior).
 * Field staff: keep only their own assignment; strip pay from everyone else's
 * (and strip employee.hourly_rate on others).
 */
export function gateStaffWagesForViewer<T extends StaffWageRow>(
  rows: T[],
  opts: {
    eventPageV2: boolean;
    me: WageViewer | null | undefined;
  },
): T[] {
  const { eventPageV2, me } = opts;
  if (!eventPageV2) return rows;

  if (me?.fieldStaff) {
    const mine = me.employeeId;
    return rows
      .filter((r) => mine != null && r.employee_id === mine)
      .map((r) => r); // own pay is allowed on the field path
  }

  if (canViewCrewWages(me)) return rows;

  return rows.map((r) => stripWageFields(r));
}

export function stripWageFields<T extends StaffWageRow>(row: T): T {
  const next: Record<string, unknown> = { ...row };
  for (const key of WAGE_KEYS) {
    if (key in next) next[key] = null;
  }
  if (next.employee && typeof next.employee === "object") {
    next.employee = stripEmployeePay(next.employee as Record<string, unknown>);
  }
  return next as T;
}

/** Columns safe to select when wages must not leave the server. */
export const EVENT_STAFF_SELECT_NO_WAGES =
  "id, event_id, employee_id, role, start_time, end_time, notes, notified_at, confirmed_at, declined_at, checked_in_at, checked_out_at, portal_visible, timesheet_status, service_category_id, created_at, employee:employees!event_staff_employee_id_fkey(id, first_name, last_name, stage_name, email, cell_phone, is_active)";

export const EVENT_STAFF_SELECT_WITH_WAGES =
  "*, employee:employees!event_staff_employee_id_fkey(*)";
