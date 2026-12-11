/* Field-staff employee hub: nav items, TopBar gates, and modules that stay
   hidden/blocked for production staff even when the employee role still
   grants view (e.g. venues). Pure helpers — safe in client, server, middleware. */

import { accessAtLeast, type Access } from "@/lib/permissions";

/** Office directory / money / HR / settings screens. Field staff never see
    these in the hub menu, and middleware blocks the routes, unless the module
    is in FIELD_STAFF_OPTIONAL_MODULES and they actually have view/edit. */
export const FIELD_STAFF_OFFICE_MODULES: ReadonlySet<string> = new Set([
  "clients",
  "documents",
  "venues",
  "vendors",
  "packages",
  "employees",
  "payments",
  "commissions",
  "payroll",
  "reports",
  "settings",
]);

/** Modules a field staffer may still open when granted view/edit (per role or
    per-person override). Inbox is the main case (DJ texting their clients). */
export const FIELD_STAFF_OPTIONAL_MODULES: ReadonlySet<string> = new Set([
  "inbox",
  "equipment",
  "gallery",
]);

/** Always-available hub destinations for field staff (auth only; not module-gated). */
export type EmployeeHubItem = {
  href: string;
  label: string;
  /** Icon key resolved in Sidebar (keeps this file icon-free for middleware). */
  icon:
    | "home"
    | "events"
    | "contacts"
    | "hours"
    | "pay"
    | "receipts"
    | "timeOff"
    | "account"
    | "inbox"
    | "equipment";
  /** When set, only show if can[module] is view or edit. */
  module?: string;
};

export const EMPLOYEE_HUB_CORE: readonly EmployeeHubItem[] = [
  { href: "/", label: "Home", icon: "home" },
  { href: "/events", label: "My Events", icon: "events" },
  { href: "/my/contacts", label: "My Contacts", icon: "contacts" },
  { href: "/my/hours", label: "My Hours", icon: "hours" },
  { href: "/my/pay", label: "My Pay", icon: "pay" },
  { href: "/my/receipts", label: "Receipts", icon: "receipts" },
  { href: "/account/time-off", label: "Time Off", icon: "timeOff" },
  { href: "/account", label: "My Account", icon: "account" },
] as const;

export const EMPLOYEE_HUB_OPTIONAL: readonly EmployeeHubItem[] = [
  { href: "/inbox", label: "Inbox", icon: "inbox", module: "inbox" },
  { href: "/equipment", label: "Equipment", icon: "equipment", module: "equipment" },
] as const;

export function canSeeModule(can: Record<string, Access> | undefined, module: string): boolean {
  if (!can) return false;
  return accessAtLeast(can[module] ?? "none", "view");
}

/** Same rule the server uses for creating events: events:edit and not field staff. */
export function canAddEvent(opts: {
  fieldStaff: boolean;
  can?: Record<string, Access> | undefined;
}): boolean {
  if (opts.fieldStaff) return false;
  return canSeeModule(opts.can, "events") && accessAtLeast(opts.can?.events ?? "none", "edit");
}

/** Global search invites looking up clients/employees — hide for field staff. */
export function canUseGlobalSearch(fieldStaff: boolean): boolean {
  return !fieldStaff;
}

export function employeeHubNavItems(can: Record<string, Access> | undefined): EmployeeHubItem[] {
  const optional = EMPLOYEE_HUB_OPTIONAL.filter(
    (item) => item.module && canSeeModule(can, item.module),
  );
  // Optional modules (Inbox, Equipment) sit after Home / My Events / My Contacts, before Hours.
  const head = EMPLOYEE_HUB_CORE.slice(0, 3);
  const tail = EMPLOYEE_HUB_CORE.slice(3);
  return [...head, ...optional, ...tail];
}

/**
 * Middleware / server: may this field-staff role open this module path?
 * dashboard + events always (when granted). Optional modules when granted.
 * Office modules are blocked even if the role still has view (venues).
 */
export function fieldStaffMayAccessModule(
  moduleKey: string,
  can: Record<string, Access> | undefined,
): boolean {
  if (moduleKey === "dashboard" || moduleKey === "events") {
    return canSeeModule(can, moduleKey);
  }
  if (FIELD_STAFF_OPTIONAL_MODULES.has(moduleKey)) {
    return canSeeModule(can, moduleKey);
  }
  if (FIELD_STAFF_OFFICE_MODULES.has(moduleKey)) {
    return false;
  }
  // Unknown / future modules: fall back to normal can map.
  return canSeeModule(can, moduleKey);
}
