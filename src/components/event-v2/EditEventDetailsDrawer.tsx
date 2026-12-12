"use client";

import { useEffect, useState } from "react";
import SaveButton from "@/components/SaveButton";
import EntityPicker from "@/components/EntityPicker";

type DateField = {
  name: string;
  label: string;
  value: string | null;
};

export default function EditEventDetailsDrawer({
  saveDetails,
  saveDates,
  addDateField,
  fields,
  bookingDates,
  venue,
  eventTypes,
}: {
  saveDetails: (formData: FormData) => Promise<void>;
  saveDates: (formData: FormData) => Promise<void>;
  addDateField?: (formData: FormData) => Promise<void>;
  fields: {
    name: string;
    event_type_id: string | null;
    event_date: string | null;
    setup_time: string | null;
    start_time: string | null;
    end_time: string | null;
    guest_count: number | null;
    venue_id: string | null;
  };
  bookingDates: DateField[];
  venue: { id: string; name: string } | null;
  eventTypes: Array<{ id: string; name: string }>;
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="btn-ghost px-3 py-1.5 text-xs font-semibold">
        Edit details
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/40" onClick={() => setOpen(false)}>
          <div
            role="dialog"
            aria-label="Edit event details"
            className="flex h-full w-full max-w-md flex-col bg-white shadow-2xl dark:bg-zinc-950"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3 dark:border-white/10">
              <h2 className="text-base font-bold text-zinc-900 dark:text-white">Edit details</h2>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-lg px-2 py-1 text-zinc-400 hover:bg-black/5 hover:text-zinc-700 dark:hover:bg-white/10"
                aria-label="Close"
              >
                ✕
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              <form action={saveDetails} className="space-y-3">
                <div>
                  <label className="label-xs">Event name</label>
                  <input name="name" defaultValue={fields.name} className="input w-full" />
                </div>
                <div>
                  <label className="label-xs">Event type</label>
                  <select name="event_type_id" defaultValue={fields.event_type_id ?? ""} className="input w-full">
                    <option value="">Select…</option>
                    {eventTypes.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label-xs">Event date</label>
                  <input type="date" name="event_date" defaultValue={fields.event_date ?? ""} className="input w-full" />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="label-xs">Setup</label>
                    <input type="time" name="setup_time" defaultValue={fields.setup_time ?? ""} className="input w-full" />
                  </div>
                  <div>
                    <label className="label-xs">Start</label>
                    <input type="time" name="start_time" defaultValue={fields.start_time ?? ""} className="input w-full" />
                  </div>
                  <div>
                    <label className="label-xs">End</label>
                    <input type="time" name="end_time" defaultValue={fields.end_time ?? ""} className="input w-full" />
                  </div>
                </div>
                <div>
                  <label className="label-xs">Guest count</label>
                  <input
                    type="number"
                    name="guest_count"
                    defaultValue={fields.guest_count ?? ""}
                    className="input w-full"
                  />
                </div>
                <div>
                  <label className="label-xs">Venue</label>
                  <EntityPicker
                    kind="venue"
                    name="venue_id"
                    defaultValue={fields.venue_id ?? venue?.id ?? undefined}
                    defaultLabel={venue?.name}
                  />
                </div>
                <SaveButton className="btn-primary w-full">Save details</SaveButton>
              </form>

              <div className="mt-8 border-t border-zinc-200 pt-4 dark:border-white/10">
                <h3 className="mb-1 text-sm font-bold text-zinc-900 dark:text-white">Booking dates</h3>
                <p className="mb-3 text-xs text-zinc-500">
                  Usually filled by actions (quote sent, contract signed). Override for imports.
                </p>
                <form action={saveDates} className="space-y-2.5">
                  {bookingDates.map((d) => (
                    <div key={d.name} className="flex items-center justify-between gap-3">
                      <label className="text-sm text-zinc-500">{d.label}</label>
                      <input type="date" name={d.name} defaultValue={d.value ?? ""} className="input w-40 py-1.5" />
                    </div>
                  ))}
                  <SaveButton className="btn-secondary mt-2 w-full">Save booking dates</SaveButton>
                </form>
                {addDateField && (
                  <form action={addDateField} className="mt-4 flex gap-2 border-t border-zinc-200 pt-3 dark:border-white/[0.06]">
                    <input name="name" placeholder="New custom date field (global)…" className="input w-full py-1.5 text-xs" />
                    <SaveButton className="btn-ghost px-3 py-1 text-xs" savedLabel="Added">
                      Add Field
                    </SaveButton>
                  </form>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
