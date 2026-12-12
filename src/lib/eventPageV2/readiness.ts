/**
 * Run-of-show readiness checklist for the v2 Planning tab.
 * Pure: no I/O. Missing items link to where office can fill them.
 */

import { demoSongRoleForSectionTitle } from "@/lib/demoModeAnswers";
import type { PlanningSource } from "./planningSource";

export type ReadinessHref =
  | { kind: "tab"; tab: string; hash?: string }
  | { kind: "external"; href: string }
  | { kind: "planner"; path: string };

export type ReadinessItemId =
  | "timeline_times"
  | "grand_entrance"
  | "first_dance"
  | "special_dances"
  | "ceremony"
  | "vendor_list"
  | "guest_count"
  | "vibo_link"
  | "vibo_timeline"
  | "planner_seeded";

export type ReadinessItem = {
  id: ReadinessItemId;
  label: string;
  done: boolean;
  /** Where to fill it when missing. */
  href: ReadinessHref;
  detail?: string | null;
};

export type ReadinessSection = {
  id: string;
  title: string;
  section_type?: string | null;
  time_label?: string | null;
  time_enabled?: boolean | null;
  client_notes?: string | null;
  songCount?: number;
};

export type ReadinessSong = {
  section_id: string;
  title?: string | null;
  do_not_play?: boolean | null;
};

export type ReadinessInput = {
  source: PlanningSource | null;
  guest_count: number | null | undefined;
  vendor_count: number;
  vibo_link?: string | null;
  gdrive_timeline?: string | null;
  planning_seeded?: boolean;
  sections: ReadinessSection[];
  songs: ReadinessSong[];
};

function roleFor(title: string): string | null {
  return demoSongRoleForSectionTitle(title);
}

function sectionHasSongs(sectionId: string, songs: ReadinessSong[]): boolean {
  return songs.some((s) => s.section_id === sectionId && !s.do_not_play);
}

function findByRoles(sections: ReadinessSection[], roles: string[]): ReadinessSection[] {
  return sections.filter((s) => {
    const role = roleFor(s.title);
    return role != null && roles.includes(role);
  });
}

function timelineSections(sections: ReadinessSection[]): ReadinessSection[] {
  return sections.filter((s) => {
    if (s.section_type === "headline") return false;
    if (s.section_type === "timeline") return true;
    if (s.time_enabled) return true;
    const role = roleFor(s.title);
    return role != null && role.startsWith("tl-");
  });
}

function plannerHref(hash?: string): ReadinessHref {
  return { kind: "tab", tab: "planning", hash: hash ?? "planner" };
}

/** Build the checklist for the chosen planning source. */
export function buildReadinessChecklist(input: ReadinessInput): ReadinessItem[] {
  const items: ReadinessItem[] = [];

  items.push({
    id: "guest_count",
    label: "Guest count",
    done: input.guest_count != null && Number(input.guest_count) > 0,
    href: { kind: "tab", tab: "overview" },
    detail: input.guest_count != null && Number(input.guest_count) > 0 ? `${input.guest_count} guests` : null,
  });

  items.push({
    id: "vendor_list",
    label: "Vendor list",
    done: input.vendor_count > 0,
    href: { kind: "tab", tab: "crew", hash: "vendors" },
    detail: input.vendor_count > 0 ? `${input.vendor_count} vendor${input.vendor_count === 1 ? "" : "s"}` : null,
  });

  if (input.source === "vibo") {
    const hasVibo = !!(input.vibo_link && String(input.vibo_link).trim());
    items.push({
      id: "vibo_link",
      label: "Vibo event link",
      done: hasVibo,
      href: plannerHref("vibo"),
    });
    items.push({
      id: "vibo_timeline",
      label: "Timeline document",
      done: !!(input.gdrive_timeline && String(input.gdrive_timeline).trim()),
      href: { kind: "tab", tab: "files" },
      detail: "Google Drive timeline or a Vibo PDF on Files",
    });
    return items;
  }

  if (input.source == null) {
    // No source yet: only guests + vendors until office picks XOS or Vibo.
    return items;
  }

  // XOS Planner path
  if (!input.planning_seeded && input.sections.length === 0) {
    items.push({
      id: "planner_seeded",
      label: "XOS Planner started",
      done: false,
      href: plannerHref("planner"),
      detail: "Apply a planning template or open the planner",
    });
    return items;
  }

  const tl = timelineSections(input.sections);
  const withTime = tl.filter((s) => !!(s.time_label && String(s.time_label).trim()));
  const timesDone = tl.length === 0 ? false : withTime.length >= Math.ceil(tl.length * 0.5);
  items.push({
    id: "timeline_times",
    label: "Timeline times",
    done: timesDone,
    href: plannerHref("planner"),
    detail:
      tl.length === 0
        ? "No timeline moments yet"
        : `${withTime.length} of ${tl.length} moments have a time`,
  });

  const entrance = findByRoles(input.sections, ["tl-entrance"]);
  const entranceDone =
    entrance.length > 0 &&
    entrance.every(
      (s) =>
        sectionHasSongs(s.id, input.songs) || !!(s.client_notes && s.client_notes.trim()),
    );
  items.push({
    id: "grand_entrance",
    label: "Grand entrance names / song",
    done: entranceDone,
    href: plannerHref("planner"),
    detail: entrance.length === 0 ? "No entrance moment in the planner" : null,
  });

  const firstDance = findByRoles(input.sections, ["tl-first-dance"]);
  const firstDone =
    firstDance.length > 0 && firstDance.every((s) => sectionHasSongs(s.id, input.songs));
  items.push({
    id: "first_dance",
    label: "First dance song",
    done: firstDone,
    href: plannerHref("planner"),
    detail: firstDance.length === 0 ? "No first dance moment in the planner" : null,
  });

  const special = findByRoles(input.sections, [
    "tl-father-daughter",
    "tl-mother-son",
    "tl-parent-dances",
  ]);
  const specialDone =
    special.length === 0
      ? true
      : special.some((s) => sectionHasSongs(s.id, input.songs) || !!(s.client_notes && s.client_notes.trim()));
  items.push({
    id: "special_dances",
    label: "Special dances",
    done: specialDone,
    href: plannerHref("planner"),
    detail:
      special.length === 0
        ? "No parent / special dance moments (optional)"
        : null,
  });

  const ceremony = findByRoles(input.sections, [
    "tl-seating",
    "tl-processional",
    "tl-bridal",
    "tl-recessional",
  ]);
  const ceremonyDone =
    ceremony.length === 0
      ? true
      : ceremony.some(
          (s) =>
            sectionHasSongs(s.id, input.songs) ||
            !!(s.time_label && s.time_label.trim()) ||
            !!(s.client_notes && s.client_notes.trim()),
        );
  items.push({
    id: "ceremony",
    label: "Ceremony details",
    done: ceremonyDone,
    href: plannerHref("planner"),
    detail: ceremony.length === 0 ? "No ceremony moments (optional for non-ceremony events)" : null,
  });

  return items;
}

export function readinessOpenCount(items: ReadinessItem[]): number {
  return items.filter((i) => !i.done).length;
}

export function readinessIsClean(items: ReadinessItem[]): boolean {
  return items.length > 0 && items.every((i) => i.done);
}

/** Day-of preview rows the DJ sees (read-only). */
export type DayOfMoment = {
  id: string;
  title: string;
  time: string | null;
  notes: string | null;
  songs: Array<{ title: string; artist: string | null }>;
};

export function buildDayOfPreview(args: {
  sections: Array<{
    id: string;
    title: string;
    section_type?: string | null;
    time_label?: string | null;
    client_notes?: string | null;
    sort_order?: number;
  }>;
  songs: Array<{
    section_id: string;
    title: string;
    artist?: string | null;
    do_not_play?: boolean | null;
    sort_order?: number;
  }>;
}): DayOfMoment[] {
  const songsBySec = new Map<string, Array<{ title: string; artist: string | null; sort: number }>>();
  for (const s of args.songs) {
    if (s.do_not_play) continue;
    const list = songsBySec.get(s.section_id) ?? [];
    list.push({
      title: s.title || "Untitled",
      artist: s.artist ?? null,
      sort: s.sort_order ?? 0,
    });
    songsBySec.set(s.section_id, list);
  }
  return [...args.sections]
    .filter((s) => s.section_type !== "headline")
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((s) => {
      const songs = (songsBySec.get(s.id) ?? [])
        .sort((a, b) => a.sort - b.sort)
        .map(({ title, artist }) => ({ title, artist }));
      return {
        id: s.id,
        title: s.title || "Moment",
        time: s.time_label?.trim() || null,
        notes: s.client_notes?.trim() || null,
        songs,
      };
    })
    .filter((m) => m.time || m.notes || m.songs.length > 0 || roleFor(m.title)?.startsWith("tl-"));
}
