import type { ReactNode } from "react";
import UrlTabLink from "@/components/UrlTabLink";
import { EVENT_V2_TAB_LABELS, EVENT_V2_TAB_ORDER, type EventV2Tab } from "@/lib/eventPageV2/tabs";

export type EventV2TabSpec = {
  id: EventV2Tab;
  content: ReactNode;
  badge?: number;
};

/** Phone pills: shorter labels so whole words stay visible while scrolling. */
const EVENT_V2_TAB_LABELS_COMPACT: Partial<Record<Exclude<EventV2Tab, "photobooth">, string>> = {
  crew: "Crew",
  planning: "Plan",
  messages: "Msgs",
  activity: "Log",
};

function TabStrip({
  ordered,
  currentId,
  basePath,
  pills,
}: {
  ordered: EventV2TabSpec[];
  currentId: string;
  basePath: string;
  pills: boolean;
}) {
  const strip = (
    <div
      className={
        pills
          ? "flex gap-2 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          : "flex gap-1 overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      }
    >
      {ordered.map((t) => {
        const isActive = t.id === currentId;
        const fullLabel = t.id === "photobooth" ? "Photo Booth" : EVENT_V2_TAB_LABELS[t.id];
        const label =
          pills && t.id !== "photobooth"
            ? (EVENT_V2_TAB_LABELS_COMPACT[t.id] ?? EVENT_V2_TAB_LABELS[t.id])
            : fullLabel;
        const badge =
          t.badge != null && t.badge > 0 ? (
            <span className="ml-1.5 inline-flex min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-bold leading-4 text-white">
              {t.badge}
            </span>
          ) : null;

        if (pills) {
          return (
            <UrlTabLink
              key={t.id}
              href={`${basePath}?tab=${t.id}`}
              className={`relative inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-full px-3.5 py-2 text-sm font-semibold ${
                isActive
                  ? "bg-brand text-white"
                  : "border border-zinc-300 bg-white text-zinc-700 dark:border-white/15 dark:bg-transparent dark:text-zinc-200"
              }`}
            >
              <span title={fullLabel}>{label}</span>
              {badge}
            </UrlTabLink>
          );
        }

        return (
          <UrlTabLink
            key={t.id}
            href={`${basePath}?tab=${t.id}`}
            className={`relative shrink-0 whitespace-nowrap px-3 py-2 text-sm font-semibold transition-colors ${
              isActive
                ? "text-brand dark:text-brand-lighter"
                : "text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
            }`}
          >
            {label}
            {badge}
            {isActive && <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-brand" />}
          </UrlTabLink>
        );
      })}
    </div>
  );

  if (!pills) return strip;

  // Edge fades signal horizontal scroll on phone without clipping mid-word pills.
  return (
    <div className="relative">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-y-0 left-0 z-10 w-6 bg-gradient-to-r from-[var(--background)] to-transparent"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-y-0 right-0 z-10 w-6 bg-gradient-to-l from-[var(--background)] to-transparent"
      />
      {strip}
    </div>
  );
}

export default function EventTabsV2({
  tabs,
  active,
  basePath,
}: {
  tabs: EventV2TabSpec[];
  active: string;
  basePath: string;
}) {
  const byId = new Map(tabs.map((t) => [t.id, t]));
  const ordered: EventV2TabSpec[] = [];
  for (const id of EVENT_V2_TAB_ORDER) {
    const t = byId.get(id);
    if (t) ordered.push(t);
  }
  const booth = byId.get("photobooth");
  if (booth) ordered.push(booth);

  const current = ordered.find((t) => t.id === active) ?? ordered[0];
  const currentId = current?.id ?? "overview";

  return (
    <div>
      <div className="border-t border-zinc-200 pt-3 dark:border-white/10">
        <div className="md:hidden">
          <TabStrip ordered={ordered} currentId={currentId} basePath={basePath} pills />
        </div>
        <div className="hidden md:block">
          <TabStrip ordered={ordered} currentId={currentId} basePath={basePath} pills={false} />
        </div>
      </div>
      <div className="pt-4">{current?.content}</div>
    </div>
  );
}
