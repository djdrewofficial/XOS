"use client";

import { useRef, useState, useTransition } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faArrowRight,
  faCamera,
  faMicrophone,
  faMusic,
  faSpinner,
} from "@fortawesome/free-solid-svg-icons";
import type { EventPlanning, EventVendor, Person, PlanningSection } from "@/lib/planning";
import type { EventAccount } from "@/lib/eventAccount";
import { uploadEventPhoto, removeEventPhoto } from "@/app/portal/plan/[eventId]/actions";
import {
  daysUntil,
  findPhotoboothSection,
  formatEventEyebrow,
  greetingForNow,
  groupByChapter,
  isMusicPlaylistSection,
  isOnTimeline,
  mustPlayCount,
  nextIncompleteSection,
  overallProgress,
  chapterProgressBadge,
  totalSongCount,
  doNotPlaySongCount,
  type PlannerView,
} from "@/components/planner/plannerModel";

const money = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export default function OverviewView({
  eventId,
  eventName,
  eventDate,
  coverPhotoUrl,
  canEditCover,
  planning,
  account,
  people,
  vendors,
  sections,
  onNavigate,
}: {
  eventId: string;
  eventName: string;
  eventDate: string | null;
  coverPhotoUrl: string | null;
  canEditCover: boolean;
  planning: EventPlanning;
  account: EventAccount | null;
  people: { hosts: Person[]; guests: Person[] };
  vendors: EventVendor[];
  sections: PlanningSection[];
  onNavigate: (view: PlannerView, sectionId?: string) => void;
}) {
  const { hello, headline } = greetingForNow(eventName);
  const progress = overallProgress(planning);
  const days = daysUntil(eventDate);
  const eyebrow = formatEventEyebrow(eventDate);
  const songs = totalSongCount(sections);
  const playlists = sections.filter(isMusicPlaylistSection).length;
  const musts = mustPlayCount(sections);
  const dnps = doNotPlaySongCount(sections);
  const pickup = nextIncompleteSection(sections);
  const chapters = groupByChapter(sections, isOnTimeline).slice(0, 8);
  const booth = findPhotoboothSection(sections);

  const inputRef = useRef<HTMLInputElement>(null);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("photo", file);
    setError(null);
    start(async () => {
      const res = await uploadEventPhoto(eventId, fd);
      if (!res?.ok) setError(res?.error || "Upload failed");
    });
    e.target.value = "";
  }

  return (
    <div>
      <section className={`xpl-hero${coverPhotoUrl ? " has-cover" : ""}`}>
        {coverPhotoUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={coverPhotoUrl} alt="" className="xpl-hero-bg" />
        )}
        <div className="xpl-hero-inner">
          <div className="xpl-hero-copy">
            <p className="xpl-hero-hello">{hello}</p>
            <h1 className="xpl-hero-title">{headline}</h1>
            <div className="xpl-hero-progress">
              <div className="xpl-hero-progress-meta">
                <span>
                  {progress}% planned · {planning.answeredQuestions}/{planning.totalQuestions} questions
                  {songs > 0 ? ` · ${songs} songs` : ""}
                </span>
              </div>
              <div className="xpl-hero-bar">
                <span style={{ width: `${progress}%` }} />
              </div>
            </div>
            {canEditCover && (
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <input ref={inputRef} type="file" accept="image/*" className="hidden" onChange={onPick} />
                <button type="button" className="xpl-btn-ghost-light" disabled={pending} onClick={() => inputRef.current?.click()}>
                  <FontAwesomeIcon icon={pending ? faSpinner : faCamera} className={pending ? "animate-spin" : ""} />
                  {coverPhotoUrl ? "Change cover photo" : "Add cover photo"}
                </button>
                {coverPhotoUrl && (
                  <button
                    type="button"
                    className="xpl-btn-ghost-light"
                    disabled={pending}
                    onClick={() => start(() => removeEventPhoto(eventId).then(() => undefined))}
                  >
                    Remove
                  </button>
                )}
                {error && <span className="text-xs text-red-200">{error}</span>}
              </div>
            )}
          </div>
          <div className="xpl-countdown">
            <div className="xpl-countdown-num">{days == null ? "—" : days < 0 ? "0" : String(days)}</div>
            <div className="xpl-countdown-label">{days === 0 ? "Today" : "days to go"}</div>
            {eyebrow && <div className="xpl-countdown-date">{eyebrow}</div>}
          </div>
        </div>
      </section>

      <div className="xpl-grid-overview">
        {pickup && (
          <div className="xpl-card xpl-pickup">
            <div className="xpl-pickup-ico">
              <FontAwesomeIcon icon={faMicrophone} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="xpl-pickup-title">{pickup.title}</div>
              <div className="xpl-pickup-sub">
                {[
                  (() => {
                    const left = pickup.questions.filter((q) => !(q.answer ?? "").trim()).length;
                    return left > 0 ? `${left} question${left === 1 ? "" : "s"} remaining` : null;
                  })(),
                  pickup.time_label,
                  pickup.songs.length > 0 ? `${pickup.songs.length} song${pickup.songs.length === 1 ? "" : "s"} added` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </div>
            <button
              type="button"
              className="xpl-btn-red shrink-0"
              onClick={() =>
                onNavigate(
                  pickup.questions.some((q) => !(q.answer ?? "").trim()) ? "questions" : "timeline",
                  pickup.id,
                )
              }
            >
              Continue planning <FontAwesomeIcon icon={faArrowRight} />
            </button>
          </div>
        )}

        <div className="xpl-card xpl-card-pad xpl-span-music xpl-music-card">
          <div className="xpl-vinyl" aria-hidden />
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-white/70">Your wedding music</p>
          <p className="xpl-serif mt-1 text-[34px] leading-none">{songs} songs</p>
          <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1 text-[11px] font-bold uppercase tracking-wide text-white/75">
            <span>{playlists} Playlists</span>
            <span>{musts} Must Play</span>
            <span className={dnps > 0 ? "text-[#ffb4b4]" : ""}>{dnps} Do Not Play</span>
          </div>
          <div className="mt-5 flex flex-wrap gap-2">
            <button type="button" className="xpl-btn-red" onClick={() => onNavigate("music")}>
              + Add music
            </button>
            <button type="button" className="xpl-btn-ghost-light" onClick={() => onNavigate("music")}>
              Open music
            </button>
          </div>
        </div>

        <div className="xpl-card xpl-card-pad xpl-span-chapters">
          <div className="mb-3 flex items-center justify-between gap-3">
            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--xpl-ink-3)]">Your day by chapter</p>
            <button type="button" className="xpl-link-red" onClick={() => onNavigate("timeline")}>
              Open full timeline →
            </button>
          </div>
          {chapters.length === 0 ? (
            <p className="text-sm text-[var(--xpl-ink-3)]">Your timeline moments will show up here.</p>
          ) : (
            <div className="xpl-chapter-grid">
              {chapters.map((g) => {
                const badge = chapterProgressBadge(g.sections);
                const jumpId = g.sections[0]?.id;
                const time = g.sections.find((s) => s.time_label)?.time_label ?? null;
                return (
                  <button
                    key={g.key}
                    type="button"
                    className="xpl-chapter-row"
                    onClick={() => jumpId && onNavigate("timeline", jumpId)}
                  >
                    <span className="xpl-chapter-num">{String(g.index).padStart(2, "0")}</span>
                    <div className="min-w-0 flex-1">
                      <div className="xpl-chapter-name">{g.title}</div>
                      {time && <div className="xpl-chapter-time">{time}</div>}
                    </div>
                    {badge.kind === "done" && <span className="xpl-pill-done">✓ Done</span>}
                    {badge.kind === "left" && <span className="xpl-pill-red">{badge.label}</span>}
                    {badge.kind === "progress" && <span className="xpl-pill-progress">{badge.label}</span>}
                  </button>
                );
              })}
            </div>
          )}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--xpl-ink-3)]">
            <span className="font-semibold text-[var(--xpl-purple)]">Auto-saves every edit</span>
          </div>
        </div>

        <div className="xpl-card xpl-card-pad xpl-span-snapshot">
          <div className="mb-3 flex items-center justify-between gap-3">
            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--xpl-ink-3)]">Event snapshot</p>
            <button type="button" className="xpl-link-red" onClick={() => onNavigate("account")}>
              My Event →
            </button>
          </div>
          {account?.financialsVisible && (
            <div className="xpl-snapshot-row">
              <div>
                <div className="xpl-snapshot-k">Balance &amp; Payments</div>
                <div className="xpl-snapshot-v text-left">
                  {account.balance > 0.005 ? `${money(account.balance)} left` : "Paid in full"}
                </div>
              </div>
              <button type="button" className="xpl-link-red" onClick={() => onNavigate("account")}>
                View →
              </button>
            </div>
          )}
          {booth && (
            <div className="xpl-snapshot-row">
              <div>
                <div className="xpl-snapshot-k">Photo Booth</div>
              </div>
              <button type="button" className="xpl-pill-done" onClick={() => onNavigate("photobooth", booth.id)}>
                Setup
              </button>
            </div>
          )}
          <div className="xpl-snapshot-row">
            <div>
              <div className="xpl-snapshot-k">Vendor Team</div>
            </div>
            <button type="button" className="xpl-pill-progress" onClick={() => onNavigate("vendors")}>
              {vendors.length} added
            </button>
          </div>
          <div className="xpl-snapshot-row">
            <div>
              <div className="xpl-snapshot-k">People &amp; Guest Access</div>
              <div className="xpl-snapshot-v text-left">
                {people.hosts.length} host{people.hosts.length === 1 ? "" : "s"}
                {people.guests.length > 0 ? ` · ${people.guests.length} guest${people.guests.length === 1 ? "" : "s"} invited` : ""}
              </div>
            </div>
            <button type="button" className="xpl-link-red" onClick={() => onNavigate("people")}>
              Manage →
            </button>
          </div>
          <div className="mt-2 flex items-center gap-2 text-xs text-[var(--xpl-ink-3)]">
            <FontAwesomeIcon icon={faMusic} />
            <span>
              {planning.filledSongSlots}/{planning.totalSongSlots || 0} key songs filled
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
