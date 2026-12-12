import Link from "next/link";
import { Fragment } from "react";
import { groupEventRows } from "@/lib/eventListV2/grouping";
import type { EventListRow } from "@/lib/eventListV2/types";
import type { BuiltinViewId } from "@/lib/eventListV2/views";

function StatusPill({ row }: { row: EventListRow }) {
  if (!row.statusName) {
    return (
      <span className="inline-flex shrink-0 whitespace-nowrap rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700 dark:bg-red-950/40 dark:text-red-300">
        No status
      </span>
    );
  }
  const bg = row.statusColor || "#e4e4e7";
  const fg = row.statusFg || "#18181b";
  return (
    <span
      className="inline-flex max-w-full truncate rounded-full px-2 py-0.5 text-xs font-semibold"
      style={{ backgroundColor: bg, color: fg }}
    >
      {row.statusName}
    </span>
  );
}

function CrewCell({ row }: { row: EventListRow }) {
  if (!row.crew.length) {
    return (
      <span className="inline-flex rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700 dark:bg-red-950/40 dark:text-red-300">
        Unassigned
      </span>
    );
  }
  const first = row.crew[0];
  const extra = row.crew.length - 1;
  return (
    <div className="flex items-center gap-2">
      <span className="flex size-7 items-center justify-center rounded-full bg-brand/15 text-[10px] font-bold text-brand">
        {first.initials}
      </span>
      <div className="min-w-0">
        <div className="truncate text-sm font-medium text-zinc-800 dark:text-zinc-100">
          {first.firstName} {first.lastName}
        </div>
        {extra > 0 && (
          <div className="text-[11px] text-zinc-500">
            +{extra} more · {row.crew.length} people
          </div>
        )}
      </div>
    </div>
  );
}

function AttentionChips({ row }: { row: EventListRow }) {
  if (!row.attentionChips.length) return <span className="text-zinc-300">—</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {row.attentionChips.map((c) => (
        <span
          key={c.key}
          className="inline-flex rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 dark:bg-amber-950/50 dark:text-amber-200"
        >
          {c.label}
        </span>
      ))}
    </div>
  );
}

function MoneyCell({ row }: { row: EventListRow }) {
  if (row.money.kind === "hidden" || !row.money.label) return <span className="text-zinc-400">—</span>;
  if (row.money.label === "Paid in full") {
    return <span className="text-sm font-semibold text-emerald-700 dark:text-emerald-400">Paid in full</span>;
  }
  return (
    <span
      className={`text-sm font-medium ${
        row.money.emphasize ? "text-amber-700 dark:text-amber-400" : "text-zinc-700 dark:text-zinc-200"
      }`}
    >
      {row.money.label}
    </span>
  );
}

function RowCells({ row }: { row: EventListRow }) {
  return (
    <>
      <td className="px-3 py-3 align-top">
        <div className="text-sm font-semibold text-zinc-900 dark:text-white">{row.dateLabel}</div>
        <div className="text-[11px] text-zinc-500">{row.relativeLabel}</div>
      </td>
      <td className="px-3 py-3 align-top">
        <Link href={`/events/${row.id}`} className="text-sm font-semibold text-zinc-900 hover:text-brand dark:text-white">
          {row.name}
        </Link>
        <div className="text-[11px] text-zinc-500">{row.eventType ?? "—"}</div>
      </td>
      <td className="px-3 py-3 align-top">
        <div className="text-sm text-zinc-800 dark:text-zinc-100">{row.clientName ?? "—"}</div>
        <div className="text-[11px] text-zinc-500">{row.clientPhone || "—"}</div>
      </td>
      <td className="px-3 py-3 align-top text-sm text-zinc-700 dark:text-zinc-200">{row.venueName ?? "—"}</td>
      <td className="px-3 py-3 align-top">
        <StatusPill row={row} />
      </td>
      <td className="px-3 py-3 align-top">
        <MoneyCell row={row} />
      </td>
      <td className="px-3 py-3 align-top">
        <CrewCell row={row} />
      </td>
      <td className="px-3 py-3 align-top">
        <AttentionChips row={row} />
      </td>
    </>
  );
}

function MobileCard({ row }: { row: EventListRow }) {
  return (
    <Link
      href={`/events/${row.id}`}
      className={`block border-b border-zinc-100 p-4 dark:border-zinc-800 ${
        row.needsAttention ? "border-l-2 border-l-amber-400 bg-amber-50/40 dark:bg-amber-950/20" : ""
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-xs font-semibold text-zinc-500">
            {row.dateLabel} · {row.relativeLabel}
          </div>
          <div className="mt-0.5 text-sm font-bold text-zinc-900 dark:text-white">{row.name}</div>
          <div className="text-xs text-zinc-500">
            {[row.eventType, row.clientName, row.venueName].filter(Boolean).join(" · ")}
          </div>
          {row.clientPhone && <div className="text-xs text-zinc-500">{row.clientPhone}</div>}
        </div>
        <StatusPill row={row} />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        <MoneyCell row={row} />
        <span className="text-zinc-300">·</span>
        <CrewCell row={row} />
      </div>
      {row.attentionChips.length > 0 && (
        <div className="mt-2">
          <AttentionChips row={row} />
        </div>
      )}
    </Link>
  );
}

export default function EventsListTable({
  rows,
  view,
  todayYmd,
  moneyFree,
}: {
  rows: EventListRow[];
  view: BuiltinViewId | string;
  todayYmd: string;
  moneyFree: boolean;
}) {
  const groups = groupEventRows(
    rows.map((r) => ({
      ...r,
      event_date: r.eventDate,
    })),
    { todayYmd, view },
  );

  if (!rows.length) {
    return (
      <div className="rounded-xl border border-dashed border-zinc-200 px-6 py-16 text-center text-sm text-zinc-500 dark:border-zinc-700">
        No events match this view.
      </div>
    );
  }

  return (
    <>
      {/* Mobile cards */}
      <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white md:hidden dark:border-zinc-700 dark:bg-zinc-900">
        {groups.map((g) => (
          <div key={g.id}>
            <div className="bg-zinc-50 px-4 py-2 text-[10px] font-bold uppercase tracking-wide text-zinc-500 dark:bg-zinc-800/80">
              {g.label}
            </div>
            {g.rows.map((row) => (
              <MobileCard key={row.id} row={row} />
            ))}
          </div>
        ))}
      </div>

      {/* Desktop table */}
      <div className="hidden overflow-x-auto rounded-xl border border-zinc-200 bg-white md:block dark:border-zinc-700 dark:bg-zinc-900">
        <table className="min-w-full text-left">
          <thead className="border-b border-zinc-100 text-[10px] font-bold uppercase tracking-wide text-zinc-400 dark:border-zinc-800">
            <tr>
              <th className="px-3 py-2.5">Date</th>
              <th className="px-3 py-2.5">Event</th>
              <th className="px-3 py-2.5">Client</th>
              <th className="px-3 py-2.5">Venue</th>
              <th className="px-3 py-2.5">Status</th>
              <th className="px-3 py-2.5">{moneyFree ? "—" : "Money"}</th>
              <th className="px-3 py-2.5">Crew</th>
              <th className="px-3 py-2.5">Needs attention</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <Fragment key={g.id}>
                <tr className="bg-zinc-50 dark:bg-zinc-800/60">
                  <td colSpan={8} className="px-3 py-2 text-[10px] font-bold uppercase tracking-wide text-zinc-500">
                    {g.label}
                  </td>
                </tr>
                {g.rows.map((row) => (
                  <tr
                    key={row.id}
                    className={`border-t border-zinc-100 dark:border-zinc-800 ${
                      row.needsAttention
                        ? "border-l-2 border-l-amber-400 bg-amber-50/50 dark:bg-amber-950/15"
                        : "hover:bg-zinc-50/80 dark:hover:bg-zinc-800/40"
                    }`}
                  >
                    <RowCells row={row} />
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
