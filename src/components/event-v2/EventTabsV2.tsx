import type { ReactNode } from "react";
import UrlTabLink from "@/components/UrlTabLink";
import { EVENT_V2_TAB_LABELS, EVENT_V2_TAB_ORDER, type EventV2Tab } from "@/lib/eventPageV2/tabs";

export type EventV2TabSpec = {
  id: EventV2Tab;
  content: ReactNode;
  badge?: number;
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
  return (
    <div
      className={
        pills
          ? "flex gap-2 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          : "flex gap-1 overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      }
    >
      {ordered.map((t) => {
        const isActive = t.id === currentId;
        const label = t.id === "photobooth" ? "Photo Booth" : EVENT_V2_TAB_LABELS[t.id];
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
              className={`relative inline-flex min-h-11 shrink-0 items-center rounded-full px-3.5 py-2 text-sm font-semibold ${
                isActive
                  ? "bg-brand text-white"
                  : "border border-zinc-300 bg-white text-zinc-700 dark:border-white/15 dark:bg-transparent dark:text-zinc-200"
              }`}
            >
              {label}
              {badge}
            </UrlTabLink>
          );
        }

        return (
          <UrlTabLink
            key={t.id}
            href={`${basePath}?tab=${t.id}`}
            className={`relative shrink-0 px-3 py-2 text-sm font-semibold transition-colors ${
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
