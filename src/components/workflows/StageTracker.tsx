import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faCheck, faCircle } from "@fortawesome/free-solid-svg-icons";
import type { StageTrackerState } from "@/lib/workflows";
import type { WorkflowStageRow } from "@/lib/workflows";

export default function StageTracker({
  items,
  notes,
}: {
  items: Array<{ stage: WorkflowStageRow; state: StageTrackerState }>;
  notes?: Record<string, string>;
}) {
  if (items.length === 0) return null;
  return (
    <div className="mb-4 overflow-x-auto rounded-xl border border-zinc-200 bg-white px-3 py-3 dark:border-white/10 dark:bg-white/[0.02]">
      <ol className="flex min-w-max items-start gap-0">
        {items.map((item, i) => {
          const { stage, state } = item;
          const note = notes?.[stage.id];
          const isLast = i === items.length - 1;
          return (
            <li key={stage.id} className="flex items-start">
              <div className="flex w-[110px] flex-col items-center text-center sm:w-[128px]">
                <span
                  className={`flex size-7 items-center justify-center rounded-full text-xs ${
                    state === "complete"
                      ? "bg-emerald-500 text-white"
                      : state === "current"
                        ? "bg-brand text-white ring-4 ring-brand/20"
                        : "bg-zinc-200 text-zinc-500 dark:bg-white/10 dark:text-zinc-400"
                  }`}
                >
                  {state === "complete" ? (
                    <FontAwesomeIcon icon={faCheck} className="size-3" />
                  ) : (
                    <FontAwesomeIcon icon={faCircle} className="size-2 opacity-80" />
                  )}
                </span>
                <span
                  className={`mt-1.5 text-xs font-semibold ${
                    state === "current" ? "text-brand dark:text-brand-lighter" : "text-zinc-700 dark:text-zinc-200"
                  }`}
                >
                  {stage.name}
                </span>
                {note && <span className="mt-0.5 text-[10px] leading-tight text-zinc-400">{note}</span>}
              </div>
              {!isLast && (
                <div
                  className={`mt-3.5 h-0.5 w-4 shrink-0 sm:w-6 ${
                    state === "complete" ? "bg-emerald-400" : "bg-zinc-200 dark:bg-white/10"
                  }`}
                />
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
