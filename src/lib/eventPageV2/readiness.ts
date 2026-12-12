/**
 * Run-of-show readiness checklist for the v2 Planning tab.
 * Pure: no I/O. Missing items link to where office can fill them.
 *
 * "Ready" must never be reported from missing data: every item defaults to
 * open unless the data that proves it is present.
 */

import { demoSongRoleForSectionTitle } from "@/lib/demoModeAnswers";
import type { PlanningSource } from "./planningSource";

export type ReadinessHref =
  | { kind: "tab"; tab: string; hash?: string }
  | { kind: "external"; href: string }
  | { kind: "planner"; path: string };

export type ReadinessItemId =
  | "planning_source"
  | "demo_mode"
  | "timeline_times"
  | "grand_entrance"
  | "first_dance"
  | "special_dances"
  | "ceremony"
  | "vendor_list"
  | "guest_count"
  | "vibo_link"
  | "vibo_export"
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
  /** Moments the couple removed in the app do not count toward readiness. */
  deleted_by_host_at?: string | null;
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
  /** Uploaded PDF files on the event (Vibo exports / timeline PDFs). */
  vibo_pdf_count?: number;
  planning_seeded?: boolean;
  /** Demo Mode seeds sample planner data, which must never read as ready. */
  demo_mode?: boolean;
  sections: ReadinessSection[];
  songs: ReadinessSong[];
};

function roleFor(title: string): string | null {
  return demoSongRoleForSectionTitle(title);
}

function filled(v: string | null | undefined): boolean {
  return !!(v && String(v).trim());
}

function sectionHasSongs(sectionId: string, songs: ReadinessSong[]): boolean {
  return songs.some((s) => s.section_id === sectionId && !s.do_not_play);
}

function liveSections(sections: ReadinessSection[]): ReadinessSection[] {
  return sections.filter((s) => !s.deleted_by_host_at);
}

function findByRoles(sections: ReadinessSection[], roles: string[]): ReadinessSection[] {
  return sections.filter((s) => {
    if (s.section_type === "headline") return false;
    const role = roleFor(s.title);
    return role != null && roles.includes(role);
  });
}

function plannerHref(hash?: string): ReadinessHref {
  return { kind: "tab", tab: "planning", hash: hash ?? "planner" };
}

/** Build the checklist for the chosen planning source. */
export function buildReadinessChecklist(input: ReadinessInput): ReadinessItem[] {
  const items: ReadinessItem[] = [];
  const guests = input.guest_count != null && Number(input.guest_count) > 0;

  if (input.source == null) {
    items.push({
      id: "planning_source",
      label: "Planning source chosen",
      done: false,
      href: plannerHref("planner"),
      detail: "Pick XOS Planner or Vibo for this event",
    });
  }

  if (input.demo_mode) {
    items.push({
      id: "demo_mode",
      label: "Demo mode off",
      done: false,
      href: { kind: "tab", tab: "planning", hash: "app-access" },
      detail: "Planner data is sample content while Demo Mode is on",
    });
  }

  items.push({
    id: "guest_count",
    label: "Guest count",
    done: guests,
    href: { kind: "tab", tab: "overview" },
    detail: guests ? `${input.guest_count} guests` : null,
  });

  items.push({
    id: "vendor_list",
    label: "Vendor list",
    done: input.vendor_count > 0,
    href: { kind: "tab", tab: "crew" },
    detail: input.vendor_count > 0 ? `${input.vendor_count} vendor${input.vendor_count === 1 ? "" : "s"}` : null,
  });

  if (input.source === "vibo") {
    items.push({
      id: "vibo_link",
      label: "Vibo event link",
      done: filled(input.vibo_link),
      href: plannerHref("vibo"),
    });
    const pdfs = input.vibo_pdf_count ?? 0;
    items.push({
      id: "vibo_export",
      label: "Vibo export uploaded",
      done: pdfs > 0,
      href: plannerHref("vibo"),
      detail: pdfs > 0 ? `${pdfs} PDF${pdfs === 1 ? "" : "s"} on file` : "Upload the Vibo PDF so the run of show has the music",
    });
    items.push({
      id: "vibo_timeline",
      label: "Timeline document",
      done: filled(input.gdrive_timeline),
      href: { kind: "tab", tab: "files" },
      detail: filled(input.gdrive_timeline) ? null : "Add the Google Drive timeline link",
    });
    return items;
  }

  if (input.source == null) return items;

  // XOS Planner path
  const sections = liveSections(input.sections);
  if (!input.planning_seeded && sections.length === 0) {
    items.push({
      id: "planner_seeded",
      label: "XOS Planner started",
      done: false,
      href: plannerHref("planner"),
      detail: "Apply a planning template or open the planner",
    });
    return items;
  }

  // The planner only asks for a time on moments with time_enabled. When none do,
  // the clock comes from the Google Drive timeline instead.
  const tl = sections.filter((s) => s.section_type === "timeline");
  const timed = tl.filter((s) => s.time_enabled);
  const withTime = timed.filter((s) => filled(s.time_label));
  let timesDone: boolean;
  let timesDetail: string;
  if (tl.length === 0) {
    timesDone = false;
    timesDetail = "No timeline moments yet";
  } else if (timed.length > 0) {
    timesDone = withTime.length === timed.length;
    timesDetail = `${withTime.length} of ${timed.length} moments have a time`;
  } else {
    timesDone = filled(input.gdrive_timeline);
    timesDetail = timesDone
      ? "Times from the Google Drive timeline"
      : "Planner moments don't ask for times. Add a Google Drive timeline.";
  }
  items.push({
    id: "timeline_times",
    label: "Timeline times",
    done: timesDone,
    href: timed.length > 0 || tl.length === 0 ? plannerHref("planner") : { kind: "tab", tab: "files" },
    detail: timesDetail,
  });

  const hasSongOrNotes = (s: ReadinessSection) => sectionHasSongs(s.id, input.songs) || filled(s.client_notes);

  const entrance = findByRoles(sections, ["tl-entrance"]);
  items.push({
    id: "grand_entrance",
    label: "Grand entrance names / song",
    done: entrance.length > 0 && entrance.every(hasSongOrNotes),
    href: plannerHref("planner"),
    detail: entrance.length === 0 ? "No entrance moment in the planner" : null,
  });

  const firstDance = findByRoles(sections, ["tl-first-dance"]);
  items.push({
    id: "first_dance",
    label: "First dance song",
    done: firstDance.length > 0 && firstDance.every((s) => sectionHasSongs(s.id, input.songs)),
    href: plannerHref("planner"),
    detail: firstDance.length === 0 ? "No first dance moment in the planner" : null,
  });

  // Optional moments: absent (or removed by the couple) is fine; present means
  // every one needs a song or a note.
  const special = findByRoles(sections, ["tl-father-daughter", "tl-mother-son", "tl-parent-dances"]);
  items.push({
    id: "special_dances",
    label: "Special dances",
    done: special.every(hasSongOrNotes),
    href: plannerHref("planner"),
    detail: special.length === 0 ? "No parent / special dance moments (optional)" : null,
  });

  const ceremony = findByRoles(sections, ["tl-seating", "tl-processional", "tl-bridal", "tl-recessional"]);
  items.push({
    id: "ceremony",
    label: "Ceremony details",
    done: ceremony.every(hasSongOrNotes),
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
    deleted_by_host_at?: string | null;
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
    .filter((s) => s.section_type !== "headline" && !s.deleted_by_host_at)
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
