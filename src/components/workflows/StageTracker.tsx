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
    <div className="relative mb-4 rounded-xl border border-zinc-200 bg-white px-2 py-3 sm:px-3 dark:border-white/10 dark:bg-white/[0.02]">
      {/* Desktop scroll cue when stages overflow. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-y-0 right-0 z-10 hidden w-8 bg-gradient-to-l from-white to-transparent md:block dark:from-[#14121c]"
      />
      {/* Phone: equal columns so every stage stays on-screen. Desktop: horizontal strip.
          pt/pb inside the scroll container keeps the current-stage ring-4 from clipping
          (overflow-x creates a clip box that also clips y). */}
      <ol
        className="grid items-start gap-0 pt-2.5 pb-1 md:flex md:min-w-max md:overflow-x-auto md:pt-3 md:pb-1.5 md:[-ms-overflow-style:none] md:[scrollbar-width:none] md:[&::-webkit-scrollbar]:hidden"
        style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
      >
        {items.map((item, i) => {
          const { stage, state } = item;
          const note = notes?.[stage.id];
          const isLast = i === items.length - 1;
          return (
            <li key={stage.id} className="flex min-w-0 items-start md:shrink-0">
              <div className="flex w-full min-w-0 flex-col items-center text-center md:w-[110px] lg:w-[128px]">
                <span
                  className={`flex size-6 items-center justify-center rounded-full text-[10px] sm:size-7 sm:text-xs ${
                    state === "complete"
                      ? "bg-emerald-500 text-white"
                      : state === "current"
                        ? "bg-brand text-white ring-4 ring-brand/20"
                        : "bg-zinc-200 text-zinc-500 dark:bg-white/10 dark:text-zinc-400"
                  }`}
                >
                  {state === "complete" ? (
                    <FontAwesomeIcon icon={faCheck} className="size-2.5 sm:size-3" />
                  ) : (
                    <FontAwesomeIcon icon={faCircle} className="size-1.5 opacity-80 sm:size-2" />
                  )}
                </span>
                <span
                  className={`mt-1 max-w-full truncate px-0.5 text-[10px] font-semibold leading-tight sm:mt-1.5 sm:text-xs ${
                    state === "current" ? "text-brand dark:text-brand-lighter" : "text-zinc-700 dark:text-zinc-200"
                  }`}
                  title={stage.name}
                >
                  {stage.name}
                </span>
                {note && (
                  <span className="mt-0.5 hidden text-[10px] leading-tight text-zinc-400 md:block">{note}</span>
                )}
              </div>
              {!isLast && (
                <div
                  className={`mt-3 hidden h-0.5 w-4 shrink-0 md:mt-3.5 md:block md:w-4 lg:w-6 ${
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
