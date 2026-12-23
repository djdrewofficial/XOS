/* Client-safe planner view helpers. Pure functions for progress, countdown,
   timeline/music/question grouping. No server imports. */

import type { PlanningSection, PlanningQuestion, EventPlanning } from "@/lib/planning";
import { isMusicTabPlaylist } from "@/lib/planningPlaylists";
import { isDoNotPlaySectionTitle } from "@/lib/planningNotes";

export type PlannerView =
  | "overview"
  | "timeline"
  | "music"
  | "questions"
  | "account"
  | "people"
  | "photobooth"
  | "vendors"
  | "activity";

export const PLANNER_VIEWS: PlannerView[] = [
  "overview",
  "timeline",
  "music",
  "questions",
  "account",
  "people",
  "photobooth",
  "vendors",
  "activity",
];

export function isPlannerView(v: string | null | undefined): v is PlannerView {
  return !!v && (PLANNER_VIEWS as string[]).includes(v);
}

export function pct(value: number, total: number): number {
  return total <= 0 ? 0 : Math.round((value / total) * 100);
}

/** Combined planning progress from questions + key song slots. */
export function overallProgress(planning: Pick<EventPlanning, "answeredQuestions" | "totalQuestions" | "filledSongSlots" | "totalSongSlots">): number {
  const qTotal = planning.totalQuestions;
  const sTotal = planning.totalSongSlots;
  const total = qTotal + sTotal;
  if (total <= 0) return 0;
  return Math.round(((planning.answeredQuestions + planning.filledSongSlots) / total) * 100);
}

/** Calendar days from today (local) to eventDate (YYYY-MM-DD). Negative if past. */
export function daysUntil(eventDate: string | null | undefined): number | null {
  if (!eventDate) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(eventDate);
  if (!m) return null;
  const target = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  target.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

export function formatEventShort(eventDate: string | null | undefined): string | null {
  if (!eventDate) return null;
  const d = new Date(eventDate.includes("T") ? eventDate : eventDate + "T00:00:00");
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

export function formatEventLong(eventDate: string | null | undefined): string | null {
  if (!eventDate) return null;
  const d = new Date(eventDate.includes("T") ? eventDate : eventDate + "T00:00:00");
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
}

export function formatEventEyebrow(eventDate: string | null | undefined): string | null {
  if (!eventDate) return null;
  const d = new Date(eventDate.includes("T") ? eventDate : eventDate + "T00:00:00");
  if (Number.isNaN(d.getTime())) return null;
  const weekday = d.toLocaleDateString(undefined, { weekday: "short" }).toUpperCase();
  const rest = d.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" }).toUpperCase();
  return `${weekday} · ${rest}`;
}

export function greetingForNow(name: string): { hello: string; headline: string } {
  const h = new Date().getHours();
  const part = h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
  return {
    hello: `${part}, ${name}`.toUpperCase(),
    headline: "Your celebration starts here.",
  };
}

/** Timeline membership: explicit on_timeline, else auto when section_type is timeline. */
export function isOnTimeline(s: PlanningSection): boolean {
  if (s.section_type === "headline") return false;
  if (s.on_timeline === true) return true;
  if (s.on_timeline === false) return false;
  return s.section_type === "timeline";
}

export function isMusicPlaylistSection(s: PlanningSection): boolean {
  if (s.deleted_by_host) return false;
  if (isDoNotPlaySectionTitle(s.title)) return true; // show Do Not Play in music rail
  if (s.on_music === true) return isMusicTabPlaylist({ songsEnabled: s.songs_enabled, songLimit: s.song_limit });
  if (s.on_music === false) return false;
  return isMusicTabPlaylist({ songsEnabled: s.songs_enabled, songLimit: s.song_limit, deletedByHost: s.deleted_by_host });
}

export type ChapterGroup = {
  key: string;
  index: number; // 1-based display number
  title: string;
  sections: PlanningSection[];
};

/** Group content sections under preceding headline titles. */
export function groupByChapter(sections: PlanningSection[], filter?: (s: PlanningSection) => boolean): ChapterGroup[] {
  const groups: ChapterGroup[] = [];
  let current: ChapterGroup | null = null;
  let idx = 0;
  for (const s of sections) {
    if (s.section_type === "headline") {
      idx += 1;
      current = { key: s.id, index: idx, title: s.title, sections: [] };
      groups.push(current);
      continue;
    }
    if (filter && !filter(s)) continue;
    if (!current) {
      idx += 1;
      current = { key: `ungrouped-${idx}`, index: idx, title: "Your Day", sections: [] };
      groups.push(current);
    }
    current.sections.push(s);
  }
  return groups.filter((g) => g.sections.length > 0);
}

export function sectionQuestionStats(s: PlanningSection): { total: number; answered: number; left: number } {
  const total = s.questions.length;
  const answered = s.questions.filter((q) => (q.answer ?? "").trim() !== "").length;
  return { total, answered, left: Math.max(0, total - answered) };
}

export function sectionComplete(s: PlanningSection): boolean {
  const qs = sectionQuestionStats(s);
  if (qs.total > 0 && qs.left > 0) return false;
  if (s.songs_enabled && s.song_limit != null && s.song_limit > 0 && s.songs.length < s.song_limit) {
    // Key song slots not full - treat as incomplete only when limit is small (moments)
    if (s.song_limit < 10) return false;
  }
  if (qs.total === 0 && !(s.songs_enabled && s.song_limit != null && s.song_limit > 0 && s.song_limit < 10)) {
    // No questions and not a key-song moment: done if notes filled or songs exist or module
    if (s.module) return true;
    if (s.songs_enabled) return s.songs.length > 0;
    return true;
  }
  return qs.left === 0;
}

export function sectionProgressBadge(s: PlanningSection): { kind: "done" | "left" | "progress" | "none"; label: string } {
  const qs = sectionQuestionStats(s);
  if (qs.total > 0) {
    if (qs.left === 0) return { kind: "done", label: "Done" };
    if (qs.answered === 0) return { kind: "left", label: `${qs.left} left` };
    return { kind: "progress", label: `${qs.answered}/${qs.total}` };
  }
  if (s.songs_enabled && s.song_limit != null && s.song_limit > 0 && s.song_limit < 10) {
    const n = s.songs.length;
    if (n >= s.song_limit) return { kind: "done", label: "Done" };
    return { kind: "progress", label: `${n}/${s.song_limit}` };
  }
  if (s.module === "photobooth") return { kind: "none", label: "Setup" };
  if (s.module === "vendors") return { kind: "none", label: "" };
  return { kind: "none", label: "" };
}

/** Aggregate progress for an Overview chapter row. */
export function chapterProgressBadge(
  sections: PlanningSection[],
): { kind: "done" | "left" | "progress" | "none"; label: string } {
  let total = 0;
  let answered = 0;
  for (const s of sections) {
    const qs = sectionQuestionStats(s);
    total += qs.total;
    answered += qs.answered;
  }
  if (total > 0) {
    const left = total - answered;
    if (left === 0) return { kind: "done", label: "Done" };
    if (answered === 0) return { kind: "left", label: `${left} left` };
    return { kind: "progress", label: `${answered}/${total}` };
  }
  const songMoments = sections.filter((s) => s.songs_enabled && s.song_limit != null && s.song_limit > 0 && s.song_limit < 10);
  if (songMoments.length > 0) {
    const filled = songMoments.filter((s) => s.songs.length >= (s.song_limit ?? 0)).length;
    if (filled === songMoments.length) return { kind: "done", label: "Done" };
    return { kind: "progress", label: `${filled}/${songMoments.length}` };
  }
  if (sections.every(sectionComplete)) return { kind: "done", label: "Done" };
  return { kind: "none", label: "" };
}

export type FlatQuestion = {
  question: PlanningQuestion;
  section: PlanningSection;
  group: string | null;
};

export function flattenQuestions(sections: PlanningSection[]): FlatQuestion[] {
  const out: FlatQuestion[] = [];
  let group: string | null = null;
  for (const s of sections) {
    if (s.section_type === "headline") {
      group = s.title;
      continue;
    }
    if (!s.questions_enabled || s.questions.length === 0) continue;
    if (s.module === "photobooth") continue;
    for (const q of s.questions) out.push({ question: q, section: s, group });
  }
  return out;
}

/** First incomplete guided step for "pick up where you left off". */
export function nextIncompleteSection(sections: PlanningSection[]): PlanningSection | null {
  let lastGroup: string | null = null;
  for (const s of sections) {
    if (s.section_type === "headline") {
      lastGroup = s.title;
      continue;
    }
    const hasContent = !!s.module || s.songs_enabled || s.questions.length > 0;
    if (!hasContent) continue;
    if (!sectionComplete(s)) return Object.assign(s, { group: lastGroup });
  }
  return null;
}

export function totalSongCount(sections: PlanningSection[]): number {
  return sections.reduce((n, s) => n + (s.songs_enabled ? s.songs.length : 0), 0);
}

export function mustPlayCount(sections: PlanningSection[]): number {
  return sections.reduce((n, s) => n + s.songs.filter((x) => x.must_play).length, 0);
}

export function doNotPlaySongCount(sections: PlanningSection[]): number {
  return sections
    .filter((s) => isDoNotPlaySectionTitle(s.title))
    .reduce((n, s) => n + s.songs.length, 0);
}

export function findPhotoboothSection(sections: PlanningSection[]): PlanningSection | null {
  return sections.find((s) => s.module === "photobooth") ?? null;
}

export function findVendorsSection(sections: PlanningSection[]): PlanningSection | null {
  return sections.find((s) => s.module === "vendors") ?? null;
}
