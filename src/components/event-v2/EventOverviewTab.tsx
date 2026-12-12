import type { ReactNode } from "react";
import Link from "next/link";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faEnvelope, faPhone, faCommentSms } from "@fortawesome/free-solid-svg-icons";
import StageTracker from "@/components/workflows/StageTracker";
import NextStepCard from "@/components/workflows/NextStepCard";
import NoteItem from "@/components/NoteItem";
import SaveButton from "@/components/SaveButton";
import EditEventDetailsDrawer from "@/components/event-v2/EditEventDetailsDrawer";
import type { EvaluatedStep, StageTrackerState, WorkflowStageRow } from "@/lib/workflows";
import { money } from "@/lib/types";
import { displayPhone } from "@/lib/phone";

type CrewRow = {
  id: string;
  role: string | null;
  name: string;
  notified_at: string | null;
  confirmed_at: string | null;
};

type TimelineItem = { label: string; date: string | null };

type ActivityRow = { id: string; created_at: string; actor: string; action: string };

type NoteRow = { id: string; body: string; created_at: string; author_name?: string | null };

export default function EventOverviewTab({
  eventId,
  workflowEnabled,
  stageItems,
  stageNotes,
  nextStep,
  showLegacyChecklist,
  legacyChecklist,
  keyFacts,
  editDrawer,
  moneySummary,
  crew,
  timeline,
  recentActivity,
  activityHref,
  pinnedImportNote,
  notes,
  addNote,
  updateNote,
  deleteNote,
}: {
  eventId: string;
  workflowEnabled: boolean;
  stageItems: Array<{ stage: WorkflowStageRow; state: StageTrackerState }>;
  stageNotes?: Record<string, string>;
  nextStep: {
    stage: WorkflowStageRow;
    stageIndex: number;
    stageCount: number;
    steps: EvaluatedStep[];
    eventDate: string | null;
    todayYmd: string;
    headline: string;
    subhead: string;
    primaryHelper: { id: string; button_text: string; title: string } | null;
  } | null;
  showLegacyChecklist: boolean;
  legacyChecklist: ReactNode;
  keyFacts: {
    when: string;
    where: string;
    whereDetail?: string | null;
    guests: string;
    eventType: string;
    packageName: string;
    addons: string[];
    clientName: string;
    clientOrg?: string | null;
    clientPhone: string | null;
    clientEmail: string | null;
    clientId: string | null;
    salesperson: string;
    source: string;
  };
  editDrawer: {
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
    bookingDates: Array<{ name: string; label: string; value: string | null }>;
    venue: { id: string; name: string } | null;
    eventTypes: Array<{ id: string; name: string }>;
  };
  moneySummary: {
    hidden: boolean;
    paid: number;
    total: number;
    balance: number;
  } | null;
  crew: CrewRow[];
  timeline: TimelineItem[];
  recentActivity: ActivityRow[];
  activityHref: string;
  pinnedImportNote: string | null;
  notes: NoteRow[];
  addNote: (formData: FormData) => Promise<void>;
  updateNote: (noteId: string, formData: FormData) => Promise<void>;
  deleteNote: (noteId: string) => Promise<void>;
}) {
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="min-w-0 space-y-5">
        {workflowEnabled && stageItems.length > 0 && (
          <StageTracker items={stageItems} notes={stageNotes} />
        )}
        {workflowEnabled && nextStep && (
          <NextStepCard
            eventId={eventId}
            stage={nextStep.stage}
            stageIndex={nextStep.stageIndex}
            stageCount={nextStep.stageCount}
            steps={nextStep.steps}
            eventDate={nextStep.eventDate}
            todayYmd={nextStep.todayYmd}
            headline={nextStep.headline}
            subhead={nextStep.subhead}
            primaryHelper={nextStep.primaryHelper}
            tabMode="v2"
          />
        )}
        {showLegacyChecklist && legacyChecklist}

        <div className="card p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="card-title mb-0">Event facts</h2>
            <EditEventDetailsDrawer {...editDrawer} />
          </div>
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-[11px] font-bold uppercase tracking-wide text-zinc-400">When</dt>
              <dd className="mt-0.5 font-semibold text-zinc-900 dark:text-white">{keyFacts.when}</dd>
            </div>
            <div>
              <dt className="text-[11px] font-bold uppercase tracking-wide text-zinc-400">Where</dt>
              <dd className="mt-0.5 font-semibold text-zinc-900 dark:text-white">{keyFacts.where}</dd>
              {keyFacts.whereDetail && (
                <dd className="text-xs text-zinc-500">{keyFacts.whereDetail}</dd>
              )}
            </div>
            <div>
              <dt className="text-[11px] font-bold uppercase tracking-wide text-zinc-400">Guests</dt>
              <dd className="mt-0.5 font-semibold text-zinc-900 dark:text-white">
                {keyFacts.guests} · {keyFacts.eventType}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] font-bold uppercase tracking-wide text-zinc-400">Package</dt>
              <dd className="mt-0.5 font-semibold text-zinc-900 dark:text-white">{keyFacts.packageName}</dd>
              {keyFacts.addons.length > 0 && (
                <dd className="text-xs text-zinc-500">{keyFacts.addons.join(" · ")}</dd>
              )}
            </div>
            <div>
              <dt className="text-[11px] font-bold uppercase tracking-wide text-zinc-400">Client</dt>
              <dd className="mt-0.5 font-semibold text-zinc-900 dark:text-white">
                {keyFacts.clientId ? (
                  <Link href={`/clients/${keyFacts.clientId}`} className="hover:text-brand hover:underline">
                    {keyFacts.clientName}
                  </Link>
                ) : (
                  keyFacts.clientName
                )}
              </dd>
              {keyFacts.clientOrg && <dd className="text-xs text-zinc-500">{keyFacts.clientOrg}</dd>}
              {keyFacts.clientPhone && (
                <dd className="text-xs text-zinc-500">{displayPhone(keyFacts.clientPhone)}</dd>
              )}
              <div className="mt-2 flex flex-wrap gap-1.5">
                {keyFacts.clientPhone && (
                  <>
                    <a href={`tel:${keyFacts.clientPhone}`} className="btn-ghost inline-flex min-h-11 items-center gap-1.5 px-3 py-2 text-xs">
                      <FontAwesomeIcon icon={faPhone} className="size-3" /> Call
                    </a>
                    <a href={`sms:${keyFacts.clientPhone}`} className="btn-ghost inline-flex min-h-11 items-center gap-1.5 px-3 py-2 text-xs">
                      <FontAwesomeIcon icon={faCommentSms} className="size-3" /> Text
                    </a>
                  </>
                )}
                {keyFacts.clientEmail && (
                  <a href={`mailto:${keyFacts.clientEmail}`} className="btn-ghost inline-flex min-h-11 items-center gap-1.5 px-3 py-2 text-xs">
                    <FontAwesomeIcon icon={faEnvelope} className="size-3" /> Email
                  </a>
                )}
              </div>
            </div>
            <div>
              <dt className="text-[11px] font-bold uppercase tracking-wide text-zinc-400">Sales</dt>
              <dd className="mt-0.5 font-semibold text-zinc-900 dark:text-white">{keyFacts.salesperson}</dd>
              <dd className="text-xs text-zinc-500">{keyFacts.source}</dd>
            </div>
          </dl>
        </div>

        <div className="card p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="card-title mb-0">Internal notes</h2>
          </div>
          <form action={addNote} className="mb-3 flex gap-2">
            <input name="body" placeholder="Add a note…" className="input w-full" />
            <SaveButton className="btn-primary px-4" savedLabel="Added">
              Add
            </SaveButton>
          </form>
          {pinnedImportNote && (
            <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100">
              {pinnedImportNote}
            </p>
          )}
          <ul className="space-y-2 text-sm">
            {notes.map((n) => (
              <NoteItem
                key={n.id}
                note={n}
                updateAction={updateNote.bind(null, n.id)}
                deleteAction={deleteNote.bind(null, n.id)}
              />
            ))}
            {notes.length === 0 && !pinnedImportNote && (
              <li className="text-zinc-500">No notes yet.</li>
            )}
          </ul>
        </div>
      </div>

      <aside className="space-y-4">
        {moneySummary && !moneySummary.hidden && (
          <div className="card p-4">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-sm font-bold text-zinc-900 dark:text-white">Money</h2>
              <Link href="?tab=money" className="text-xs font-semibold text-brand hover:underline">
                Open
              </Link>
            </div>
            <p className="text-lg font-bold text-zinc-900 dark:text-white">
              {money(moneySummary.paid)}{" "}
              <span className="text-sm font-medium text-zinc-500">of {money(moneySummary.total)} collected</span>
            </p>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-zinc-200 dark:bg-white/10">
              <div
                className="h-full rounded-full bg-emerald-500"
                style={{
                  width: `${moneySummary.total > 0 ? Math.min(100, (moneySummary.paid / moneySummary.total) * 100) : 0}%`,
                }}
              />
            </div>
            {moneySummary.balance > 0 && (
              <p className="mt-2 text-xs font-semibold text-amber-700 dark:text-amber-300">
                {money(moneySummary.balance)} due
              </p>
            )}
          </div>
        )}
        {moneySummary?.hidden && (
          <div className="card p-4 text-sm text-zinc-500">Money is hidden for this event (venue-paid).</div>
        )}

        <div className="card p-4">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-bold text-zinc-900 dark:text-white">Crew</h2>
            <Link href="?tab=crew" className="text-xs font-semibold text-brand hover:underline">
              Open
            </Link>
          </div>
          {crew.length === 0 ? (
            <p className="text-sm text-zinc-500">No crew assigned.</p>
          ) : (
            <ul className="space-y-2">
              {crew.map((c) => (
                <li key={c.id} className="flex items-start justify-between gap-2 text-sm">
                  <div>
                    <div className="font-semibold text-zinc-900 dark:text-white">{c.name}</div>
                    <div className="text-xs text-zinc-500">{c.role || "Staff"}</div>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      c.confirmed_at
                        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                        : c.notified_at
                          ? "bg-sky-500/15 text-sky-700 dark:text-sky-300"
                          : "bg-amber-500/15 text-amber-800 dark:text-amber-200"
                    }`}
                  >
                    {c.confirmed_at ? "Confirmed" : c.notified_at ? "Notified" : "Not notified"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="card p-4">
          <h2 className="mb-3 text-sm font-bold text-zinc-900 dark:text-white">Dates</h2>
          <ol className="space-y-2.5">
            {timeline.map((item) => (
              <li key={item.label} className="flex gap-2 text-sm">
                <span
                  className={`mt-1.5 size-2 shrink-0 rounded-full ${
                    item.date ? "bg-emerald-500" : "bg-zinc-300 dark:bg-white/20"
                  }`}
                />
                <div>
                  <div className="font-medium text-zinc-800 dark:text-zinc-100">{item.label}</div>
                  <div className="text-xs text-zinc-500">{item.date || "—"}</div>
                </div>
              </li>
            ))}
          </ol>
        </div>

        <div className="card p-4">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-bold text-zinc-900 dark:text-white">Recent activity</h2>
            <Link href={activityHref} className="text-xs font-semibold text-brand hover:underline">
              All →
            </Link>
          </div>
          {recentActivity.length === 0 ? (
            <p className="text-sm text-zinc-500">No activity yet.</p>
          ) : (
            <ul className="space-y-2.5">
              {recentActivity.map((a) => (
                <li key={a.id} className="text-sm">
                  <div className="text-zinc-800 dark:text-zinc-100">
                    <span className="font-semibold">{a.actor}</span> {a.action}
                  </div>
                  <div className="text-[11px] text-zinc-400">{new Date(a.created_at).toLocaleString()}</div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}
