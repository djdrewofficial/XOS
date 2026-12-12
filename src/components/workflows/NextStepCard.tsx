import Link from "next/link";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faCheck, faPaperPlane } from "@fortawesome/free-solid-svg-icons";
import type { EvaluatedStep, WorkflowStageRow } from "@/lib/workflows";
import { daysUntilEvent } from "@/lib/workflows";
import { markWorkflowStepDone } from "@/app/(app)/events/[id]/workflow-actions";
import SaveButton from "@/components/SaveButton";
import { EVENT_V2_TAB_LABELS, resolveEventV2Tab } from "@/lib/eventPageV2/tabs";
import RunHelperLink from "@/components/workflows/RunHelperLink";

type Helper = { id: string; button_text: string; title: string };
/** "classic" links to the pre-v2 tab keys; "v2" to the event page v2 tabs. */
type TabMode = "classic" | "v2";

export default function NextStepCard({
  eventId,
  stage,
  stageIndex,
  stageCount,
  steps,
  eventDate,
  todayYmd,
  headline,
  subhead,
  primaryHelper,
  tabMode = "classic",
}: {
  eventId: string;
  stage: WorkflowStageRow;
  stageIndex: number;
  stageCount: number;
  steps: EvaluatedStep[];
  eventDate: string | null;
  todayYmd: string;
  headline: string;
  subhead: string;
  primaryHelper: Helper | null;
  tabMode?: TabMode;
}) {
  const open = steps.filter((s) => !s.done);
  const done = steps.filter((s) => s.done);
  const until = daysUntilEvent(eventDate, todayYmd);
  const countdown =
    until == null
      ? null
      : until > 1
        ? `${until} days`
        : until === 1
          ? "1 day"
          : until === 0
            ? "Today"
            : `${Math.abs(until)} day${Math.abs(until) === 1 ? "" : "s"} ago`;

  return (
    <div className="mb-5 rounded-xl border border-brand/30 bg-white p-4 shadow-sm dark:border-brand/40 dark:bg-white/[0.03] md:p-5">
      <div className="mb-1 text-[11px] font-bold uppercase tracking-wide text-brand dark:text-brand-lighter">
        Next step · {stage.name}
        {stageCount > 0 && (
          <span className="ml-2 font-medium text-zinc-400">
            (stage {stageIndex + 1} of {stageCount})
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-bold text-zinc-900 dark:text-white md:text-xl">{headline}</h2>
          <p className="mt-1 text-sm text-zinc-500">{subhead}</p>
        </div>
        {countdown && (
          <div className="text-right">
            <div className="text-2xl font-black tabular-nums text-zinc-900 dark:text-white">{countdown}</div>
            {eventDate && (
              <div className="text-[11px] text-zinc-400">
                {until != null && until >= 0 ? "until" : "since"} {eventDate}
              </div>
            )}
          </div>
        )}
      </div>

      {primaryHelper && (
        <div className="mt-3">
          {/* Primary helper still runs from the existing BookingHelperBar; Phase 3 moves it into the header. */}
          {tabMode === "v2" ? (
            <RunHelperLink helperId={primaryHelper.id} className="btn-primary inline-flex items-center gap-2">
              <FontAwesomeIcon icon={faPaperPlane} className="size-3.5" />
              {primaryHelper.button_text || primaryHelper.title}
            </RunHelperLink>
          ) : (
            <Link href={`#helper-${primaryHelper.id}`} className="btn-primary inline-flex items-center gap-2">
              <FontAwesomeIcon icon={faPaperPlane} className="size-3.5" />
              {primaryHelper.button_text || primaryHelper.title}
            </Link>
          )}
        </div>
      )}

      {open.length > 0 && (
        <div className="mt-4">
          <div className="mb-2 text-[11px] font-bold uppercase tracking-wide text-zinc-400">
            {until != null && until >= 0 && until <= 7 ? "Before the event" : "Open steps"}
          </div>
          <ul className="space-y-2">
            {open.map(({ step, statusText, overdue }) => (
              <li
                key={step.id}
                className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 ${
                  overdue
                    ? "border-amber-300 bg-amber-50/60 dark:border-amber-500/30 dark:bg-amber-500/10"
                    : "border-zinc-200 dark:border-white/10"
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="size-2.5 shrink-0 rounded-full border-2 border-amber-400" />
                    <span className="text-sm font-medium text-zinc-800 dark:text-zinc-100">{step.name}</span>
                  </div>
                  {statusText && <div className="ml-4.5 pl-4 text-[11px] text-zinc-500">{statusText}</div>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {stepAction(step.helper_id, step.builtin_action, tabMode)}
                  {step.completion === "manual" && (
                    <form action={markWorkflowStepDone}>
                      <input type="hidden" name="event_id" value={eventId} />
                      <input type="hidden" name="step_id" value={step.id} />
                      <SaveButton className="btn-secondary text-xs" savedLabel="Done">
                        Mark done
                      </SaveButton>
                    </form>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {done.length > 0 && (
        <div className="mt-3 flex items-start gap-2 text-sm text-emerald-700 dark:text-emerald-300">
          <FontAwesomeIcon icon={faCheck} className="mt-0.5 size-3.5 shrink-0" />
          <span>
            Done: {done.map((d) => d.step.name).slice(0, 4).join(", ")}
            {done.length > 4 ? ` +${done.length - 4} more` : ""}
          </span>
        </div>
      )}
    </div>
  );
}

const CLASSIC_OPEN_TAB_LABELS: Record<string, string> = {
  staff: "Crew",
  financials: "Money",
  logistics: "Logistics",
  notes: "Planning",
  documents: "Documents",
};

function stepAction(helperId: string | null, builtin: string | null, tabMode: TabMode) {
  const v2 = tabMode === "v2";
  const actionClass =
    "rounded-md border border-zinc-200 px-2 py-1 text-[11px] font-semibold text-brand hover:bg-brand/5 dark:border-white/10";
  if (helperId) {
    return v2 ? (
      <RunHelperLink helperId={helperId} className={actionClass}>
        Run helper
      </RunHelperLink>
    ) : (
      <Link href={`#helper-${helperId}`} className={actionClass}>
        Run helper
      </Link>
    );
  }
  if (!builtin) return null;
  if (builtin === "copy_pay_link") {
    return (
      <Link href={v2 ? "?tab=money" : "?tab=financials"} className={actionClass}>
        Pay link
      </Link>
    );
  }
  if (builtin === "generate_run_of_show") {
    return (
      <Link href={v2 ? "?tab=planning" : "?tab=notes"} className={actionClass}>
        Run of show
      </Link>
    );
  }
  if (builtin.startsWith("open_tab:")) {
    const legacy = builtin.slice("open_tab:".length);
    let tab: string = legacy;
    let label: string = CLASSIC_OPEN_TAB_LABELS[legacy] ?? legacy;
    if (v2) {
      const mapped = resolveEventV2Tab(legacy);
      tab = mapped;
      label = mapped === "photobooth" ? "Photo Booth" : EVENT_V2_TAB_LABELS[mapped];
    }
    return (
      <Link
        href={`?tab=${tab}`}
        className="rounded-md border border-zinc-200 px-2 py-1 text-[11px] font-semibold text-brand hover:bg-brand/5 dark:border-white/10"
      >
        [{label}] Open
      </Link>
    );
  }
  return null;
}
