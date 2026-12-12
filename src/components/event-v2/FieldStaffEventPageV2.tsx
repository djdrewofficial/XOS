/* Field-staff v2 event view (Phase 9). Read-only: Overview (when/where, load-in,
   notes, crew, day-of clients), Planning (run of show, playlists, timeline,
   inclusions), and Crew & Gear (gear with pack/out/in scanning, vendors).
   Money and other staff pay never appear. Client payload is first name + day-of
   contact only (gated in fieldStaffPayload). Flag-off keeps FieldStaffEventPage. */

import Link from "next/link";
import { money } from "@/lib/types";
import { displayPhone } from "@/lib/phone";
import { mapsSearchUrl } from "@/lib/staffHome";
import { scanCaseAction } from "@/app/(app)/events/gearActions";
import SaveButton from "@/components/SaveButton";
import StaffShiftClock from "@/components/StaffShiftClock";
import { DemoModeBanner } from "@/components/EventDemoMode";
import EventTabsV2, { type EventV2TabSpec } from "@/components/event-v2/EventTabsV2";
import type { FieldStaffV2Client, FieldStaffV2Crew } from "@/lib/eventPageV2/fieldStaffPayload";

const fmtTime = (t: string | null) => {
  if (!t) return "—";
  const [h, m] = t.split(":").map(Number);
  const ampm = h >= 12 ? "PM" : "AM";
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(m).padStart(2, "0")} ${ampm}`;
};

const tel = (p: string | null | undefined) => (p ? `tel:${p.replace(/[^\d+]/g, "")}` : undefined);

export type FieldStaffV2Props = {
  eventId: string;
  activeTab: "overview" | "planning" | "crew";
  event: {
    name: string | null;
    event_number: number | null;
    event_date: string | null;
    setup_time: string | null;
    start_time: string | null;
    end_time: string | null;
    guest_count: number | null;
    demo_mode?: boolean | null;
    internal_notes: string | null;
    status: { name: string; color: string; text_color: string } | null;
    venue: {
      name: string;
      address: string | null;
      city: string | null;
      state: string | null;
      zip: string | null;
      load_in_details: string | null;
      driving_notes: string | null;
      notes: string | null;
      contact_name: string | null;
      phone: string | null;
    } | null;
    venue_room: { name: string } | null;
    event_type: { name: string } | null;
    package_name: string | null;
    package_hours: number | null;
    package_description: string | null;
    use_client_address: boolean;
    vibo_link: string | null;
  };
  clients: FieldStaffV2Client[];
  crew: FieldStaffV2Crew[];
  mine: FieldStaffV2Crew[];
  planning: {
    sections: { id: string; title: string; notes: string | null; staffNotes: string | null }[];
    playlists: { id: string; title: string; songs: { id: string; title: string; artist: string | null }[] }[];
    doNotPlayText: string | null;
    doNotPlaySongs: { id: string; title: string; artist: string | null }[];
  } | null;
  gear: {
    id: string;
    quantity: number;
    notes: string | null;
    packed: boolean;
    checked_out_at: string | null;
    checked_in_at: string | null;
    label: string;
    qr_code: string | null;
  }[];
  notes: { id: string; body: string; created_at: string }[];
  logisticsNotes: { id: string; body: string }[];
  timelineFiles: { id: string; name: string; url: string | null; created_at: string }[];
  addons: { id: string; name: string | null; quantity: number; description: string | null }[];
  vendors: { id: string; role: string; notes: string | null; company_name: string | null; category: string | null }[];
  canScanGear: boolean;
  shiftClock: {
    eventStaffId: string | null;
    staffShiftId: string | null;
    mode: "in" | "out" | "none";
    enabled: boolean;
    clockedInAt: string | null;
    coveredEventNames: string[];
  } | null;
};

export default function FieldStaffEventPageV2(props: FieldStaffV2Props) {
  const {
    event,
    eventId,
    activeTab,
    clients,
    crew,
    mine,
    planning,
    gear,
    canScanGear,
    shiftClock,
    notes,
    logisticsNotes,
    timelineFiles,
    addons,
    vendors,
  } = props;
  const dateObj = event.event_date ? new Date(`${event.event_date}T12:00:00`) : null;
  const dateLong = dateObj
    ? dateObj.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })
    : "Date not set";
  const directions = event.venue
    ? mapsSearchUrl({
        address: event.venue.address,
        city: event.venue.city,
        state: event.venue.state,
        zip: event.venue.zip,
        name: event.venue.name,
      })
    : null;
  const dayOfPhone = clients.find((c) => c.is_primary)?.cell_phone ?? clients[0]?.cell_phone ?? null;

  const overview = (
    <div className="mx-auto max-w-3xl space-y-5">
      <div className="card p-4 sm:p-5">
        <h2 className="card-title">When and where</h2>
        <dl className="mt-2 space-y-2 text-sm">
          <div className="flex justify-between gap-3">
            <dt className="text-zinc-500">Date</dt>
            <dd className="text-right font-semibold">{dateLong}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-zinc-500">Setup</dt>
            <dd>{fmtTime(event.setup_time)}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-zinc-500">Event</dt>
            <dd>
              {fmtTime(event.start_time)} – {fmtTime(event.end_time)}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-zinc-500">Venue</dt>
            <dd className="text-right">
              {event.venue?.name ?? "—"}
              {event.venue_room?.name ? ` · ${event.venue_room.name}` : ""}
            </dd>
          </div>
          {event.venue && (
            <div className="flex justify-between gap-3">
              <dt className="text-zinc-500">Address</dt>
              <dd className="text-right text-xs">
                {[event.venue.address, event.venue.city, event.venue.state, event.venue.zip].filter(Boolean).join(", ") || "—"}
              </dd>
            </div>
          )}
          {!event.venue && event.use_client_address && (
            <div className="flex justify-between gap-3">
              <dt className="text-zinc-500">Address</dt>
              <dd className="text-right text-xs">
                {clients.find((c) => c.event_address)?.event_address ?? "At the client's address"}
              </dd>
            </div>
          )}
          {event.venue?.contact_name && (
            <div className="flex justify-between gap-3">
              <dt className="text-zinc-500">Venue contact</dt>
              <dd className="text-right">{event.venue.contact_name}</dd>
            </div>
          )}
          {event.venue?.phone && (
            <div className="flex justify-between gap-3">
              <dt className="text-zinc-500">Venue phone</dt>
              <dd className="text-right">
                <a href={tel(event.venue.phone)} className="text-brand hover:underline dark:text-brand-lighter">
                  {displayPhone(event.venue.phone)}
                </a>
              </dd>
            </div>
          )}
        </dl>
        {directions && (
          <a href={directions} target="_blank" rel="noreferrer" className="btn-primary mt-3 inline-flex min-h-11 items-center px-4 text-sm">
            Directions
          </a>
        )}
      </div>

      <div className="card p-4 sm:p-5">
        <h2 className="card-title">Load-in and driving</h2>
        <dl className="space-y-2 text-sm text-zinc-700 dark:text-zinc-300">
          <div>
            <dt className="label-xs">Load-in</dt>
            <dd className="whitespace-pre-wrap">{event.venue?.load_in_details || "—"}</dd>
          </div>
          <div>
            <dt className="label-xs">Driving notes</dt>
            <dd className="whitespace-pre-wrap">{event.venue?.driving_notes || "—"}</dd>
          </div>
          {event.venue?.notes && (
            <div>
              <dt className="label-xs">Venue notes</dt>
              <dd className="whitespace-pre-wrap">{event.venue.notes}</dd>
            </div>
          )}
        </dl>
        {logisticsNotes.length > 0 && (
          <ul className="mt-3 space-y-2 text-sm">
            {logisticsNotes.map((n) => (
              <li key={n.id} className="whitespace-pre-wrap rounded-lg bg-black/[0.03] p-2 dark:bg-white/[0.04]">
                {n.body}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card p-4 sm:p-5">
        <h2 className="card-title">Notes</h2>
        {event.internal_notes && (
          <p className="mb-3 whitespace-pre-wrap rounded-lg bg-amber-400/10 p-3 text-sm text-amber-900 dark:text-amber-100">
            {event.internal_notes}
          </p>
        )}
        <ul className="space-y-2 text-sm">
          {notes.map((n) => (
            <li key={n.id} className="whitespace-pre-wrap rounded-lg bg-black/[0.03] p-2 dark:bg-white/[0.04]">
              {n.body}
              <span className="ml-2 text-xs text-zinc-400">{n.created_at.slice(0, 10)}</span>
            </li>
          ))}
          {notes.length === 0 && !event.internal_notes && <li className="text-zinc-500">No notes yet.</li>}
        </ul>
      </div>

      {mine.length > 0 && (
        <div className="card p-4 sm:p-5">
          <h2 className="card-title">Your call</h2>
          <ul className="space-y-3 text-sm">
            {mine.map((s) => (
              <li key={s.id}>
                <div className="font-semibold">{s.role ?? "Staff"}</div>
                <div className="text-xs text-zinc-500">
                  {fmtTime(s.start_time ?? event.start_time)} – {fmtTime(s.end_time ?? event.end_time)}
                  {s.own_flat_wage != null && Number(s.own_flat_wage) > 0 && <> · Wage {money(Number(s.own_flat_wage))}</>}
                  {s.own_pay_type === "hourly" && s.own_hourly_rate != null && (
                    <> · ${Number(s.own_hourly_rate).toFixed(2)}/hr</>
                  )}
                </div>
                {s.notes && <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">{s.notes}</p>}
              </li>
            ))}
          </ul>
          {shiftClock && (
            <div className="mt-3">
              <StaffShiftClock
                eventStaffId={shiftClock.eventStaffId}
                staffShiftId={shiftClock.staffShiftId}
                mode={shiftClock.mode}
                enabled={shiftClock.enabled}
                clockedInAt={shiftClock.clockedInAt}
                coveredEventNames={shiftClock.coveredEventNames}
                showFixLink
              />
            </div>
          )}
        </div>
      )}

      <div className="card p-4 sm:p-5">
        <h2 className="card-title">Crew</h2>
        <ul className="divide-y divide-zinc-100 text-sm dark:divide-white/[0.06]">
          {crew.map((s) => (
            <li key={s.id} className="flex justify-between gap-3 py-2">
              <span className="font-semibold">{s.display_name}</span>
              <span className="text-zinc-500">{s.role ?? "Staff"}</span>
            </li>
          ))}
          {crew.length === 0 && <li className="py-2 text-zinc-500">No crew listed.</li>}
        </ul>
      </div>

      <div className="card p-4 sm:p-5">
        <h2 className="card-title">Clients (day of)</h2>
        <ul className="space-y-3 text-sm">
          {clients.map((c) => (
            <li key={c.id}>
              <div className="font-semibold">
                {c.first_name}
                {c.is_primary && <span className="ml-2 text-[10px] font-bold uppercase text-brand">Primary</span>}
                {c.role && <span className="ml-2 text-xs font-normal text-zinc-500">{c.role}</span>}
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {c.cell_phone && (
                  <a href={tel(c.cell_phone)} className="inline-flex min-h-11 items-center text-brand hover:underline dark:text-brand-lighter">
                    {displayPhone(c.cell_phone)}
                  </a>
                )}
                {c.email && (
                  <a href={`mailto:${c.email}`} className="inline-flex min-h-11 items-center break-all text-brand hover:underline dark:text-brand-lighter">
                    {c.email}
                  </a>
                )}
              </div>
              {c.event_address && <p className="text-xs text-zinc-500">{c.event_address}</p>}
            </li>
          ))}
          {clients.length === 0 && <li className="text-zinc-500">No clients listed.</li>}
        </ul>
      </div>
    </div>
  );

  const planningTab = (
    <div className="mx-auto max-w-3xl space-y-5">
      <div className="card p-4 sm:p-5">
        <h2 className="card-title">Run of show</h2>
        <p className="mb-3 text-xs text-zinc-500">Read-only for field staff. App links and resets are office-only.</p>
        {planning && planning.sections.length > 0 ? (
          <ol className="space-y-3 text-sm">
            {planning.sections.map((s) => (
              <li key={s.id} className="rounded-lg bg-black/[0.03] p-3 dark:bg-white/[0.04]">
                <div className="font-semibold">{s.title}</div>
                {s.notes && <p className="mt-1 whitespace-pre-wrap text-xs text-zinc-600 dark:text-zinc-400">{s.notes}</p>}
                {s.staffNotes && (
                  <p className="mt-1 whitespace-pre-wrap text-xs text-amber-800 dark:text-amber-200">{s.staffNotes}</p>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-zinc-500">No run-of-show moments yet.</p>
        )}
      </div>
      {event.vibo_link && (
        <div className="card p-4 sm:p-5">
          <h2 className="card-title">Event planner</h2>
          <a href={event.vibo_link} target="_blank" rel="noreferrer" className="text-sm text-brand hover:underline dark:text-brand-lighter">
            Open Vibo →
          </a>
        </div>
      )}
      {planning && planning.playlists.length > 0 && (
        <div className="card p-4 sm:p-5">
          <h2 className="card-title">Playlists</h2>
          <div className="space-y-3 text-sm">
            {planning.playlists.map((p) => (
              <div key={p.id}>
                <div className="font-semibold">{p.title}</div>
                {p.songs.length > 0 ? (
                  <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-xs text-zinc-600 dark:text-zinc-400">
                    {p.songs.map((s) => (
                      <li key={s.id}>
                        {s.title}
                        {s.artist ? ` · ${s.artist}` : ""}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-xs text-zinc-500">No songs yet.</p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
      {planning && (planning.doNotPlayText || planning.doNotPlaySongs.length > 0) && (
        <div className="card p-4 sm:p-5">
          <h2 className="card-title">Do not play</h2>
          {planning.doNotPlayText && <p className="whitespace-pre-wrap text-sm">{planning.doNotPlayText}</p>}
          <ul className="mt-2 space-y-1 text-sm">
            {planning.doNotPlaySongs.map((s) => (
              <li key={s.id}>
                {s.title}
                {s.artist ? ` · ${s.artist}` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="card p-4 sm:p-5">
        <h2 className="card-title">Timeline</h2>
        {timelineFiles.length === 0 && <p className="text-sm text-zinc-500">No timeline uploaded yet.</p>}
        <ul className="space-y-1 text-sm">
          {timelineFiles.map((f) => (
            <li key={f.id} className="min-w-0 break-words">
              {f.url ? (
                <a href={f.url} target="_blank" rel="noreferrer" className="text-brand hover:underline dark:text-brand-lighter">
                  {f.name}
                </a>
              ) : (
                <span>{f.name}</span>
              )}
              <span className="ml-2 text-xs text-zinc-400">{f.created_at.slice(0, 10)}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="card p-4 sm:p-5">
        <h2 className="card-title">Inclusions</h2>
        <p className="text-sm font-semibold">{event.package_name ?? "No package"}</p>
        {event.package_hours != null && <p className="text-xs text-zinc-500">{event.package_hours} hours included</p>}
        {event.package_description && (
          <p className="mt-2 whitespace-pre-wrap text-sm text-zinc-600 dark:text-zinc-400">{event.package_description}</p>
        )}
        {addons.length > 0 && (
          <ul className="mt-3 space-y-2 border-t border-zinc-100 pt-3 text-sm dark:border-white/[0.06]">
            {addons.map((a) => (
              <li key={a.id}>
                <span className="font-semibold">{a.name ?? "Add-on"}</span>
                {a.quantity > 1 && <span className="text-zinc-500"> ×{a.quantity}</span>}
                {a.description && <p className="mt-1 whitespace-pre-wrap text-xs text-zinc-600 dark:text-zinc-400">{a.description}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );

  const gearTab = (
    <div className="mx-auto max-w-3xl space-y-5">
      {canScanGear && (
        <div className="card p-4 sm:p-5">
          <h2 className="card-title">Scan case</h2>
          <form action={scanCaseAction.bind(null, eventId)} className="mt-2 flex flex-wrap items-end gap-2">
            <div className="min-w-36 flex-1">
              <label className="label-xs">Case QR</label>
              <input name="qr_code" placeholder="XS-…" required className="input min-h-11 w-full" />
            </div>
            <div>
              <label className="label-xs">Action</label>
              <select name="action" defaultValue="packed" className="input min-h-11">
                <option value="packed">Mark packed</option>
                <option value="checked_out_at">Check out</option>
                <option value="checked_in_at">Check in</option>
              </select>
            </div>
            <SaveButton className="btn-primary min-h-11 px-4 text-sm">Apply</SaveButton>
          </form>
        </div>
      )}
      <div className="card p-4 sm:p-5">
        <h2 className="card-title">Gear on this event</h2>
        <ul className="divide-y divide-zinc-100 text-sm dark:divide-white/[0.06]">
          {gear.map((g) => (
            <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
              <div className="min-w-0">
                <span className="font-semibold">{g.label}</span>
                {g.quantity > 1 && <span className="text-zinc-500"> ×{g.quantity}</span>}
                {g.qr_code && <span className="ml-2 text-[10px] text-zinc-500">{g.qr_code}</span>}
                {g.notes && <p className="text-xs text-zinc-500">{g.notes}</p>}
              </div>
              <span className={`text-xs font-semibold ${g.packed ? "text-emerald-600" : "text-zinc-400"}`}>
                {g.checked_in_at ? "In" : g.checked_out_at ? "Out" : g.packed ? "Packed" : "Not packed"}
              </span>
            </li>
          ))}
          {gear.length === 0 && <li className="py-2 text-zinc-500">No gear listed.</li>}
        </ul>
      </div>
      <div className="card p-4 sm:p-5">
        <h2 className="card-title">Vendors</h2>
        <ul className="space-y-3 text-sm">
          {vendors.map((v) => (
            <li key={v.id}>
              <span className="font-semibold">{v.company_name ?? "(unknown vendor)"}</span>
              <span className="ml-2 text-[10px] font-bold uppercase text-zinc-500">{v.role}</span>
              {v.category && <span className="ml-2 text-xs text-zinc-500">{v.category}</span>}
              {v.notes && <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">{v.notes}</p>}
            </li>
          ))}
          {vendors.length === 0 && <li className="text-zinc-500">No vendors on this event.</li>}
        </ul>
      </div>
    </div>
  );

  const tabs: EventV2TabSpec[] = [
    { id: "overview", content: overview },
    { id: "planning", content: planningTab },
    { id: "crew", content: gearTab },
  ];

  return (
    <div className="max-w-[1700px]">
      <div className="z-30 -mx-4 -mt-4 mb-5 border-b border-zinc-200 bg-white px-4 pt-4 pb-3 dark:border-white/[0.08] dark:bg-[#0b0913] md:sticky md:top-14 md:-mx-6 md:-mt-6 md:px-6">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="min-w-0 truncate text-lg font-bold text-zinc-900 dark:text-white">
              {event.name || "(unnamed event)"}
              {event.event_number != null && (
                <span className="ml-2 text-xs font-semibold text-zinc-400">#{event.event_number}</span>
              )}
            </h1>
            {event.status && (
              <span
                className="status-chip px-2.5 py-1 text-xs"
                style={{ backgroundColor: event.status.color, color: event.status.text_color }}
              >
                {event.status.name}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-zinc-500">
            <span className="text-zinc-700 dark:text-zinc-300">{dateLong}</span>
            {event.venue?.name ? ` · ${event.venue.name}` : ""}
          </p>
          <div className="mt-2 flex flex-wrap gap-2 md:hidden">
            {dayOfPhone && (
              <a href={tel(dayOfPhone)} className="btn-ghost inline-flex min-h-11 items-center px-3 text-sm">
                Call
              </a>
            )}
            {dayOfPhone && (
              <a href={`sms:${dayOfPhone.replace(/[^\d+]/g, "")}`} className="btn-ghost inline-flex min-h-11 items-center px-3 text-sm">
                Text
              </a>
            )}
            {directions && (
              <a href={directions} target="_blank" rel="noreferrer" className="btn-ghost inline-flex min-h-11 items-center px-3 text-sm">
                Directions
              </a>
            )}
          </div>
        </div>
      </div>

      {event.demo_mode && <DemoModeBanner className="mb-4" audience="staff" />}

      <EventTabsV2
        tabs={tabs}
        active={activeTab}
        basePath={`/events/${eventId}`}
      />

      <p className="mt-8 text-xs text-zinc-400">
        <Link href="/events" className="hover:underline">
          ← My events
        </Link>
      </p>
    </div>
  );
}
