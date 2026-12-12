"use client";

import { useState } from "react";
import SaveButton from "@/components/SaveButton";
import { saveEventListView } from "@/app/(app)/events/listActions";
import { eventListQueryString, type EventListQuery } from "@/lib/eventListV2/params";

export default function SaveViewButton({
  query,
  canShare,
}: {
  query: EventListQuery;
  canShare: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-xs font-semibold text-brand hover:underline"
      >
        + Save this view
      </button>
    );
  }

  return (
    <form
      className="flex flex-wrap items-center gap-2"
      action={async (fd) => {
        setError(null);
        try {
          await saveEventListView(fd);
          setOpen(false);
        } catch (e) {
          setError(e instanceof Error ? e.message : "Could not save view");
        }
      }}
    >
      <input type="hidden" name="query" value={eventListQueryString({ ...query, savedViewId: null })} />
      <input
        name="name"
        required
        maxLength={80}
        placeholder="View name"
        className="input w-40 text-sm"
        autoFocus
      />
      {canShare && (
        <label className="inline-flex items-center gap-1 text-xs text-zinc-600">
          <input type="checkbox" name="share" className="size-3.5 accent-brand" />
          Share with everyone
        </label>
      )}
      <SaveButton className="btn-primary px-3 py-1.5 text-xs">Save</SaveButton>
      <button type="button" className="text-xs text-zinc-500 hover:underline" onClick={() => setOpen(false)}>
        Cancel
      </button>
      {error && <span className="text-xs text-red-600">{error}</span>}
    </form>
  );
}
