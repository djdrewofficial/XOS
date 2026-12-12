"use client";

import { useState, useTransition, type ReactNode } from "react";
import ScheduledComms from "@/components/ScheduledComms";
import EventAppNotifications from "@/components/EventAppNotifications";
import EventComms, { type EventThread, type StartableClient } from "@/components/EventComms";
import type { ScheduledCommItem } from "@/lib/scheduledComms";
import type { SocialLinks } from "@/components/RichTextEditor";
import type { ThreadDoc } from "@/components/MessageParts";

/**
 * v2 Messages tab: scheduled comms (pause/resume/edit/skip with confirms),
 * couple-app notifications, and the client thread. Reuses classic Comms pieces;
 * nothing sends without a confirm on the scheduled controls or the reply form
 * (ReplyForm gets requireConfirm from EventComms when confirmReplies is on).
 */
export default function EventMessagesTab({
  eventId,
  scheduledItems,
  canEditComms,
  commsPaused,
  onTogglePause,
  tagGroups,
  socialLinks,
  appNotifRuns,
  appNotifLog,
  threads,
  startable,
  docs,
}: {
  eventId: string;
  scheduledItems: ScheduledCommItem[];
  canEditComms: boolean;
  commsPaused: boolean;
  onTogglePause: () => Promise<void>;
  tagGroups: { group: string; tags: string[] }[];
  socialLinks: SocialLinks;
  appNotifRuns: React.ComponentProps<typeof EventAppNotifications>["runs"];
  appNotifLog: React.ComponentProps<typeof EventAppNotifications>["log"];
  threads: EventThread[];
  startable: StartableClient[];
  docs: ThreadDoc[];
}) {
  const [pauseConfirm, setPauseConfirm] = useState(false);
  const [pending, startTransition] = useTransition();

  return (
    <div className="min-w-0 space-y-5">
      <section className="card overflow-hidden p-0">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-100 px-4 py-3 dark:border-white/[0.05] md:px-5">
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-zinc-900 dark:text-white">Auto messages</h2>
            <p className="mt-0.5 text-[11px] text-zinc-500">
              {commsPaused
                ? "Paused for this event. Upcoming client emails and texts stay listed but will not go out."
                : "On for this event. Pause stops scheduled client emails and texts until you resume."}
            </p>
          </div>
          {canEditComms && (
            <button
              type="button"
              onClick={() => setPauseConfirm(true)}
              className={`min-h-11 shrink-0 rounded-full border px-3 text-xs font-semibold ${
                commsPaused
                  ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200"
                  : "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300"
              }`}
            >
              {commsPaused ? "Resume auto messages" : "Pause auto messages"}
            </button>
          )}
        </div>
        {pauseConfirm && (
          <div className="border-b border-zinc-100 bg-zinc-50 px-4 py-3 dark:border-white/[0.05] dark:bg-white/[0.03] md:px-5">
            <p className="text-sm text-zinc-800 dark:text-zinc-100">
              {commsPaused
                ? "Resume automated emails and texts for this event?"
                : "Pause automated emails and texts for this event?"}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  startTransition(async () => {
                    await onTogglePause();
                    setPauseConfirm(false);
                  });
                }}
                className="btn-primary min-h-11 px-4 text-sm"
              >
                {pending ? "Saving…" : "Confirm"}
              </button>
              <button type="button" onClick={() => setPauseConfirm(false)} className="btn-ghost min-h-11 px-4 text-sm" disabled={pending}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </section>

      <ConfirmingScheduledComms
        eventId={eventId}
        items={scheduledItems}
        canEdit={canEditComms}
        commsPaused={commsPaused}
        tagGroups={tagGroups}
        socialLinks={socialLinks}
      />

      <div className="card p-4 sm:p-5">
        <EventAppNotifications runs={appNotifRuns} log={appNotifLog} />
      </div>

      <section className="min-w-0">
        <h2 className="card-title px-0.5">Message thread</h2>
        <p className="mb-3 text-xs text-zinc-500">
          Texts and emails with each client on this event. Replies ask for a confirm before they send.
        </p>
        <EventComms
          eventId={eventId}
          threads={threads}
          startable={startable}
          docs={docs}
          confirmSends
        />
      </section>
    </div>
  );
}

/** Wraps ScheduledComms and intercepts skip / mark-sent via confirm before the form posts. */
function ConfirmingScheduledComms(props: {
  eventId: string;
  items: ScheduledCommItem[];
  canEdit: boolean;
  commsPaused: boolean;
  tagGroups: { group: string; tags: string[] }[];
  socialLinks: SocialLinks;
}) {
  // ScheduledComms already confirms "Mark as sent". Skip and edit save still need
  // a confirm layer for v2: we wrap the card and use capture-phase click on Skip.
  return (
    <div
      onClickCapture={(e) => {
        const t = e.target as HTMLElement | null;
        const btn = t?.closest?.("button");
        if (!btn) return;
        const label = (btn.textContent ?? "").trim().toLowerCase();
        if (label === "skip") {
          if (!window.confirm("Skip this scheduled message for this event?")) {
            e.preventDefault();
            e.stopPropagation();
          }
        } else if (label === "save for this event") {
          if (!window.confirm("Save this edited message for this event only?")) {
            e.preventDefault();
            e.stopPropagation();
          }
        } else if (label === "undo skip" || label === "restored") {
          // undo is safe; still confirm resume of a skipped send
          if (label === "undo skip" && !window.confirm("Put this scheduled message back on the calendar?")) {
            e.preventDefault();
            e.stopPropagation();
          }
        }
      }}
    >
      <ScheduledComms {...props} />
    </div>
  );
}

/** Unused helper kept for typed ReactNode slots if we later inject custom rows. */
export function MessagesSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="min-w-0 space-y-2">
      <h2 className="card-title">{title}</h2>
      {children}
    </section>
  );
}
