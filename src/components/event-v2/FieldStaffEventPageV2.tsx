/* Field-staff v2 event view (Phase 9). Read-only essentials: Overview, Planning,
   and own gear with pack/out/in scanning when the viewer may touch the event.
   Money and other staff pay never appear. Client payload is first name + day-of
   contact only (gated in fieldStaffPayload). Flag-off keeps FieldStaffEventPage. */

import Link from "next/link";
import type { Me } from "@/lib/auth";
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
  me: Me;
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
      phone: string | null;
    } | null;
    venue_room: { name: string } | null;
    event_type: { name: string } | null;
    package_name: string | null;
  };
  clients: FieldStaffV2Client[];
  crew: FieldStaffV2Crew[];
  mine: FieldStaffV2Crew[];
  planning: {
    sections: { id: string; title: string; notes: string | null; staffNotes: string | null }[];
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
  const { event, eventId, activeTab, clients, crew, mine, planning, gear, canScanGear, shiftClock } = props;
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
        </dl>
        {directions && (
          <a href={directions} target="_blank" rel="noreferrer" className="btn-primary mt-3 inline-flex min-h-11 items-center px-4 text-sm">
            Directions
          </a>
        )}
      </div>

      <div className="card p-4 sm:p-5">
        <h2 className="card-title">Load-in notes</h2>
        <p className="whitespace-pre-wrap text-sm text-zinc-700 dark:text-zinc-300">
          {event.venue?.load_in_details || event.venue?.driving_notes || event.venue?.notes || "No load-in notes."}
        </p>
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
              {c.cell_phone && (
                <a href={tel(c.cell_phone)} className="text-brand hover:underline dark:text-brand-lighter">
                  {displayPhone(c.cell_phone)}
                </a>
              )}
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
      {event.package_name && (
        <div className="card p-4 sm:p-5">
          <h2 className="card-title">Package</h2>
          <p className="text-sm font-semibold">{event.package_name}</p>
        </div>
      )}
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
        tabs={tabs.map((t) => ({
          ...t,
          // Remap crew label visually: EventTabsV2 uses EVENT_V2_TAB_LABELS ("Crew & Gear")
        }))}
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
