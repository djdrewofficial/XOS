/** Pure helpers for placing add-on / library planner moments into the right
    chapter. Chapters are not a DB column — both XOS `/portal/plan` (`groupByChapter`)
    and xpress-client `loadOverview` group content sections under the preceding
    `section_type = 'headline'` row by `sort_order`. */

export const LETS_PLAN_CHAPTER_TITLE = "Let's Plan";

/** Intro / planning chapter titles used across templates. Wedding 2026 uses
    "Let's Plan"; older Villa-style templates use "Let's Get Started!". */
export const INTRO_CHAPTER_TITLE_CANDIDATES = [
  LETS_PLAN_CHAPTER_TITLE,
  "Let's Get Started!",
] as const;

/** Modules that should land in a known chapter when the library has no
    preceding headline of its own (photobooth lives alone in Section Templates).
    Values are tried in order against the event's headlines. */
export const MODULE_DEFAULT_CHAPTERS: Readonly<Record<string, readonly string[]>> = {
  photobooth: INTRO_CHAPTER_TITLE_CANDIDATES,
};

export type PlacementSection = {
  id?: string;
  title: string;
  section_type: string;
  sort_order: number;
  module?: string | null;
  template_section_id?: string | null;
  /** Host-deleted rows keep their slot, but a deleted headline no longer starts a chapter. */
  deleted?: boolean;
};

function startsChapter(s: PlacementSection): boolean {
  return s.section_type === "headline" && !s.deleted;
}

export function normalizeChapterTitle(title: string | null | undefined): string {
  return (title ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/** Preceding headline title for a library section (same template, by sort_order). */
export function libraryChapterTitleForSection(
  librarySections: ReadonlyArray<PlacementSection & { id: string }>,
  templateSectionId: string,
): string | null {
  const sorted = [...librarySections].sort((a, b) => a.sort_order - b.sort_order);
  const idx = sorted.findIndex((s) => s.id === templateSectionId);
  if (idx < 0) return null;
  for (let i = idx - 1; i >= 0; i -= 1) {
    if (sorted[i].section_type === "headline") return sorted[i].title;
  }
  return null;
}

/** Ordered chapter titles to try for a cloned library/add-on moment. */
export function resolveTargetChapterTitles(opts: {
  module?: string | null;
  libraryChapterTitle?: string | null;
}): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (title: string | null | undefined) => {
    const t = title?.trim();
    if (!t) return;
    const key = normalizeChapterTitle(t);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(t);
  };
  push(opts.libraryChapterTitle);
  const mod = (opts.module ?? "").trim();
  for (const t of MODULE_DEFAULT_CHAPTERS[mod] ?? []) push(t);
  return out;
}

/** Resolve which event chapter a cloned library/add-on moment should join. */
export function resolveTargetChapterTitle(opts: {
  module?: string | null;
  libraryChapterTitle?: string | null;
}): string | null {
  return resolveTargetChapterTitles(opts)[0] ?? null;
}

/** Insert `sort_order` at the end of a chapter group (= just before the next
    headline, or max+1 when the chapter is last). Matches the mobile
    `/api/mobile/planning/sections` "add into group" slot. Returns null when the
    chapter headline is missing on the event. */
export function insertSortOrderAtChapterEnd(
  sections: ReadonlyArray<PlacementSection>,
  chapterTitle: string,
): number | null {
  const sorted = [...sections].sort((a, b) => a.sort_order - b.sort_order);
  const want = normalizeChapterTitle(chapterTitle);
  if (!want) return null;
  const chapterIdx = sorted.findIndex(
    (s) => startsChapter(s) && normalizeChapterTitle(s.title) === want,
  );
  if (chapterIdx < 0) return null;
  const maxOrder = sorted.length ? Math.max(...sorted.map((s) => s.sort_order)) : -1;
  const nextHeadline = sorted.slice(chapterIdx + 1).find(startsChapter);
  return nextHeadline ? nextHeadline.sort_order : maxOrder + 1;
}

/** Fallback when no chapter target applies: append after the current max. */
export function appendSortOrder(sections: ReadonlyArray<Pick<PlacementSection, "sort_order">>): number {
  if (!sections.length) return 0;
  return Math.max(...sections.map((s) => s.sort_order ?? 0)) + 1;
}

/** Prefer chapter-end placement when a target chapter exists; else append.
    Tries library chapter first, then module defaults (Let's Plan, then
    Let's Get Started! for photobooth on older templates). */
export function resolveInsertSortOrder(
  sections: ReadonlyArray<PlacementSection>,
  opts: { module?: string | null; libraryChapterTitle?: string | null },
): { sortOrder: number; chapterTitle: string | null; usedChapter: boolean } {
  const candidates = resolveTargetChapterTitles(opts);
  for (const chapterTitle of candidates) {
    const atEnd = insertSortOrderAtChapterEnd(sections, chapterTitle);
    if (atEnd != null) {
      return { sortOrder: atEnd, chapterTitle, usedChapter: true };
    }
  }
  return {
    sortOrder: appendSortOrder(sections),
    chapterTitle: candidates[0] ?? null,
    usedChapter: false,
  };
}

/** Re-slot sections that were on the event before its template was seeded: their
    sort_order was picked against an empty plan, so it collides with the template's.
    Returns only the rows whose sort_order must change. */
export function planPreSeedRelocations(
  sections: ReadonlyArray<PlacementSection & { id: string }>,
  moving: ReadonlyArray<{ id: string; libraryChapterTitle?: string | null }>,
): { id: string; sort_order: number }[] {
  const movingIds = new Set(moving.map((m) => m.id));
  const byId = new Map(sections.map((s) => [s.id, s]));
  let placed = sections.filter((s) => !movingIds.has(s.id));
  for (const m of moving) {
    const row = byId.get(m.id);
    if (!row) continue;
    const { sortOrder } = resolveInsertSortOrder(placed, {
      module: row.module,
      libraryChapterTitle: m.libraryChapterTitle,
    });
    placed = placed
      .map((s) => (s.sort_order >= sortOrder ? { ...s, sort_order: s.sort_order + 1 } : s))
      .concat({ ...row, sort_order: sortOrder });
  }
  return placed
    .filter((s) => s.sort_order !== byId.get(s.id)?.sort_order)
    .map((s) => ({ id: s.id, sort_order: s.sort_order }));
}

/** True when a section with this module is already inside the named chapter
    (for audit / fixture checks — not used for writes). */
export function sectionIsInsideChapter(
  sections: ReadonlyArray<PlacementSection>,
  sectionMatcher: (s: PlacementSection) => boolean,
  chapterTitle: string,
): boolean {
  const sorted = [...sections].sort((a, b) => a.sort_order - b.sort_order);
  const want = normalizeChapterTitle(chapterTitle);
  let inChapter = false;
  for (const s of sorted) {
    if (startsChapter(s)) {
      inChapter = normalizeChapterTitle(s.title) === want;
      continue;
    }
    if (inChapter && sectionMatcher(s)) return true;
  }
  return false;
}
