"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { eventListQueryString, type EventListQuery } from "@/lib/eventListV2/params";
import type { EventListFilterOption } from "@/lib/eventListV2/types";

export default function EventsListFilters({
  query,
  statusOptions,
  venueOptions,
  crewOptions,
  typeOptions,
}: {
  query: EventListQuery;
  statusOptions: EventListFilterOption[];
  venueOptions: EventListFilterOption[];
  crewOptions: EventListFilterOption[];
  typeOptions: EventListFilterOption[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  // Editing filters on a saved view starts an ad-hoc view from its filters.
  function navigate(patch: Partial<EventListQuery>) {
    const next = { ...query, ...patch, savedViewId: null, page: 1 };
    startTransition(() => {
      router.push(`/events${eventListQueryString(next)}`);
    });
  }

  return (
    <form
      className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        navigate({
          q: String(fd.get("q") ?? ""),
          statusId: String(fd.get("status") || "") || null,
          venueId: String(fd.get("venue") || "") || null,
          crewId: String(fd.get("crew") || "") || null,
          typeId: String(fd.get("type") || "") || null,
          from: String(fd.get("from") || "") || null,
          to: String(fd.get("to") || "") || null,
        });
      }}
    >
      <input
        name="q"
        defaultValue={query.q}
        placeholder="Search events, clients, venues, crew"
        className="input min-w-0 flex-1 md:max-w-sm"
        aria-label="Search events"
      />
      <select name="status" defaultValue={query.statusId ?? ""} className="input md:w-36" aria-label="Status">
        <option value="">Status</option>
        {statusOptions.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      <select name="venue" defaultValue={query.venueId ?? ""} className="input md:w-40" aria-label="Venue">
        <option value="">Venue</option>
        {venueOptions.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      <select name="crew" defaultValue={query.crewId ?? ""} className="input md:w-36" aria-label="Crew">
        <option value="">Crew</option>
        {crewOptions.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      <select name="type" defaultValue={query.typeId ?? ""} className="input md:w-36" aria-label="Type">
        <option value="">Type</option>
        {typeOptions.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      <div className="flex items-center gap-1">
        <input
          type="date"
          name="from"
          defaultValue={query.from ?? ""}
          className="input"
          aria-label="From date"
        />
        <span className="text-xs text-zinc-400">–</span>
        <input type="date" name="to" defaultValue={query.to ?? ""} className="input" aria-label="To date" />
      </div>
      <button type="submit" className="btn-secondary px-3 py-2 text-sm" disabled={pending}>
        {pending ? "Filtering…" : "Apply"}
      </button>
    </form>
  );
}
