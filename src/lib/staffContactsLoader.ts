/* Load assignment-scoped contacts for field staff (and office if they open
   /my/contacts). Uses the user-scoped client so RLS + xos_fs_event_contacts
   enforce the assignment gate. Falls back to event_clients join when the
   view is not applied yet. */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Me } from "@/lib/auth";
import {
  filterContactsByWhen,
  groupContactsByEvent,
  sortStaffContacts,
  type StaffContactEventGroup,
  type StaffContactRow,
  type StaffContactsWhen,
} from "@/lib/staffContacts";
import { nyToday } from "@/lib/staffSchedule";

export type StaffContactsData = {
  when: StaffContactsWhen;
  today: string;
  groups: StaffContactEventGroup[];
  totalContacts: number;
  /** True when nothing was returned — either no assignments or migration pending. */
  empty: boolean;
};

type ViewRow = {
  event_client_id: string;
  event_id: string;
  event_name: string | null;
  event_date: string | null;
  archived_at: string | null;
  client_id: string;
  role: string | null;
  is_primary: boolean | null;
  first_name: string | null;
  last_name: string | null;
  cell_phone: string | null;
  email: string | null;
  organization: string | null;
};

function mapViewRow(r: ViewRow): StaffContactRow {
  return {
    eventClientId: r.event_client_id,
    eventId: r.event_id,
    eventName: r.event_name,
    eventDate: r.event_date,
    archivedAt: r.archived_at,
    clientId: r.client_id,
    role: r.role,
    isPrimary: !!r.is_primary,
    firstName: r.first_name ?? "",
    lastName: r.last_name ?? "",
    cellPhone: r.cell_phone,
    email: r.email,
    organization: r.organization,
  };
}

async function loadViaView(supabase: SupabaseClient): Promise<StaffContactRow[] | null> {
  const { data, error } = await supabase
    .from("xos_fs_event_contacts")
    .select(
      "event_client_id, event_id, event_name, event_date, archived_at, client_id, role, is_primary, first_name, last_name, cell_phone, email, organization",
    )
    .is("archived_at", null)
    .order("event_date", { ascending: true });
  if (error) {
    // View missing until 00255 is applied — fall back.
    if (/does not exist|schema cache|relation/i.test(error.message)) return null;
    return [];
  }
  return ((data ?? []) as ViewRow[]).map(mapViewRow);
}

async function loadViaJoin(supabase: SupabaseClient, me: Me): Promise<StaffContactRow[]> {
  if (!me.employeeId) return [];
  // Field staff: event_staff restrictive RLS already limits to own rows.
  // Office: they can see all assignments; still scope to their own employee id
  // so /my/contacts means "my assigned events".
  const { data: assigns } = await supabase
    .from("event_staff")
    .select("event_id")
    .eq("employee_id", me.employeeId);
  const eventIds = [...new Set((assigns ?? []).map((a) => a.event_id).filter(Boolean))] as string[];
  if (eventIds.length === 0) return [];

  const { data: events } = await supabase
    .from(me.fieldStaff ? "xos_fs_events" : "events")
    .select("id, name, event_date, archived_at")
    .in("id", eventIds)
    .is("archived_at", null);

  const eventMap = new Map(
    ((events ?? []) as { id: string; name: string | null; event_date: string | null; archived_at: string | null }[]).map(
      (e) => [e.id, e],
    ),
  );
  const visibleIds = [...eventMap.keys()];
  if (visibleIds.length === 0) return [];

  const { data: ecs } = await supabase
    .from("event_clients")
    .select(
      "id, event_id, role, is_primary, client:clients(id, first_name, last_name, cell_phone, email, organization)",
    )
    .in("event_id", visibleIds);

  type EcRow = {
    id: string;
    event_id: string;
    role: string | null;
    is_primary: boolean | null;
    client: {
      id: string;
      first_name: string | null;
      last_name: string | null;
      cell_phone: string | null;
      email: string | null;
      organization: string | null;
    } | null;
  };
  // Supabase types one-to-one embeds as arrays; normalize like fieldStaffLoader.
  const rows: StaffContactRow[] = [];
  for (const ec of (ecs ?? []) as unknown as EcRow[]) {
    const ev = eventMap.get(ec.event_id);
    const c = ec.client;
    if (!ev || !c) continue;
    rows.push({
      eventClientId: ec.id,
      eventId: ec.event_id,
      eventName: ev.name,
      eventDate: ev.event_date,
      archivedAt: ev.archived_at,
      clientId: c.id,
      role: ec.role,
      isPrimary: !!ec.is_primary,
      firstName: c.first_name ?? "",
      lastName: c.last_name ?? "",
      cellPhone: c.cell_phone,
      email: c.email,
      organization: c.organization,
    });
  }
  return rows;
}

export async function loadStaffContacts(
  supabase: SupabaseClient,
  me: Me,
  when: StaffContactsWhen,
): Promise<StaffContactsData> {
  const today = nyToday();
  const viaView = await loadViaView(supabase);
  const raw = viaView ?? (await loadViaJoin(supabase, me));
  const filtered = filterContactsByWhen(raw, when, today);
  const sorted = sortStaffContacts(filtered, today);
  const groups = groupContactsByEvent(sorted);
  return {
    when,
    today,
    groups,
    totalContacts: sorted.length,
    empty: sorted.length === 0,
  };
}
