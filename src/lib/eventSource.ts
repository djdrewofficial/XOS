/* Where event data is read from, per viewer.

   Office tiers read xos_staff_events (migration 00269): a security-definer full
   row so internal notes / pay tokens stay readable after those columns are
   revoked from authenticated on the base events table. Field staff (employee /
   marketing — see Me.fieldStaff) read the money-free definer views from
   migration 00217, which only return events they are assigned to and drop every
   price / fee / amount column. After migration 00218 the base tables are denied
   to field staff at the database level, so anything a field-staff page reads
   MUST go through here.

   Couples/hosts still query base `events` for the safe columns the client app
   names; secrets are column-revoked there.

   Deploy order: app code may land before 00269. resolveEventSource / 
   resolveOfficeEventsTable fall back to base `events` when xos_staff_events is
   missing so office pages keep working until the migration is applied. After
   00269, office reads must use the view (select * / secrets fail on base).

   The XOS Mobile app mirrors this file (src/lib/eventSource.ts there) — keep
   the view names and columns in step. */

import type { SupabaseClient } from "@supabase/supabase-js";

export type EventSource = {
  fieldStaff: boolean;
  events: "xos_staff_events" | "xos_fs_events" | "events";
  venues: "venues" | "xos_fs_venues";
  packages: "packages" | "xos_fs_packages";
  eventAddons: "event_addons" | "xos_fs_event_addons";
  eventStaff: "event_staff" | "xos_fs_event_staff";
  employees: "employees" | "xos_fs_employees";
};

export function eventSource(fieldStaff: boolean): EventSource {
  return fieldStaff
    ? {
        fieldStaff: true,
        events: "xos_fs_events",
        venues: "xos_fs_venues",
        packages: "xos_fs_packages",
        eventAddons: "xos_fs_event_addons",
        eventStaff: "xos_fs_event_staff",
        employees: "xos_fs_employees",
      }
    : {
        fieldStaff: false,
        events: "xos_staff_events",
        venues: "venues",
        packages: "packages",
        eventAddons: "event_addons",
        eventStaff: "event_staff",
        employees: "employees",
      };
}

/** Only the positive result is process-cached. A missing-view fallback is NOT
    sticky — otherwise applying 00269 while a warm Netlify instance still held
    "events" would keep breaking select * until redeploy. After the view exists,
    the next probe caches xos_staff_events for the process lifetime (no per-request
    round trip). Concurrent probes share one inflight promise. */
let officeEventsTableCache: "xos_staff_events" | undefined;
let officeEventsTableInflight: Promise<"xos_staff_events" | "events"> | null = null;

/** True when PostgREST/Postgres says the relation is missing (pre-00269). */
export function isMissingRelationError(error: { message?: string; code?: string } | null | undefined): boolean {
  if (!error) return false;
  const msg = `${error.code ?? ""} ${error.message ?? ""}`;
  return /PGRST205|42P01|does not exist|Could not find the table|schema cache/i.test(msg);
}

/** True when column privileges block a select (post-00269 on base events). */
export function isColumnPrivilegeError(error: { message?: string; code?: string } | null | undefined): boolean {
  if (!error) return false;
  const msg = `${error.code ?? ""} ${error.message ?? ""}`;
  return /42501|permission denied.*column|permission denied for column/i.test(msg);
}

/** Reset the view probe (tests). */
export function resetOfficeEventsTableCache(): void {
  officeEventsTableCache = undefined;
  officeEventsTableInflight = null;
}

/** Preferred office read relation. Falls back to base events when the 00269
    view is not deployed yet so Netlify can ship app code before the migration.
    Once the view is seen, that answer is cached for the process — no redeploy
    needed after applying 00269 (the next request re-probes and sticks on the view). */
export async function resolveOfficeEventsTable(
  supabase: SupabaseClient,
): Promise<"xos_staff_events" | "events"> {
  if (officeEventsTableCache) return officeEventsTableCache;
  if (!officeEventsTableInflight) {
    officeEventsTableInflight = (async () => {
      try {
        const { error } = await supabase.from("xos_staff_events").select("id").limit(1);
        if (isMissingRelationError(error)) return "events";
        // View exists (empty result or RLS deny still means the relation is there).
        officeEventsTableCache = "xos_staff_events";
        return "xos_staff_events";
      } finally {
        officeEventsTableInflight = null;
      }
    })();
  }
  return officeEventsTableInflight;
}

/** Like eventSource(), but resolves the office events relation with deploy fallback. */
export async function resolveEventSource(
  supabase: SupabaseClient,
  fieldStaff: boolean,
): Promise<EventSource> {
  const base = eventSource(fieldStaff);
  if (fieldStaff) return base;
  const events = await resolveOfficeEventsTable(supabase);
  return { ...base, events };
}

/** Full-row event read for staff or service-role callers.
    - Authenticated staff + 00269 → xos_staff_events (secrets).
    - Service role / pre-00269 → base events (view empty or missing).
    Hosts still cannot read secrets on either path. */
export async function selectEventRow<T = Record<string, unknown>>(
  supabase: SupabaseClient,
  eventId: string,
  select: string,
): Promise<{ data: T | null; error: { message: string; code?: string } | null }> {
  const table = await resolveOfficeEventsTable(supabase);
  if (table === "xos_staff_events") {
    const viaView = await supabase.from("xos_staff_events").select(select).eq("id", eventId).maybeSingle();
    if (!viaView.error && viaView.data) {
      return { data: viaView.data as T, error: null };
    }
    // Service role (no auth.uid) sees zero rows on the staff-gated view — use base.
    if (!viaView.error && !viaView.data) {
      const viaBase = await supabase.from("events").select(select).eq("id", eventId).maybeSingle();
      return { data: (viaBase.data as T | null) ?? null, error: viaBase.error };
    }
    if (isMissingRelationError(viaView.error)) {
      resetOfficeEventsTableCache();
      const viaBase = await supabase.from("events").select(select).eq("id", eventId).maybeSingle();
      return { data: (viaBase.data as T | null) ?? null, error: viaBase.error };
    }
    return { data: null, error: viaView.error };
  }
  const viaBase = await supabase.from("events").select(select).eq("id", eventId).maybeSingle();
  return { data: (viaBase.data as T | null) ?? null, error: viaBase.error };
}

/** Columns of xos_fs_events (migration 00217). Everything on `events` except
    money: package_price_override/locked, deposit_value, travel_fee, overtime_fee,
    overtime_hourly, discount1/2 label+amount, schedule_ack_total, pay_token, autopay_*,
    billing_terms(_count), legacy_djep_id. */
export const FS_EVENT_COLUMNS = [
  "id", "event_number", "name", "event_date", "setup_time", "start_time", "end_time",
  "guest_count", "client_id", "venue_id", "venue_room_id", "use_client_address",
  "package_id", "package_version_no", "package_description_override",
  "status_id", "event_type_id", "salesperson_id", "inquiry_source_id",
  "point_of_contact_employee_id", "journey_type_id",
  "internal_notes", "custom_fields", "planning_seeded", "planning_template_id",
  "overtime_hours", "hide_financials", "comms_paused", "demo_mode", "demo_mode_enabled_at",
  "initial_contact_date", "quote_sent_date", "contract_sent_date", "contract_due_date",
  "contract_signed_date", "booked_date",
  "decision_maker_name", "decision_maker_phone", "decision_maker_email",
  "cover_photo_url", "cover_photo_updated_by", "cover_photo_hidden_at", "cover_photo_hidden_by",
  "archived_at", "created_at", "updated_at",
] as const;

/** Events list (/events) select. Field staff get no fees on the venue/package
    embeds; salesperson comes from the names-only employees view. */
export function eventsListSelect(src: EventSource): string {
  return src.fieldStaff
    ? "*, client:clients(first_name, last_name, cell_phone, email), status:event_statuses(name, color, text_color), package:xos_fs_packages(name), venue:xos_fs_venues(name, city, state), event_type:event_types(name), salesperson:xos_fs_employees(first_name, last_name), inquiry_source:inquiry_sources(name)"
    : "*, client:clients(first_name, last_name, cell_phone, email), status:event_statuses(name, color, text_color), package:packages(name, default_price, deposit_value), venue:venues(name, city, state, setup_fee), event_type:event_types(name), salesperson:employees(first_name, last_name), inquiry_source:inquiry_sources(name)";
}

/** Calendar day-card select (lib/calendarEvents). */
export function calendarSelect(src: EventSource): string {
  return `id, name, event_date, start_time, end_time, client:clients(first_name, last_name, cell_phone), venue:${src.venues}(name, city, state), package:${src.packages}(name), event_type:event_types(name), status:event_statuses(name, color, text_color)`;
}

/** Add-on rows with the add-on name: the view carries `name` directly, the base
    table embeds the catalog row. Normalize with addonName(). */
export function addonNameSelect(src: EventSource): string {
  return src.fieldStaff ? "event_id, quantity, name" : "event_id, quantity, addon:addons(name)";
}
export function addonName(row: { name?: string | null; addon?: unknown }): string | null {
  if (row.name) return row.name;
  return (row.addon as { name?: string } | null)?.name ?? null;
}

/** Staff rows with the employee's name: the view carries names directly. */
export function staffNameSelect(src: EventSource): string {
  return src.fieldStaff
    ? "event_id, role, first_name, last_name"
    : "event_id, role, employee:employees!event_staff_employee_id_fkey(first_name, last_name)";
}
export function staffName(row: { first_name?: string | null; last_name?: string | null; employee?: unknown }): string {
  const emp = (row.employee as { first_name?: string; last_name?: string } | null) ?? row;
  return `${emp?.first_name ?? ""} ${emp?.last_name ?? ""}`.trim();
}
