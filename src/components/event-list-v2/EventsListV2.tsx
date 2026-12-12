import Link from "next/link";
import AddEventModal from "@/components/AddEventModal";
import type { EventListPageData } from "@/lib/eventListV2/types";
import { eventListQueryString } from "@/lib/eventListV2/params";
import EventsListFilters from "./EventsListFilters";
import EventsListTable from "./EventsListTable";
import SaveViewButton from "./SaveViewButton";
import { deleteEventListView } from "@/app/(app)/events/listActions";

export default function EventsListV2({ data }: { data: EventListPageData }) {
  const { query, rows, totalMatched, viewCounts, moneyFree } = data;
  const showingFrom = totalMatched === 0 ? 0 : (query.page - 1) * query.pageSize + 1;
  const showingTo = Math.min(query.page * query.pageSize, totalMatched);
  const totalPages = Math.max(1, Math.ceil(totalMatched / query.pageSize));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">Events</h1>
          <p className="mt-0.5 text-sm text-zinc-500">{data.todayLabel}</p>
        </div>
        <div className="flex items-center gap-3">
          <Link
            href={
              query.showArchived
                ? `/events${eventListQueryString({ ...query, showArchived: false, page: 1 })}`
                : `/events${eventListQueryString({ ...query, showArchived: true, page: 1 })}`
            }
            className="rounded-lg border border-zinc-200 px-3 py-2 text-xs font-semibold text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            {query.showArchived ? "← Active events" : "Show archived"}
          </Link>
          {!moneyFree && (
            <AddEventModal className="btn-primary px-4 py-2 text-sm">+ Add event</AddEventModal>
          )}
        </div>
      </div>

      {/* View chips: one scrolling strip on phones, wrapping on md+ */}
      <div className="-mx-4 flex items-center gap-2 overflow-x-auto px-4 pb-1 md:mx-0 md:flex-wrap md:overflow-visible md:px-0 md:pb-0">
        {viewCounts.map((v) => {
          const active = v.active;
          return (
            <span key={v.id} className="inline-flex shrink-0 items-center">
              <Link
                href={v.href}
                title={v.isShared ? "Shared view" : undefined}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? "bg-brand text-white shadow-sm"
                    : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
                } ${v.isOwn ? "rounded-r-none pr-2" : ""}`}
              >
                {v.id === "needs_attention" && (
                  <span aria-hidden className={active ? "text-amber-200" : "text-amber-600"}>
                    ▲
                  </span>
                )}
                {v.label}
                {v.count != null && (
                  <span className={active ? "text-white/80" : "text-zinc-500"}>({v.count})</span>
                )}
              </Link>
              {v.isOwn && (
                <form action={deleteEventListView}>
                  <input type="hidden" name="id" value={v.id.replace(/^saved:/, "")} />
                  <button
                    type="submit"
                    aria-label={`Delete view ${v.label}`}
                    title="Delete this view"
                    className={`rounded-r-full py-1.5 pl-1 pr-2.5 text-xs font-semibold ${
                      active
                        ? "bg-brand text-white/80 hover:text-white"
                        : "bg-zinc-100 text-zinc-400 hover:bg-zinc-200 hover:text-red-600 dark:bg-zinc-800 dark:hover:bg-zinc-700"
                    }`}
                  >
                    ×
                  </button>
                </form>
              )}
            </span>
          );
        })}
      </div>
      {!moneyFree && <SaveViewButton query={query} canShare={data.canShareViews} />}

      <EventsListFilters
        query={query}
        statusOptions={data.statusOptions}
        venueOptions={data.venueOptions}
        crewOptions={data.crewOptions}
        typeOptions={data.typeOptions}
      />

      <div className="flex items-center justify-between text-xs text-zinc-500">
        <span>
          Sorted by{" "}
          {query.sort === "name"
            ? "name"
            : query.sort === "date_desc" || query.view === "past"
              ? "date, newest first"
              : "date"}
        </span>
        <span>
          Showing {showingFrom}–{showingTo} of {totalMatched}
        </span>
      </div>

      <EventsListTable rows={rows} view={query.view} todayYmd={data.todayYmd} moneyFree={moneyFree} />

      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-2 pt-2">
          {query.page > 1 && (
            <Link
              href={`/events${eventListQueryString({ ...query, page: query.page - 1 })}`}
              className="btn-secondary px-3 py-1.5 text-xs"
            >
              ← Prev
            </Link>
          )}
          <span className="text-xs text-zinc-500">
            Page {query.page} of {totalPages}
          </span>
          {query.page < totalPages && (
            <Link
              href={`/events${eventListQueryString({ ...query, page: query.page + 1 })}`}
              className="btn-secondary px-3 py-1.5 text-xs"
            >
              Next →
            </Link>
          )}
        </div>
      )}

      {!moneyFree && (
        <p className="text-[11px] text-zinc-400">
          Money on venue-paid rows shows collected of total and is not flagged as overdue.
        </p>
      )}
    </div>
  );
}
