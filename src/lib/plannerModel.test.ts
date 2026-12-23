import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  chapterProgressBadge,
  daysUntil,
  isMusicPlaylistSection,
  isOnTimeline,
  overallProgress,
  pct,
} from "@/components/planner/plannerModel";
import type { PlanningSection } from "@/lib/planning";

function base(partial: Partial<PlanningSection> & Pick<PlanningSection, "id" | "title">): PlanningSection {
  return {
    icon: null,
    section_type: "timeline",
    intro: null,
    time_label: null,
    client_editable: true,
    guest_enabled: false,
    song_limit: null,
    must_play_limit: null,
    songs_enabled: false,
    questions_enabled: true,
    notes_enabled: true,
    client_notes: null,
    staff_notes: null,
    time_enabled: true,
    is_playlist: false,
    on_timeline: null,
    on_music: null,
    section_cover_url: null,
    permissions: {},
    module: null,
    spotify_sync_playlist_name: null,
    spotify_synced_at: null,
    locked: false,
    sort_order: 0,
    deleted_by_host: false,
    deleted_by_host_name: null,
    questions: [],
    songs: [],
    answered_count: 0,
    must_play_count: 0,
    ...partial,
  };
}

describe("plannerModel", () => {
  it("pct handles empty totals", () => {
    assert.equal(pct(0, 0), 0);
    assert.equal(pct(1, 4), 25);
  });

  it("overallProgress blends questions and song slots", () => {
    assert.equal(
      overallProgress({
        answeredQuestions: 2,
        totalQuestions: 4,
        filledSongSlots: 2,
        totalSongSlots: 4,
      }),
      50,
    );
  });

  it("daysUntil returns an integer for YYYY-MM-DD", () => {
    const n = daysUntil("2099-01-01");
    assert.ok(n != null && n > 0);
  });

  it("isOnTimeline respects explicit flags and auto timeline type", () => {
    assert.equal(isOnTimeline(base({ id: "1", title: "A", section_type: "timeline", on_timeline: null })), true);
    assert.equal(isOnTimeline(base({ id: "2", title: "B", section_type: "info", on_timeline: true })), true);
    assert.equal(isOnTimeline(base({ id: "3", title: "C", section_type: "timeline", on_timeline: false })), false);
    assert.equal(isOnTimeline(base({ id: "4", title: "D", section_type: "headline" })), false);
  });

  it("isMusicPlaylistSection uses song limit rule", () => {
    assert.equal(
      isMusicPlaylistSection(base({ id: "1", title: "Dance", songs_enabled: true, song_limit: 50 })),
      true,
    );
    assert.equal(
      isMusicPlaylistSection(base({ id: "2", title: "First Dance", songs_enabled: true, song_limit: 1 })),
      false,
    );
  });

  it("chapterProgressBadge aggregates question progress", () => {
    const done = chapterProgressBadge([
      base({
        id: "1",
        title: "A",
        questions: [{ id: "q1", prompt: "Q", answer: "yes" } as never],
      }),
    ]);
    assert.equal(done.kind, "done");
    const left = chapterProgressBadge([
      base({
        id: "2",
        title: "B",
        questions: [{ id: "q2", prompt: "Q", answer: "" } as never],
      }),
    ]);
    assert.equal(left.kind, "left");
  });
});
