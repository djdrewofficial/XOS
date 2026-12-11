/* Pure helpers for the field-staff contacts list (assigned events only).
   No Supabase imports — unit-testable. */

export type StaffContactRow = {
  eventClientId: string;
  eventId: string;
  eventName: string | null;
  eventDate: string | null;
  archivedAt: string | null;
  clientId: string;
  role: string | null;
  isPrimary: boolean;
  firstName: string;
  lastName: string;
  cellPhone: string | null;
  email: string | null;
  organization: string | null;
};

export type StaffContactsWhen = "upcoming" | "past" | "all";

export function parseStaffContactsWhen(raw: string | null | undefined): StaffContactsWhen {
  if (raw === "upcoming" || raw === "past") return raw;
  return "all";
}

export function isPlannerRole(role: string | null | undefined): boolean {
  return (role ?? "").trim().toLowerCase() === "planner";
}

export function contactDisplayName(c: Pick<StaffContactRow, "firstName" | "lastName">): string {
  return `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim() || "Contact";
}

/** Upcoming = event_date >= today (NY calendar date). Past = before today. */
export function isUpcomingEventDate(eventDate: string | null | undefined, today: string): boolean {
  if (!eventDate) return true; // undated → treat as upcoming so staff still see them
  return eventDate >= today;
}

export function filterContactsByWhen(
  rows: StaffContactRow[],
  when: StaffContactsWhen,
  today: string,
): StaffContactRow[] {
  if (when === "all") return rows.filter((r) => !r.archivedAt);
  if (when === "upcoming") {
    return rows.filter((r) => !r.archivedAt && isUpcomingEventDate(r.eventDate, today));
  }
  return rows.filter((r) => !r.archivedAt && !isUpcomingEventDate(r.eventDate, today));
}

/** Sort: upcoming dates first (soonest), then past (most recent first); within an
    event, primary → non-planner → planner → name. */
export function sortStaffContacts(rows: StaffContactRow[], today: string): StaffContactRow[] {
  return [...rows].sort((a, b) => {
    const aUp = isUpcomingEventDate(a.eventDate, today) ? 0 : 1;
    const bUp = isUpcomingEventDate(b.eventDate, today) ? 0 : 1;
    if (aUp !== bUp) return aUp - bUp;
    const da = a.eventDate ?? "9999-99-99";
    const db = b.eventDate ?? "9999-99-99";
    if (da !== db) {
      if (aUp === 0) return da < db ? -1 : 1; // upcoming: soonest first
      return da > db ? -1 : 1; // past: most recent first
    }
    if (a.eventId !== b.eventId) return a.eventId < b.eventId ? -1 : 1;
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    const aPlan = isPlannerRole(a.role) ? 1 : 0;
    const bPlan = isPlannerRole(b.role) ? 1 : 0;
    if (aPlan !== bPlan) return aPlan - bPlan;
    return contactDisplayName(a).localeCompare(contactDisplayName(b));
  });
}

export type StaffContactEventGroup = {
  eventId: string;
  eventName: string | null;
  eventDate: string | null;
  contacts: StaffContactRow[];
};

export function groupContactsByEvent(rows: StaffContactRow[]): StaffContactEventGroup[] {
  const order: string[] = [];
  const map = new Map<string, StaffContactEventGroup>();
  for (const row of rows) {
    let g = map.get(row.eventId);
    if (!g) {
      g = {
        eventId: row.eventId,
        eventName: row.eventName,
        eventDate: row.eventDate,
        contacts: [],
      };
      map.set(row.eventId, g);
      order.push(row.eventId);
    }
    g.contacts.push(row);
  }
  return order.map((id) => map.get(id)!);
}
