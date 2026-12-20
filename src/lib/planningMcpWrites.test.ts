import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  answerIsNonEmpty,
  extractSpotifyId,
  normalizePlannerAnswer,
  planAnswerWrites,
  planSongWrites,
  songKey,
  stripAccidentalHtml,
} from "./planningMcpWrites.ts";

describe("normalizePlannerAnswer", () => {
  it("stores text, Yes/No, numbers, and pipe-joined multiselect", () => {
    assert.equal(normalizePlannerAnswer("  hello "), "hello");
    assert.equal(normalizePlannerAnswer(true), "Yes");
    assert.equal(normalizePlannerAnswer(false), "No");
    assert.equal(normalizePlannerAnswer(7), "7");
    assert.equal(normalizePlannerAnswer(["A", "B"]), "A|B");
    assert.equal(normalizePlannerAnswer("   "), null);
    assert.equal(normalizePlannerAnswer([]), null);
  });
});

describe("planAnswerWrites", () => {
  it("skips non-empty answers unless overwrite is true", () => {
    const existing = new Map<string, string | null>([
      ["11111111-1111-4111-8111-111111111111", "already"],
      ["22222222-2222-4222-8222-222222222222", null],
    ]);
    const known = new Set(existing.keys());
    const items = [
      { question_id: "11111111-1111-4111-8111-111111111111", answer: "new" },
      { question_id: "22222222-2222-4222-8222-222222222222", answer: "fresh" },
    ];
    const soft = planAnswerWrites(items, existing, known, false);
    assert.deepEqual(soft.skipped, ["11111111-1111-4111-8111-111111111111"]);
    assert.equal(soft.toUpsert.length, 1);
    assert.equal(soft.toUpsert[0].answer, "fresh");

    const hard = planAnswerWrites(items, existing, known, true);
    assert.equal(hard.skipped.length, 0);
    assert.equal(hard.toUpsert.length, 2);
  });

  it("rejects unknown question ids", () => {
    const planned = planAnswerWrites(
      [{ question_id: "33333333-3333-4333-8333-333333333333", answer: "x" }],
      new Map(),
      new Set(),
      false,
    );
    assert.equal(planned.errors.length, 1);
    assert.match(planned.errors[0].error, /not on this event/);
  });
});

describe("planSongWrites", () => {
  it("preserves order, skips duplicates, and parses Spotify ids", () => {
    const existing = new Set([songKey("No Hands", "Waka Flocka")]);
    const planned = planSongWrites(
      [
        { title: "No Hands", artist: "Waka Flocka", cover_art_url: "https://img" },
        { title: "Yeah!", artist: "Usher", spotify_uri: "spotify:track:abc123XYZ0", is_must_play: true },
        { title: "  ", artist: "x" },
        { title: "Yeah!", artist: "Usher" },
      ],
      existing,
      3,
    );
    assert.equal(planned.skipped.length, 2);
    assert.equal(planned.errors.length, 1);
    assert.equal(planned.toInsert.length, 1);
    assert.equal(planned.toInsert[0].sort_order, 3);
    assert.equal(planned.toInsert[0].provider, "spotify");
    assert.equal(planned.toInsert[0].provider_id, "abc123XYZ0");
    assert.equal(planned.toInsert[0].must_play, true);
  });
});

describe("helpers", () => {
  it("strips accidental HTML and extracts Spotify ids", () => {
    assert.equal(stripAccidentalHtml("<p>Client <b>notes</b></p>"), "Client notes");
    assert.equal(extractSpotifyId({ spotify_uri: "spotify:track:4iV5W9uYEdYUVa79Axb7M" }), "4iV5W9uYEdYUVa79Axb7M");
    assert.equal(answerIsNonEmpty("  x "), true);
    assert.equal(answerIsNonEmpty("  "), false);
  });
});
