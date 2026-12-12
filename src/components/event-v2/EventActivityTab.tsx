import Link from "next/link";
import type { ActivityFilter, ActivityLogRow } from "@/lib/eventPageV2/activity";
import { ACTIVITY_PAGE_SIZE, activityPageCount } from "@/lib/eventPageV2/activity";

function fmtLogTime(iso: string, timeZone: string): string {
  try {
    return new Date(iso).toLocaleString("en-US", { timeZone });
  } catch {
    return new Date(iso).toLocaleString("en-US");
  }
}

/**
 * v2 Activity tab: who / what / when filters and server-side paging (newest first).
 * Filters submit as GET so the page loader applies them in Postgres.
 */
export default function EventActivityTab({
  logs,
  actors,
  filter,
  total,
  basePath,
  timeZone = "America/New_York",
}: {
  logs: ActivityLogRow[];
  actors: string[];
  filter: ActivityFilter;
  total: number;
  basePath: string;
  /** Company timezone: the When filter and the times shown use the same day boundaries. */
  timeZone?: string;
}) {
  const pages = activityPageCount(total);
  const page = Math.min(filter.page, pages);

  function href(next: Partial<ActivityFilter>) {
    const q = new URLSearchParams();
    q.set("tab", "activity");
    const who = next.who ?? filter.who;
    const what = next.what ?? filter.what;
    const when = next.when ?? filter.when;
    const p = next.page ?? filter.page;
    if (who) q.set("who", who);
    if (what) q.set("what", what);
    if (when) q.set("when", when);
    if (p > 1) q.set("page", String(p));
    return `${basePath}?${q.toString()}`;
  }

  return (
    <div className="card min-w-0 overflow-hidden">
      <form method="get" action={basePath} className="flex flex-wrap items-end gap-3 border-b border-zinc-200 px-4 py-3 dark:border-white/10">
        <input type="hidden" name="tab" value="activity" />
        <div>
          <label className="label-xs" htmlFor="activity-who">
            Who
          </label>
          <select id="activity-who" name="who" defaultValue={filter.who} className="input min-h-11 min-w-40 py-2 text-sm">
            <option value="">Anyone</option>
            {actors.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-48 flex-1">
          <label className="label-xs" htmlFor="activity-what">
            What
          </label>
          <input
            id="activity-what"
            name="what"
            defaultValue={filter.what}
            placeholder="Filter by action…"
            className="input min-h-11 w-full py-2 text-sm"
          />
        </div>
        <div>
          <label className="label-xs" htmlFor="activity-when">
            When
          </label>
          <input
            id="activity-when"
            type="date"
            name="when"
            defaultValue={filter.when}
            className="input min-h-11 py-2 text-sm"
          />
        </div>
        <button type="submit" className="btn-primary min-h-11 px-4 text-sm">
          Apply
        </button>
        {(filter.who || filter.what || filter.when || filter.page > 1) && (
          <Link href={`${basePath}?tab=activity`} className="btn-ghost min-h-11 px-3 text-xs">
            Clear
          </Link>
        )}
      </form>

      <div className="max-h-[32rem] overflow-x-auto overflow-y-auto">
        <table className="w-full min-w-[28rem] text-sm">
          <tbody>
            {logs.map((l) => (
              <tr key={l.id} className="row">
                <td className="whitespace-nowrap px-4 py-3 text-xs text-zinc-400 dark:text-zinc-600">
                  {fmtLogTime(l.created_at, timeZone)}
                </td>
                <td className="whitespace-nowrap px-3 py-3 text-xs font-semibold text-brand dark:text-brand-lighter">
                  {l.actor}
                </td>
                <td className="px-3 py-3 text-zinc-700 dark:text-zinc-300">{l.action}</td>
              </tr>
            ))}
            {logs.length === 0 && (
              <tr>
                <td colSpan={3} className="px-4 py-8 text-center text-sm text-zinc-400">
                  No matching activity.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 px-4 py-3 text-xs text-zinc-500 dark:border-white/10">
        <span>
          {total === 0
            ? "0 entries"
            : `${(page - 1) * ACTIVITY_PAGE_SIZE + 1}–${Math.min(page * ACTIVITY_PAGE_SIZE, total)} of ${total}`}
        </span>
        <div className="flex gap-2">
          {page > 1 ? (
            <Link href={href({ page: page - 1 })} className="btn-ghost min-h-11 px-3 text-xs">
              Newer
            </Link>
          ) : (
            <span className="btn-ghost pointer-events-none min-h-11 px-3 text-xs opacity-40">Newer</span>
          )}
          {page < pages ? (
            <Link href={href({ page: page + 1 })} className="btn-ghost min-h-11 px-3 text-xs">
              Older
            </Link>
          ) : (
            <span className="btn-ghost pointer-events-none min-h-11 px-3 text-xs opacity-40">Older</span>
          )}
        </div>
      </div>
    </div>
  );
}
