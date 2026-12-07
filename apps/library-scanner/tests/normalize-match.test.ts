import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isCleanVersion,
  isExplicitVersion,
  normalizeSong,
  stringSimilarity,
} from "../shared/normalize.ts";
import { matchRequest, scoreCandidate } from "../shared/match.ts";

describe("normalize", () => {
  it("strips feats, accents, and collects version tags", () => {
    const n = normalizeSong("Cruel Summer (feat. Someone) [Clean]", "Táylor");
    assert.equal(n.title, "cruel summer");
    assert.equal(n.artist, "taylor");
    assert.ok(n.versionTags.includes("clean"));
  });

  it("maps dirty → explicit and remastered → remaster", () => {
    const n = normalizeSong("Song (Dirty Remastered Mix)", "Artist");
    assert.ok(n.versionTags.includes("explicit"));
    assert.ok(n.versionTags.includes("remaster"));
    assert.ok(n.versionTags.includes("mix"));
    assert.equal(isExplicitVersion(n.versionTags), true);
    assert.equal(isCleanVersion(["clean"]), true);
  });

  it("scores identical strings as 1", () => {
    assert.equal(stringSimilarity("hello", "hello"), 1);
    assert.equal(stringSimilarity("", ""), 1);
    assert.ok(stringSimilarity("abcdef", "abcxef") > 0.5);
  });
});

describe("match", () => {
  it("ranks exact title/artist highly and prefers clean on ties", () => {
    const request = {
      id: "r1",
      title: "Levitating",
      artist: "Dua Lipa",
      durationMs: 203_000,
    };
    const tracks = [
      {
        id: "t-explicit",
        title: "Levitating",
        artist: "Dua Lipa",
        relativePath: "Music/Levitating (Explicit).mp3",
        versionTags: ["explicit"],
        durationMs: 203_000,
        playCountSerato: 2,
      },
      {
        id: "t-clean",
        title: "Levitating",
        artist: "Dua Lipa",
        relativePath: "Music/Levitating (Clean).mp3",
        versionTags: ["clean"],
        durationMs: 203_000,
        playCountSerato: 2,
      },
    ];
    const ranked = matchRequest(request, tracks, { topN: 2 });
    assert.ok(ranked.length >= 1);
    assert.equal(ranked[0].trackId, "t-clean");
    assert.ok(ranked[0].score >= 25);
  });

  it("boosts ISRC exact matches", () => {
    const scored = scoreCandidate(
      { id: "r", title: "Other", artist: "X", isrc: "USRC17607839" },
      {
        id: "t",
        title: "Totally Different",
        artist: "Y",
        isrc: "usrc17607839",
        relativePath: "a.mp3",
      },
    );
    assert.ok(scored.reasons.some((r) => r.code === "isrc_exact"));
    assert.ok(scored.score >= 40);
  });

  it("skips do-not-play requests", () => {
    const ranked = matchRequest(
      { id: "r", title: "Song", doNotPlay: true },
      [{ id: "t", title: "Song", relativePath: "a.mp3" }],
    );
    assert.deepEqual(ranked, []);
  });
});
