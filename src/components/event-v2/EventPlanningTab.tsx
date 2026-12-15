import type { ReactNode } from "react";
import { setEventPlanningSource } from "@/app/(app)/events/actions";
import SaveButton from "@/components/SaveButton";
import PlanningAppAccessCard, { type PlanningAppAccessData } from "@/components/event-v2/PlanningAppAccessCard";
import EventTabLayout from "@/components/event-v2/EventTabLayout";
import type { PlanningSource } from "@/lib/eventPageV2/planningSource";
import type { DayOfMoment } from "@/lib/eventPageV2/readiness";
import { staffOfficeName, type StaffNameFields } from "@/lib/staffDisplayName";

function OfficeStaffName({ employee }: { employee: StaffNameFields }) {
  const { primary, secondary, title } = staffOfficeName(employee);
  return (
    <span title={title}>
      {primary}
      {secondary && <span className="ml-1 text-xs text-zinc-400">({secondary})</span>}
    </span>
  );
}

export default function EventPlanningTab({
  eventId,
  source,
  sourceColumnReady = true,
  canEdit,
  canManageAppAccess,
  dayOf,
  crew,
  snapshot,
  sourceTools,
  doNotPlay,
  otherSourceLink,
  appAccess,
  guestReports,
  planningCall,
  internalNotes,
}: {
  eventId: string;
  source: PlanningSource | null;
  /** False until migration 00265 adds events.planning_source. */
  sourceColumnReady?: boolean;
  canEdit: boolean;
  canManageAppAccess: boolean;
  dayOf: DayOfMoment[];
  crew: Array<{ role: string; employee: StaffNameFields }>;
  snapshot: { packageName: string | null; addons: Array<{ name: string; qty: number }> };
  /** Active source tools (planner card / vibo tools). */
  sourceTools: ReactNode;
  doNotPlay: ReactNode;
  /** Small link to the other source when one is chosen. */
  otherSourceLink: ReactNode;
  appAccess: PlanningAppAccessData;
  guestReports: ReactNode;
  planningCall: ReactNode;
  internalNotes: ReactNode;
}) {
  const sidebar = (
    <>
      <PlanningAppAccessCard eventId={eventId} data={appAccess} canManage={canManageAppAccess} />
      {guestReports}
      <div id="planning-call" className="min-w-0 space-y-3">
        <h2 className="card-title mb-0">Planning call</h2>
        {planningCall}
      </div>
      {internalNotes}
    </>
  );

  return (
    <EventTabLayout sidebar={sidebar}>
      {/* Source switch */}
      <div className="card p-4 sm:p-5" id="planner">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="card-title mb-0">Planning source</h2>
            <p className="mt-1 text-sm text-zinc-500">
              One tool per event. The tab shows that tool; the other stays as a small link.
            </p>
          </div>
          {source && (
            <span
              className={`chip ${
                source === "xos"
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                  : "bg-sky-500/15 text-sky-700 dark:text-sky-300"
              }`}
            >
              {source === "xos" ? "XOS Planner" : "Vibo"}
            </span>
          )}
        </div>

        {canEdit && !sourceColumnReady ? (
          <p className="mt-3 text-sm text-zinc-500">
            {source === "xos" ? "Using XOS Planner (auto)." : source === "vibo" ? "Using Vibo (auto)." : "No planning source yet."}{" "}
            Switching needs a one-time setup: apply migration <code>00265_planning_source.sql</code>.
          </p>
        ) : canEdit ? (
          <form action={setEventPlanningSource.bind(null, eventId)} className="mt-4 flex flex-wrap items-end gap-2">
            <div className="min-w-40 flex-1">
              <label className="mb-1 block text-xs font-medium text-zinc-500">Source</label>
              <select name="planning_source" defaultValue={source ?? ""} className="input w-full">
                <option value="">Auto (from existing data)</option>
                <option value="xos">XOS Planner</option>
                <option value="vibo">Vibo</option>
              </select>
            </div>
            <SaveButton className="btn-ghost px-4 py-2 text-xs" savedLabel="Saved">
              Save
            </SaveButton>
          </form>
        ) : (
          <p className="mt-3 text-sm text-zinc-500">
            {source === "xos" ? "Using XOS Planner." : source === "vibo" ? "Using Vibo." : "No planning source yet."}
          </p>
        )}

        <div className="mt-2">{otherSourceLink}</div>
      </div>

      {sourceTools}
      {doNotPlay}

      {/* Day-of preview */}
      <div className="card p-4 sm:p-5" id="day-of">
        <h2 className="card-title">Day-of preview</h2>
        <p className="mt-1 text-sm text-zinc-500">Read-only run of show the DJ will see on site.</p>
        <div className="mt-3 grid gap-4 text-sm sm:grid-cols-2">
          <div className="min-w-0">
            <div className="label-xs">Crew</div>
            {crew.length > 0 ? (
              <ul className="mt-1 space-y-0.5">
                {crew.map((c, i) => (
                  <li key={i} className="break-words">
                    <OfficeStaffName employee={c.employee} />
                    <span className="text-zinc-400"> · {c.role}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-zinc-500">None assigned yet</p>
            )}
          </div>
          <div className="min-w-0">
            <div className="label-xs">Package &amp; add-ons</div>
            <p className="mt-1">{snapshot.packageName ?? "No package"}</p>
            {snapshot.addons.length > 0 && (
              <ul className="mt-1 text-zinc-500">
                {snapshot.addons.map((a, i) => (
                  <li key={i}>
                    + {a.name}
                    {a.qty > 1 ? ` ×${a.qty}` : ""}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        {dayOf.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-500">
            {source === "vibo"
              ? "Vibo events show timeline details from the Vibo link or uploaded PDF."
              : "Moments and songs from the planner will show up here."}
          </p>
        ) : (
          <ol className="mt-3 space-y-3">
            {dayOf.map((m) => (
              <li key={m.id} className="border-l-2 border-brand/40 pl-3">
                <div className="flex flex-wrap items-baseline gap-2">
                  {m.time && <span className="text-xs font-bold uppercase tracking-wide text-brand dark:text-brand-lighter">{m.time}</span>}
                  <span className="text-sm font-semibold text-zinc-900 dark:text-white">{m.title}</span>
                </div>
                {m.notes && <p className="mt-0.5 text-sm text-zinc-600 dark:text-zinc-300">{m.notes}</p>}
                {m.songs.length > 0 && (
                  <ul className="mt-1 space-y-0.5 text-xs text-zinc-500">
                    {m.songs.map((s, i) => (
                      <li key={i}>
                        {s.title}
                        {s.artist ? ` · ${s.artist}` : ""}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>
    </EventTabLayout>
  );
}
