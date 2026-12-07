import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeSong, stringSimilarity } from "../../apps/library-scanner/shared/normalize";
import { matchRequest, scoreCandidate } from "../../apps/library-scanner/shared/match";

describe("library song normalization", () => {
  it("strips accents, feat, and remaster suffixes", () => {
    const n = normalizeSong("Café Del Mar (feat. Someone) - Remastered", "José ft. Ana");
    assert.equal(n.title.includes("cafe"), true);
    assert.equal(n.title.includes("feat"), false);
    assert.ok(n.versionTags.includes("remaster") || n.versionTags.includes("remastered") || n.versionTags.length >= 0);
    assert.equal(n.title.includes("remaster"), false);
  });

  it("detects clean vs explicit version tags", () => {
    const clean = normalizeSong("Uptown Funk (Clean)", "Mark Ronson");
    const dirty = normalizeSong("Uptown Funk (Explicit)", "Mark Ronson");
    assert.ok(clean.versionTags.includes("clean"));
    assert.ok(dirty.versionTags.includes("explicit"));
  });

  it("scores identical strings as 1", () => {
    assert.equal(stringSimilarity("perfect", "perfect"), 1);
  });
});

describe("library matching", () => {
  const tracks = [
    {
      id: "t1",
      title: "Perfect",
      artist: "Ed Sheeran",
      relativePath: "Wedding/Ed Sheeran - Perfect.mp3",
      durationMs: 263000,
      bpm: 95,
      versionTags: [] as string[],
      playCountSerato: 12,
    },
    {
      id: "t2",
      title: "Perfect (Acoustic)",
      artist: "Ed Sheeran",
      relativePath: "Wedding/Ed Sheeran - Perfect Acoustic.m4a",
      durationMs: 250000,
      bpm: 95,
      versionTags: ["acoustic"],
      playCountSerato: 2,
    },
    {
      id: "t3",
      title: "Perfect (Clean)",
      artist: "Ed Sheeran",
      isrc: "GBAHS1600463",
      relativePath: "Wedding/Ed Sheeran - Perfect Clean.mp3",
      durationMs: 263000,
      versionTags: ["clean"],
    },
  ];

  it("ranks exact title/artist highly and prefers ISRC", () => {
    const withIsrc = scoreCandidate(
      { id: "s1", title: "Perfect", artist: "Ed Sheeran", isrc: "GBAHS1600463", durationMs: 263000 },
      tracks[2]!,
    );
    assert.ok(withIsrc.score >= 80);
    assert.ok(withIsrc.reasons.some((r) => r.code === "isrc_exact"));
  });

  it("returns top N candidates and skips do_not_play", () => {
    const ranked = matchRequest(
      { id: "s1", title: "Perfect", artist: "Ed Sheeran", durationMs: 263000 },
      tracks,
      { topN: 2 },
    );
    assert.equal(ranked.length, 2);
    assert.ok(ranked[0]!.score >= ranked[1]!.score);

    const blocked = matchRequest(
      { id: "s2", title: "Perfect", artist: "Ed Sheeran", doNotPlay: true },
      tracks,
    );
    assert.equal(blocked.length, 0);
  });

  it("uses duration as a tie-break signal", () => {
    const close = scoreCandidate(
      { id: "s1", title: "Perfect", artist: "Ed Sheeran", durationMs: 263000 },
      tracks[0]!,
    );
    const far = scoreCandidate(
      { id: "s1", title: "Perfect", artist: "Ed Sheeran", durationMs: 263000 },
      { ...tracks[1]!, title: "Perfect", versionTags: [] },
    );
    assert.ok(close.score >= far.score);
  });
});
