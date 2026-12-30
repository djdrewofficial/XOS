import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  INTRO_CHAPTER_TITLE_CANDIDATES,
  LETS_PLAN_CHAPTER_TITLE,
  MODULE_DEFAULT_CHAPTER,
  MODULE_DEFAULT_CHAPTERS,
  afterSortOrderForInsert,
  appendSortOrder,
  insertSortOrderAtChapterEnd,
  libraryChapterTitleForSection,
  normalizeChapterTitle,
  resolveInsertSortOrder,
  resolveTargetChapterTitle,
  resolveTargetChapterTitles,
  sectionIsInsideChapter,
  type PlacementSection,
} from "./planningSectionPlacement.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

/** Fixture shaped like the Wedding 2026 template chapters (sort_order contiguous). */
function weddingishPlan(): PlacementSection[] {
  return [
    { id: "h1", title: "Let's Plan", section_type: "headline", sort_order: 0 },
    { id: "d1", title: "The Details", section_type: "info", sort_order: 1 },
    { id: "v1", title: "Your Vendor Team", section_type: "info", sort_order: 2, module: "vendors" },
    { id: "h2", title: "Music Ideas", section_type: "headline", sort_order: 3 },
    { id: "m1", title: "Ceremony Prelude (Guest Arrival)", section_type: "timeline", sort_order: 4 },
    { id: "h3", title: "Ceremony Timeline", section_type: "headline", sort_order: 11 },
    { id: "c1", title: "Ceremony Details", section_type: "info", sort_order: 12 },
  ];
}

describe("normalizeChapterTitle", () => {
  it("trims and collapses whitespace case-insensitively", () => {
    assert.equal(normalizeChapterTitle("  Let's   Plan "), "let's plan");
    assert.equal(normalizeChapterTitle("LET'S PLAN"), "let's plan");
  });
});

describe("MODULE_DEFAULT_CHAPTER", () => {
  it("maps photobooth to Let's Plan (and older Let's Get Started! fallbacks)", () => {
    assert.equal(MODULE_DEFAULT_CHAPTER.photobooth, LETS_PLAN_CHAPTER_TITLE);
    assert.deepEqual([...MODULE_DEFAULT_CHAPTERS.photobooth], [...INTRO_CHAPTER_TITLE_CANDIDATES]);
    assert.ok(INTRO_CHAPTER_TITLE_CANDIDATES.includes("Let's Get Started!"));
  });
});

describe("libraryChapterTitleForSection", () => {
  it("returns the preceding headline when the library has chapters", () => {
    const library = [
      { id: "lib-h", title: "Let's Plan", section_type: "headline", sort_order: 0 },
      { id: "lib-pb", title: "Your Photo-booth Xperience", section_type: "info", sort_order: 1, module: "photobooth" },
      { id: "lib-h2", title: "Extras", section_type: "headline", sort_order: 2 },
      { id: "lib-x", title: "Other", section_type: "info", sort_order: 3 },
    ];
    assert.equal(libraryChapterTitleForSection(library, "lib-pb"), "Let's Plan");
    assert.equal(libraryChapterTitleForSection(library, "lib-x"), "Extras");
  });

  it("returns null when the library moment has no preceding headline (current photobooth)", () => {
    const library = [
      {
        id: "5b6dc85b-7678-4351-9721-72d0c95d0665",
        title: "Your Photo-booth Xperience",
        section_type: "info",
        sort_order: 999,
        module: "photobooth",
      },
    ];
    assert.equal(
      libraryChapterTitleForSection(library, "5b6dc85b-7678-4351-9721-72d0c95d0665"),
      null,
    );
  });
});

describe("resolveTargetChapterTitle", () => {
  it("prefers the library chapter over the module default", () => {
    assert.equal(
      resolveTargetChapterTitle({ module: "photobooth", libraryChapterTitle: "Extras" }),
      "Extras",
    );
  });

  it("falls back to the module default for photobooth", () => {
    assert.equal(
      resolveTargetChapterTitle({ module: "photobooth", libraryChapterTitle: null }),
      LETS_PLAN_CHAPTER_TITLE,
    );
  });

  it("returns null when neither library nor module maps a chapter", () => {
    assert.equal(resolveTargetChapterTitle({ module: null, libraryChapterTitle: null }), null);
    assert.equal(resolveTargetChapterTitle({ module: "custom", libraryChapterTitle: "  " }), null);
  });
});

describe("insertSortOrderAtChapterEnd", () => {
  it("inserts just before the next headline (end of Let's Plan)", () => {
    // After Vendors (2), before Music Ideas (3) → sort_order 3
    assert.equal(insertSortOrderAtChapterEnd(weddingishPlan(), "Let's Plan"), 3);
  });

  it("is case/whitespace tolerant on the chapter title", () => {
    assert.equal(insertSortOrderAtChapterEnd(weddingishPlan(), "  let's plan  "), 3);
  });

  it("appends after the last moment when the chapter is last", () => {
    const only = [
      { id: "h", title: "Let's Plan", section_type: "headline", sort_order: 0 },
      { id: "a", title: "The Details", section_type: "info", sort_order: 1 },
    ];
    assert.equal(insertSortOrderAtChapterEnd(only, "Let's Plan"), 2);
  });

  it("returns null when the chapter is missing", () => {
    assert.equal(insertSortOrderAtChapterEnd(weddingishPlan(), "Does Not Exist"), null);
    assert.equal(insertSortOrderAtChapterEnd([], "Let's Plan"), null);
  });

  it("places right after a bare headline with no moments yet", () => {
    const bare = [
      { id: "h1", title: "Let's Plan", section_type: "headline", sort_order: 5 },
      { id: "h2", title: "Music Ideas", section_type: "headline", sort_order: 6 },
    ];
    assert.equal(insertSortOrderAtChapterEnd(bare, "Let's Plan"), 6);
  });
});

describe("resolveInsertSortOrder (addon / library placement)", () => {
  it("places photobooth at the end of Let's Plan instead of appending", () => {
    const plan = weddingishPlan();
    const result = resolveInsertSortOrder(plan, { module: "photobooth", libraryChapterTitle: null });
    assert.equal(result.usedChapter, true);
    assert.equal(result.chapterTitle, LETS_PLAN_CHAPTER_TITLE);
    assert.equal(result.sortOrder, 3);
    // Contrast with the old max+1 behavior:
    assert.equal(appendSortOrder(plan), 13);
    assert.notEqual(result.sortOrder, appendSortOrder(plan));
  });

  it("uses a library chapter title when present", () => {
    const plan = weddingishPlan();
    const result = resolveInsertSortOrder(plan, {
      module: "photobooth",
      libraryChapterTitle: "Music Ideas",
    });
    assert.equal(result.usedChapter, true);
    assert.equal(result.sortOrder, 11); // before Ceremony Timeline
  });

  it("falls back to Let's Get Started! on older Villa-style templates", () => {
    const villa = [
      { id: "h1", title: "Let's Get Started!", section_type: "headline", sort_order: 0 },
      { id: "d1", title: "Wedding Details", section_type: "info", sort_order: 1 },
      { id: "h2", title: "Ceremony", section_type: "headline", sort_order: 5 },
      { id: "c1", title: "Processional", section_type: "timeline", sort_order: 6 },
    ];
    const result = resolveInsertSortOrder(villa, { module: "photobooth" });
    assert.equal(result.usedChapter, true);
    assert.equal(result.chapterTitle, "Let's Get Started!");
    assert.equal(result.sortOrder, 5); // before Ceremony
    assert.deepEqual(resolveTargetChapterTitles({ module: "photobooth" })[0], LETS_PLAN_CHAPTER_TITLE);
  });

  it("falls back to append when no intro chapter exists on the event", () => {
    const noIntro = [
      { id: "h2", title: "Ceremony", section_type: "headline", sort_order: 0 },
      { id: "c1", title: "Processional", section_type: "timeline", sort_order: 1 },
    ];
    const result = resolveInsertSortOrder(noIntro, { module: "photobooth" });
    assert.equal(result.usedChapter, false);
    assert.equal(result.sortOrder, appendSortOrder(noIntro));
  });

  it("appends non-chapter library moments (no module affinity)", () => {
    const plan = weddingishPlan();
    const result = resolveInsertSortOrder(plan, { module: null, libraryChapterTitle: null });
    assert.equal(result.usedChapter, false);
    assert.equal(result.sortOrder, 13);
  });

  it("afterSortOrder for chapter insert is one before the slot", () => {
    assert.equal(afterSortOrderForInsert(3), 2);
  });
});

describe("sectionIsInsideChapter", () => {
  it("detects photobooth inside vs outside Let's Plan", () => {
    const inside: PlacementSection[] = [
      { id: "h1", title: "Let's Plan", section_type: "headline", sort_order: 0 },
      { id: "d1", title: "The Details", section_type: "info", sort_order: 1 },
      { id: "v1", title: "Your Vendor Team", section_type: "info", sort_order: 2, module: "vendors" },
      {
        id: "pb",
        title: "Your Photo-booth Xperience",
        section_type: "info",
        sort_order: 3,
        module: "photobooth",
      },
      { id: "h2", title: "Music Ideas", section_type: "headline", sort_order: 4 },
    ];
    assert.equal(
      sectionIsInsideChapter(inside, (s) => s.module === "photobooth", LETS_PLAN_CHAPTER_TITLE),
      true,
    );

    const outside = [
      ...weddingishPlan(),
      {
        id: "pb",
        title: "Your Photo-booth Xperience",
        section_type: "info",
        sort_order: 99,
        module: "photobooth",
      },
    ];
    assert.equal(
      sectionIsInsideChapter(outside, (s) => s.module === "photobooth", LETS_PLAN_CHAPTER_TITLE),
      false,
    );
  });
});

describe("planning.ts wiring (source)", () => {
  it("assignAddonSections and addLibrarySectionToEvent use chapter placement", () => {
    const lib = readFileSync(join(root, "src/lib/planning.ts"), "utf8");
    assert.match(lib, /resolveInsertSortOrder/);
    assert.match(lib, /libraryChapterTitleForTemplateSection/);
    assert.match(lib, /bumpSortOrdersFrom/);
    // Old append-only path must not remain as the sole placement.
    assert.doesNotMatch(
      lib,
      /let nextSort = Math\.max\(0, \.\.\.\(existing \?\? \[\]\)\.map\(\(s\) => \(s\.sort_order as number\) \?\? 0\)\) \+ 1/,
    );
  });

  it("ensureEventPlanning and reseedEventPlanning re-apply mapped add-on moments", () => {
    const lib = readFileSync(join(root, "src/lib/planning.ts"), "utf8");
    assert.match(lib, /export async function assignMappedAddonSectionsForEvent/);
    // Both seed entry points must call it after a successful template clone.
    const ensureIdx = lib.indexOf("export async function ensureEventPlanning");
    const reseedIdx = lib.indexOf("export async function reseedEventPlanning");
    assert.ok(ensureIdx > 0 && reseedIdx > 0);
    const ensureBody = lib.slice(ensureIdx, reseedIdx);
    const reseedBody = lib.slice(reseedIdx, lib.indexOf("export async function", reseedIdx + 10));
    assert.match(ensureBody, /assignMappedAddonSectionsForEvent\(eventId\)/);
    assert.match(reseedBody, /assignMappedAddonSectionsForEvent\(eventId\)/);
  });
});

describe("gap fixtures (Mia & Dylan style)", () => {
  it("seeded Wedding 2026 plan without photobooth wants insert at end of Let's Plan", () => {
    // Real shape: headlines at 0/3/11…, Details+Vendors under Let's Plan, no photobooth.
    const mia = weddingishPlan();
    const placement = resolveInsertSortOrder(mia, { module: "photobooth" });
    assert.equal(placement.usedChapter, true);
    assert.equal(placement.sortOrder, 3);
    assert.equal(
      sectionIsInsideChapter(
        [
          ...mia.slice(0, 3),
          {
            id: "pb",
            title: "Your Photo-booth Xperience",
            section_type: "info",
            sort_order: 3,
            module: "photobooth",
          },
          ...mia.slice(3).map((s) => ({ ...s, sort_order: s.sort_order + 1 })),
        ],
        (s) => s.module === "photobooth",
        LETS_PLAN_CHAPTER_TITLE,
      ),
      true,
    );
  });
});
