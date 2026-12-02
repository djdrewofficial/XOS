/* Event page for FIELD STAFF (employee / marketing tier): assigned events only,
   money-free. Data comes from fieldStaffLoader (the xos_fs_* views). No Booking
   or Comms tab, no prices, fees, balances or payments anywhere; the Staff tab
   shows the viewer's OWN wage only. The office event page (page.tsx) is
   unchanged. */

import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Me } from "@/lib/auth";
import { money } from "@/lib/types";
import UrlTabs from "@/components/UrlTabs";
import BookingHelperBar from "@/components/BookingHelperBar";
import StaffShiftClock from "@/components/StaffShiftClock";
import { DoNotPlayPanel, EventPlaylistsPanel, EventSectionNotes } from "@/components/planner/SectionMomentNotes";
import { DemoModeBanner } from "@/components/EventDemoMode";
import { addEventNote } from "../actions";
import {
  findOpenPunch,
  formatHm,
  formatNyDateLong,
  nyToday,
  openPunchInAt,
  pickClockInAssignment,
  type StaffHomeAssignment,
} from "@/lib/staffHome";
import { loadOwnPunches } from "@/lib/loadOwnPunches";
import { FIELD_STAFF_TABS, loadFieldStaffEvent, type FieldStaffTab } from "./fieldStaffLoader";

/** Catalog descriptions may be rich text — show them as plain text (no raw HTML). */
const plain = (html: string | null | undefined) =>
  (html ?? "").replace(/<br\s*\/?>|<\/p>|<\/li>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").trim();

const tel = (p: string | null | undefined) => (p ? `tel:${p.replace(/[^\d+]/g, "")}` : undefined);

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-zinc-500">{label}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}

export default async function FieldStaffEventPage({
  supabase,
  me,
  id,
  tab,
}: {
  supabase: SupabaseClient;
  me: Me;
  id: string;
  tab?: string;
}) {
  const activeTab: FieldStaffTab = (FIELD_STAFF_TABS as readonly string[]).includes(tab ?? "")
    ? (tab as FieldStaffTab)
    : "client";
  const data = await loadFieldStaffEvent(supabase, me, id, activeTab);
  if (!data) notFound();
  const t = await getTranslations("fieldEvent");
  const locale = await getLocale();
  const fmtTime = (time: string | null) => formatHm(time, locale) || "—";
  const { event, clients, staff, addons, vendors, equipment, notes, files, planner } = data;
  const canEdit = me.can.events === "edit";
  const dateLabel = event.event_date ? formatNyDateLong(event.event_date, locale) : t("dateNotSet");
  const mine = staff.filter((s) => s.employee_id === me.employeeId);
  const internalNotes = notes.filter((n) => n.kind !== "logistics");
  const logisticsNotes = notes.filter((n) => n.kind === "logistics");
  const venue = event.venue;
  const clientList = clients.length
    ? clients
    : event.client
      ? [{ id: event.client.id, role: null, is_primary: true, client: event.client }]
      : [];

  const clientTab = (
    <div className="grid gap-5 lg:grid-cols-2">
      {clientList.map((ec) => {
        const c = ec.client;
        if (!c) return null;
        return (
          <div key={ec.id} className="card p-5">
            <h2 className="text-base font-bold text-zinc-900 dark:text-white">
              {`${c.first_name} ${c.last_name}`.trim()}
              {ec.is_primary && <span className="ml-2 chip bg-brand/10 text-brand dark:text-brand-lighter">{t("primary")}</span>}
            </h2>
            {ec.role && <p className="text-xs text-zinc-500">{ec.role}</p>}
            <dl className="mt-3 space-y-1 text-sm">
              {c.organization && <Row label={t("organization")}>{c.organization}</Row>}
              <Row label={t("cell")}>{c.cell_phone ? <a href={tel(c.cell_phone)} className="text-brand hover:underline">{c.cell_phone}</a> : "—"}</Row>
              <Row label={t("email")}>{c.email ? <a href={`mailto:${c.email}`} className="text-brand hover:underline">{c.email}</a> : "—"}</Row>
              {event.use_client_address && c.mailing_address && <Row label={t("address")}>{c.mailing_address}</Row>}
            </dl>
          </div>
        );
      })}
      {clientList.length === 0 && <p className="text-sm text-zinc-500">{t("noClient")}</p>}
    </div>
  );

  const detailsTab = (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="card p-5">
        <h2 className="card-title">{t("eventDetails")}</h2>
        <dl className="space-y-1 text-sm">
          <Row label={t("type")}>{event.event_type?.name ?? "—"}</Row>
          <Row label={t("name")}>{event.name || "—"}</Row>
          <Row label={t("date")}>{event.event_date ? dateLabel : "—"}</Row>
          <Row label={t("setup")}>{fmtTime(event.setup_time)}</Row>
          <Row label={t("startEnd")}>{fmtTime(event.start_time)} / {fmtTime(event.end_time)}</Row>
          <Row label={t("guests")}>{event.guest_count ?? "—"}</Row>
        </dl>
      </div>
      <div className="card p-5">
        <h2 className="card-title">{t("venue")}</h2>
        {venue ? (
          <dl className="space-y-1 text-sm">
            <Row label={t("name")}>{venue.name}</Row>
            {event.venue_room?.name && <Row label={t("room")}>{event.venue_room.name}</Row>}
            <Row label={t("address")}>
              {[venue.address, venue.city, venue.state, venue.zip].filter(Boolean).join(", ") || "—"}
            </Row>
            {venue.contact_name && <Row label={t("contact")}>{venue.contact_name}</Row>}
            {venue.phone && <Row label={t("phone")}><a href={tel(venue.phone)} className="text-brand hover:underline">{venue.phone}</a></Row>}
          </dl>
        ) : (
          <p className="text-sm text-zinc-500">{event.use_client_address ? t("atClientAddress") : t("noVenue")}</p>
        )}
      </div>
    </div>
  );

  // Inclusions only — what's being delivered, never what it costs.
  const financialsTab = (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="card p-5">
        <h2 className="card-title">{t("package")}</h2>
        <p className="font-semibold">{event.package?.name ?? t("noPackage")}</p>
        {event.package?.included_hours != null && (
          <p className="text-xs text-zinc-500">{t("hoursIncluded", { count: event.package.included_hours })}</p>
        )}
        {(event.package_description_override ?? event.package?.description) && (
          <p className="mt-2 whitespace-pre-wrap text-sm text-zinc-600 dark:text-zinc-400">
            {plain(event.package_description_override ?? event.package?.description)}
          </p>
        )}
      </div>
      <div className="card p-5">
        <h2 className="card-title">{t("addOns")}</h2>
        {addons.length === 0 && <p className="text-sm text-zinc-500">{t("noAddOns")}</p>}
        <ul className="space-y-3 text-sm">
          {addons.map((a) => (
            <li key={a.id}>
              <span className="font-semibold">{a.name ?? t("addon")}</span>
              {a.quantity > 1 && <span className="text-zinc-500"> ×{a.quantity}</span>}
              {a.description && (
                <p className="mt-1 whitespace-pre-wrap text-xs text-zinc-600 dark:text-zinc-400">{plain(a.description)}</p>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );

  const [{ data: staffFeat }, { data: clockSettings }, punches, { data: todayAssignRows }] =
    await Promise.all([
      supabase.from("staff_settings").select("feat_check_in_out").eq("id", true).maybeSingle(),
      supabase.from("time_clock_settings").select("enabled").eq("id", true).maybeSingle(),
      me.employeeId ? loadOwnPunches(supabase, me.employeeId) : Promise.resolve([]),
      me.employeeId
        ? supabase
            .from("xos_fs_event_staff")
            .select(
              "id, role, start_time, end_time, event:xos_fs_events(id, name, event_date, setup_time, start_time, end_time, archived_at)",
            )
            .eq("employee_id", me.employeeId)
        : Promise.resolve({ data: [] as unknown[] }),
    ]);
  const clockEnabled = staffFeat?.feat_check_in_out !== false && clockSettings?.enabled !== false;
  const openRef = findOpenPunch(punches);
  const openStaffId = openRef?.kind === "event" ? openRef.eventStaffId : null;
  const openShiftId = openRef?.kind === "shift" ? openRef.staffShiftId : null;
  const openInAt = openRef ? openPunchInAt(punches, openRef) : null;

  const today = nyToday();
  type TodayRow = {
    id: string;
    role: string | null;
    start_time: string | null;
    end_time: string | null;
    event: {
      id: string;
      name: string | null;
      event_date: string | null;
      setup_time: string | null;
      start_time: string | null;
      end_time: string | null;
      archived_at: string | null;
    } | null;
  };
  const todayAssignments: StaffHomeAssignment[] = ((todayAssignRows ?? []) as unknown as TodayRow[])
    .filter((r) => r.event && r.event.event_date === today && !r.event.archived_at)
    .map((r) => ({
      eventStaffId: r.id,
      eventId: r.event!.id,
      eventDate: r.event!.event_date!,
      role: r.role,
      assignStart: r.start_time,
      assignEnd: r.end_time,
      eventSetup: r.event!.setup_time,
      eventStart: r.event!.start_time,
      eventEnd: r.event!.end_time,
      eventName: r.event!.name,
    }));
  const clockInTarget = pickClockInAssignment(todayAssignments);
  const thisEventIsToday = event.event_date === today;
  const openAssignRow = openStaffId
    ? ((todayAssignRows ?? []) as unknown as TodayRow[]).find((r) => r.id === openStaffId)
    : null;
  const coveredNames: string[] = [];
  if (openStaffId) {
    const openName = openAssignRow?.event?.name || (mine.some((s) => s.id === openStaffId) ? event.name : null) || t("eventFallback");
    coveredNames.push(openName || t("eventFallback"));
    for (const a of todayAssignments) {
      const n = a.eventName || t("eventFallback");
      if (!coveredNames.includes(n)) coveredNames.push(n);
    }
  } else if (openShiftId) {
    coveredNames.push(t("generalShift"));
  }

  // Clock in only on today's event pages when nothing else is open.
  // Clock out while any punch is open (event or general shift).
  const shiftMode: "in" | "out" | "none" = openRef
    ? "out"
    : thisEventIsToday && clockInTarget
      ? "in"
      : "none";
  const shiftTargetId = openStaffId ?? (thisEventIsToday && !openShiftId ? clockInTarget?.eventStaffId ?? null : null);

  const staffTab = (
    <div className="space-y-5">
      {mine.length > 0 && (
        <div className="card p-5">
          <h2 className="card-title">{t("myAssignment")}</h2>
          <ul className="mb-4 space-y-3 text-sm">
            {mine.map((s) => (
              <li key={s.id}>
                <div className="font-semibold">{s.role ?? t("staff")}</div>
                <div className="text-xs text-zinc-500">
                  {fmtTime(s.start_time ?? event.start_time)} – {fmtTime(s.end_time ?? event.end_time)}
                  {s.flat_wage != null && Number(s.flat_wage) > 0 && (
                    <> · {t("wage")} {money(Number(s.flat_wage), locale)}</>
                  )}
                  {s.pay_type === "hourly" && s.hourly_rate_override != null && (
                    <> · ${Number(s.hourly_rate_override).toFixed(2)}{t("perHour")}</>
                  )}
                </div>
                {s.notes && <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">{s.notes}</p>}
              </li>
            ))}
          </ul>
          <StaffShiftClock
            eventStaffId={shiftTargetId}
            staffShiftId={openShiftId}
            mode={shiftMode}
            enabled={clockEnabled}
            clockedInAt={openInAt}
            coveredEventNames={openRef ? coveredNames : []}
            showFixLink
          />
        </div>
      )}
      <div className="card overflow-hidden">
        <table className="w-full text-sm">
          <thead className="table-head">
            <tr>
              <th className="px-4 py-2">{t("name")}</th>
              <th className="px-4 py-2">{t("role")}</th>
              <th className="px-4 py-2">{t("time")}</th>
            </tr>
          </thead>
          <tbody>
            {staff.map((s) => (
              <tr key={s.id} className="row">
                <td className="px-4 py-2">
                  {s.stage_name || `${s.first_name ?? ""} ${s.last_name ?? ""}`.trim() || t("staff")}
                </td>
                <td className="px-4 py-2">{s.role ?? "—"}</td>
                <td className="px-4 py-2 whitespace-nowrap">
                  {fmtTime(s.start_time ?? event.start_time)} – {fmtTime(s.end_time ?? event.end_time)}
                </td>
              </tr>
            ))}
            {staff.length === 0 && (
              <tr><td colSpan={3} className="px-4 py-6 text-center text-zinc-500">{t("noStaffAssigned")}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );

  const vendorsTab = (
    <div className="grid gap-5 lg:grid-cols-2">
      {vendors.map((v) => (
        <div key={v.id} className="card p-5">
          <h2 className="text-base font-bold text-zinc-900 dark:text-white">{v.vendor?.company_name ?? t("unknownVendor")}</h2>
          <div className="mt-0.5 flex items-center gap-1.5">
            <span className="rounded bg-black/[0.07] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-zinc-700 dark:bg-white/10 dark:text-zinc-300">{v.role}</span>
            {v.vendor?.category && <span className="text-xs text-zinc-500">{v.vendor.category}</span>}
          </div>
          {v.notes && <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-400">{v.notes}</p>}
        </div>
      ))}
      {vendors.length === 0 && <p className="text-sm text-zinc-500">{t("noVendors")}</p>}
    </div>
  );

  const logisticsTab = (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="card p-5">
        <h2 className="card-title">{t("equipment")}</h2>
        {equipment.length === 0 && <p className="text-sm text-zinc-500">{t("noEquipment")}</p>}
        <ul className="divide-y divide-zinc-100 text-sm dark:divide-white/[0.06]">
          {equipment.map((r) => (
            <li key={r.id} className="flex items-center justify-between py-2">
              <span>
                {r.item?.name ?? r.system?.name ?? "?"}
                {r.quantity > 1 && <span className="text-zinc-500"> ×{r.quantity}</span>}
                {r.notes && <span className="block text-xs text-zinc-500">{r.notes}</span>}
              </span>
              <span className={`text-xs font-semibold ${r.packed ? "text-emerald-600" : "text-zinc-400"}`}>{r.packed ? t("packed") : t("notPacked")}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="card p-5">
        <h2 className="card-title">{t("loadInDriving")}</h2>
        <dl className="space-y-2 text-sm">
          <div><dt className="label-xs">{t("loadIn")}</dt><dd className="whitespace-pre-wrap">{venue?.load_in_details || "—"}</dd></div>
          <div><dt className="label-xs">{t("drivingNotes")}</dt><dd className="whitespace-pre-wrap">{venue?.driving_notes || "—"}</dd></div>
          {venue?.notes && <div><dt className="label-xs">{t("venueNotes")}</dt><dd className="whitespace-pre-wrap">{venue.notes}</dd></div>}
        </dl>
        {logisticsNotes.length > 0 && (
          <ul className="mt-4 space-y-2 text-sm">
            {logisticsNotes.map((n) => (
              <li key={n.id} className="rounded-lg bg-black/[0.03] p-2 dark:bg-white/[0.04]">{n.body}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );

  const documentsTab = (
    <div className="card max-w-2xl p-5">
      <h2 className="card-title">{t("timeline")}</h2>
      {files.length === 0 && <p className="text-sm text-zinc-500">{t("noTimeline")}</p>}
      <ul className="space-y-1 text-sm">
        {files.map((f) => (
          <li key={f.id}>
            {f.url ? (
              <a href={f.url} target="_blank" rel="noreferrer" className="text-brand hover:underline">📄 {f.name}</a>
            ) : (
              <span>📄 {f.name}</span>
            )}
            <span className="ml-2 text-xs text-zinc-400">{f.created_at.slice(0, 10)}</span>
          </li>
        ))}
      </ul>
    </div>
  );

  const viboLink = (event.custom_fields ?? {}).vibo_link as string | undefined;
  const notesTab = (
    <div className="max-w-3xl space-y-6">
      {planner && event.planning_seeded && (
        <div className="card p-5">
          <h2 className="card-title">
            {t("eventPlanner")}
            {event.demo_mode && (
              <span className="ml-2 rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">{t("demo")}</span>
            )}
          </h2>
          {event.demo_mode && (
            <p className="mb-2 text-sm text-amber-800 dark:text-amber-200">{t("sampleData")}</p>
          )}
          <EventSectionNotes eventId={id} sections={planner.sections} canEdit={canEdit} />
        </div>
      )}
      {!event.planning_seeded && viboLink && (
        <div className="card p-5">
          <h2 className="card-title">{t("eventPlanner")}</h2>
          <a href={viboLink} target="_blank" rel="noreferrer" className="text-sm text-brand hover:underline">{t("openVibo")}</a>
        </div>
      )}
      {planner && planner.playlists.length > 0 && <EventPlaylistsPanel playlists={planner.playlists} />}
      {planner && (event.planning_seeded || planner.doNotPlaySongs.length > 0 || planner.doNotPlayText) && (
        <DoNotPlayPanel eventId={id} text={planner.doNotPlayText} songs={planner.doNotPlaySongs} canEdit={canEdit} />
      )}
      <div className="card p-5">
        <h2 className="card-title">{t("notes")}</h2>
        {canEdit && (
          <form action={addEventNote.bind(null, id)} className="mb-4 flex gap-2">
            <input name="body" placeholder={t("addNote")} className="input w-full" />
            <button className="btn-primary px-5">{t("add")}</button>
          </form>
        )}
        {event.internal_notes && (
          <p className="mb-3 rounded-lg bg-amber-400/10 p-3 text-sm text-amber-900 dark:text-amber-100">{event.internal_notes}</p>
        )}
        <ul className="space-y-2 text-sm">
          {internalNotes.map((n) => (
            <li key={n.id} className="rounded-lg bg-black/[0.03] p-2 dark:bg-white/[0.04]">
              {n.body}
              <span className="ml-2 text-xs text-zinc-400">{n.created_at.slice(0, 10)}</span>
            </li>
          ))}
          {internalNotes.length === 0 && !event.internal_notes && <li className="text-zinc-500">{t("noNotes")}</li>}
        </ul>
      </div>
    </div>
  );

  const primary = clientList[0]?.client ?? null;

  return (
    <div className="max-w-[1700px]">
      <div className="sticky top-14 z-30 -mx-4 -mt-4 mb-5 border-b border-zinc-200 bg-white/85 px-4 pt-4 pb-3 backdrop-blur-xl dark:border-white/[0.08] dark:bg-[#0b0913]/90 md:-mx-6 md:-mt-6 md:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="truncate text-lg font-bold text-zinc-900 dark:text-white">
              {event.name || t("unnamedEvent")}
              {event.event_number && <span className="ml-2 text-xs font-semibold text-zinc-400 dark:text-zinc-600">#{event.event_number}</span>}
              {event.demo_mode && (
                <span className="ml-2 rounded bg-amber-500 px-1.5 py-0.5 align-middle text-[11px] font-semibold uppercase tracking-wide text-white">
                  {t("demoMode")}
                </span>
              )}
            </h1>
            <p className="text-xs text-zinc-500">
              {dateLabel}
              {" · "}{t("client")}: <span className="text-zinc-700 dark:text-zinc-300">{primary ? `${primary.first_name} ${primary.last_name}`.trim() : "—"}</span>
              {" · "}{t("venue")}: <span className="text-zinc-700 dark:text-zinc-300">{venue?.name ?? "—"}</span>
            </p>
          </div>
          {event.status && (
            <span className="status-chip px-3 py-1.5 text-sm" style={{ backgroundColor: event.status.color, color: event.status.text_color }}>
              {event.status.name}
            </span>
          )}
        </div>
      </div>

      {event.demo_mode && <DemoModeBanner className="mb-4" audience="staff" />}

      {data.helpers.length > 0 && (
        <BookingHelperBar
          eventId={id}
          statusId={event.status_id}
          helpers={data.helpers}
          ranHelperIds={data.ranHelperIds}
          hasPayments={data.hasPayments}
        />
      )}

      <div className="mb-5 grid gap-4 lg:grid-cols-2">
        <div className="card p-4">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="card-title mb-0">{t("eventDetails")}</h2>
            {event.event_number && <span className="text-[10px] font-bold text-zinc-400 dark:text-zinc-600">{t("eventId")}: {event.event_number}</span>}
          </div>
          <dl className="space-y-1 text-sm">
            <Row label={`${t("type")}:`}>{event.event_type?.name ?? "—"}</Row>
            <Row label={`${t("setup")}:`}>{fmtTime(event.setup_time)}</Row>
            <Row label={`${t("times")}:`}>{fmtTime(event.start_time)} / {fmtTime(event.end_time)}</Row>
          </dl>
        </div>
        <div className="card p-4">
          <h2 className="card-title">{t("statusDetails")}</h2>
          <dl className="space-y-1 text-sm">
            <Row label={`${t("salesperson")}:`}>{event.salesperson ? `${event.salesperson.first_name} ${event.salesperson.last_name}` : "—"}</Row>
            <Row label={`${t("status")}:`}>{event.status?.name ?? "—"}</Row>
          </dl>
        </div>
      </div>

      <UrlTabs
        active={activeTab}
        basePath={`/events/${id}`}
        tabs={[
          { id: "client", label: t("client"), badge: clientList.length, content: clientTab },
          { id: "details", label: t("details"), content: detailsTab },
          { id: "financials", label: t("inclusions"), content: financialsTab },
          { id: "staff", label: t("staff"), badge: staff.length, content: staffTab },
          { id: "vendors", label: t("vendors"), badge: vendors.length, content: vendorsTab },
          { id: "logistics", label: t("logistics"), content: logisticsTab },
          { id: "documents", label: t("documents"), content: documentsTab },
          { id: "notes", label: t("notes"), content: notesTab },
        ]}
      />

      <p className="mt-8 text-xs text-zinc-400">
        <Link href="/events" className="hover:underline">{t("backMyEvents")}</Link>
      </p>
    </div>
  );
}
