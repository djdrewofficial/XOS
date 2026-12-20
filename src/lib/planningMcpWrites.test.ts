import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  answerIsNonEmpty,
  buildSongUpdatePatch,
  buildSpotifySearchQuery,
  cleanMusicSearchTitle,
  decideRematchAction,
  extractSpotifyId,
  normalizeMusicMatchText,
  normalizePlannerAnswer,
  pickStrictSpotifyMatch,
  planAnswerWrites,
  planSongWrites,
  scoreSpotifyCandidate,
  songKey,
  stripAccidentalHtml,
  wantsCleanVersion,
  type SpotifyMatchCandidate,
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

describe("section notes sanitization", () => {
  it("strips accidental HTML but preserves multiline client/staff notes", () => {
    assert.equal(stripAccidentalHtml("<p>Client <b>notes</b></p>"), "Client notes");
    assert.equal(
      stripAccidentalHtml("First dance at 8:00\r\nCake cut at 8:30\n\n\nSparkler exit"),
      "First dance at 8:00\nCake cut at 8:30\n\nSparkler exit",
    );
    assert.equal(
      stripAccidentalHtml("<p>Line A</p>\n<p>Line B</p>"),
      "Line A\nLine B",
    );
  });
});

describe("helpers", () => {
  it("extracts Spotify ids and answers emptiness", () => {
    assert.equal(extractSpotifyId({ spotify_uri: "spotify:track:4iV5W9uYEdYUVa79Axb7M" }), "4iV5W9uYEdYUVa79Axb7M");
    assert.equal(answerIsNonEmpty("  x "), true);
    assert.equal(answerIsNonEmpty("  "), false);
  });
});

describe("strict Spotify matcher", () => {
  const cand = (over: Partial<SpotifyMatchCandidate> & Pick<SpotifyMatchCandidate, "providerId" | "title" | "artist">): SpotifyMatchCandidate => ({
    album: null,
    explicit: false,
    ...over,
  });

  it("cleans YouTube/Vibo noise while keeping clean/radio cues", () => {
    assert.equal(
      cleanMusicSearchTitle("We Found Love | Lyrics (Official Video)"),
      "We Found Love",
    );
    assert.equal(
      cleanMusicSearchTitle("All I Do Is Win (Clean) [Official Music Video]"),
      "All I Do Is Win (Clean)",
    );
    assert.match(buildSpotifySearchQuery("Cha Cha Slide | Lyrics", "DJ Casper"), /Cha Cha Slide DJ Casper/);
    assert.ok(wantsCleanVersion("All I Do Is Win (Clean)", "DJ Khaled"));
    assert.equal(
      normalizeMusicMatchText("SZA & Bad Bunny"),
      normalizeMusicMatchText("SZA and Bad Bunny"),
    );
  });

  it("rejects wrong-song top hits from the pilot (I Hope You Dance / Cha Cha Slide / Recessional / DtMF)", () => {
    const hope = pickStrictSpotifyMatch(
      { title: "I Hope You Dance", artist: "Lee Ann Womack" },
      [
        cand({ providerId: "bad1", title: "Back When", artist: "John Ashburn" }),
        cand({ providerId: "good1", title: "I Hope You Dance", artist: "Lee Ann Womack" }),
      ],
    );
    assert.equal(hope.status, "matched");
    if (hope.status === "matched") {
      assert.equal(hope.candidate.providerId, "good1");
      assert.equal(hope.candidate.title, "I Hope You Dance");
    }

    const cha = pickStrictSpotifyMatch(
      { title: "Cha Cha Slide", artist: "DJ Casper" },
      [cand({ providerId: "bad2", title: "Chunky", artist: "Bruno Mars" })],
    );
    assert.equal(cha.status, "manual_fallback");

    const recessional = pickStrictSpotifyMatch(
      { title: "Recessional", artist: "String Quartet" },
      [cand({ providerId: "bad3", title: "Fu-Gee-La", artist: "Fugees" })],
    );
    assert.equal(recessional.status, "manual_fallback");

    const dtmf = pickStrictSpotifyMatch(
      { title: "DtMF", artist: "SZA & Bad Bunny" },
      [
        cand({ providerId: "bad4", title: "Kill Bill", artist: "SZA" }),
        cand({ providerId: "bad5", title: "Un Verano Sin Ti", artist: "Bad Bunny" }),
      ],
    );
    assert.equal(dtmf.status, "manual_fallback");
  });

  it("rejects karaoke / tribute versions unless the input asks for them", () => {
    const karaoke = pickStrictSpotifyMatch(
      { title: "We Found Love", artist: "Rihanna" },
      [
        cand({
          providerId: "k1",
          title: "We Found Love (Karaoke Version)",
          artist: "Karaoke Kit",
          album: "In the Style of Rihanna",
        }),
        cand({ providerId: "good", title: "We Found Love", artist: "Rihanna, Calvin Harris", explicit: false }),
      ],
    );
    assert.equal(karaoke.status, "matched");
    if (karaoke.status === "matched") assert.equal(karaoke.candidate.providerId, "good");

    const onlyKaraoke = pickStrictSpotifyMatch(
      { title: "We Found Love", artist: "Rihanna" },
      [
        cand({
          providerId: "k2",
          title: "We Found Love",
          artist: "Party Tyme Karaoke",
          album: "Made Famous by Rihanna",
        }),
      ],
    );
    assert.equal(onlyKaraoke.status, "manual_fallback");
    assert.match(onlyKaraoke.reason, /karaoke|verified|manual/i);

    const wantsKaraoke = scoreSpotifyCandidate(
      { title: "We Found Love Karaoke", artist: "Rihanna" },
      cand({
        providerId: "k3",
        title: "We Found Love (Karaoke)",
        artist: "Karaoke Stars",
      }),
    );
    assert.equal(wantsKaraoke.ok, true);
  });

  it("respects Clean / Radio Edit requests and falls back instead of linking explicit", () => {
    const onlyExplicit = pickStrictSpotifyMatch(
      { title: "All I Do Is Win (Clean)", artist: "DJ Khaled" },
      [
        cand({
          providerId: "exp",
          title: "All I Do Is Win",
          artist: "DJ Khaled",
          explicit: true,
        }),
      ],
    );
    assert.equal(onlyExplicit.status, "manual_fallback");
    assert.match(onlyExplicit.reason, /explicit|manual|clean|verified/i);

    const prefersClean = pickStrictSpotifyMatch(
      { title: "All I Do Is Win (Clean)", artist: "DJ Khaled" },
      [
        cand({ providerId: "exp", title: "All I Do Is Win", artist: "DJ Khaled", explicit: true }),
        cand({ providerId: "clean", title: "All I Do Is Win", artist: "DJ Khaled", explicit: false }),
      ],
    );
    assert.equal(prefersClean.status, "matched");
    if (prefersClean.status === "matched") assert.equal(prefersClean.candidate.providerId, "clean");
  });

  it("manual fallback keeps couple title/artist/artwork semantics for callers", () => {
    const miss = pickStrictSpotifyMatch(
      { title: "Totally Made Up Song Title XYZ", artist: "Nobody" },
      [cand({ providerId: "x", title: "Something Else", artist: "Someone" })],
    );
    assert.equal(miss.status, "manual_fallback");
    // planSongWrites keeps cover art on manual rows
    const planned = planSongWrites(
      [{ title: "Totally Made Up Song Title XYZ", artist: "Nobody", cover_art_url: "https://vibo/cover.jpg" }],
      new Set(),
      0,
    );
    assert.equal(planned.toInsert[0].artwork_url, "https://vibo/cover.jpg");
    assert.equal(planned.toInsert[0].provider, "manual");
    assert.equal(planned.toInsert[0].title, "Totally Made Up Song Title XYZ");
  });
});

describe("planning_update_song / rematch helpers", () => {
  it("clear_spotify reverts metadata while preserving title/artist/artwork", () => {
    const built = buildSongUpdatePatch(
      {
        title: "All I Do Is Win (Clean)",
        artist: "DJ Khaled",
        note: null,
        artwork_url: "https://vibo/cover.jpg",
        provider: "spotify",
        provider_id: "exp123",
      },
      { clear_spotify: true },
    );
    assert.equal(built.patch.provider, "manual");
    assert.equal(built.patch.provider_id, null);
    assert.equal(built.patch.preview_url, null);
    assert.equal(built.patch.album, null);
    assert.equal(built.match_status, "cleared");
    assert.equal("title" in built.patch, false);
    assert.equal("artwork_url" in built.patch, false);
  });

  it("rematch applies a verified hit or reverts to manual", () => {
    const matched = buildSongUpdatePatch(
      {
        title: "Cha Cha Slide",
        artist: "DJ Casper",
        note: "processional",
        artwork_url: "https://vibo/cha.jpg",
        provider: "manual",
        provider_id: null,
      },
      { rematch_spotify: true },
      {
        status: "matched",
        score: 0.9,
        reason: "Verified",
        candidate: {
          providerId: "good",
          title: "Cha Cha Slide",
          artist: "DJ Casper",
          album: "Cha Cha Slide",
          artworkUrl: "https://spotify/art.jpg",
          previewUrl: "https://p",
          externalUrl: "https://open.spotify.com/track/good",
          durationMs: 120000,
          isrc: "US123",
          explicit: false,
        },
      },
    );
    assert.equal(matched.patch.provider, "spotify");
    assert.equal(matched.patch.provider_id, "good");
    assert.equal(matched.matched_spotify_title, "Cha Cha Slide");
    // Existing Vibo cover art is preserved; Spotify art only fills a blank.
    assert.equal("artwork_url" in matched.patch, false);

    const reverted = buildSongUpdatePatch(
      {
        title: "We Found Love",
        artist: "Rihanna",
        note: null,
        artwork_url: "https://vibo/wfl.jpg",
        provider: "spotify",
        provider_id: "karaoke1",
      },
      { rematch_spotify: true },
      { status: "manual_fallback", reason: "Rejected karaoke/tribute/cover-style candidate." },
    );
    assert.equal(reverted.patch.provider, "manual");
    assert.equal(reverted.patch.provider_id, null);
    assert.equal(reverted.match_status, "manual_fallback");
    assert.equal("title" in reverted.patch, false);
    assert.equal("artwork_url" in reverted.patch, false);
  });

  it("decideRematchAction classifies kept / updated / reverted / stayed", () => {
    assert.equal(
      decideRematchAction(
        { provider: "spotify", provider_id: "a" },
        { status: "matched", score: 1, reason: "ok", candidate: { providerId: "a", title: "T", artist: "A" } },
      ),
      "kept_verified",
    );
    assert.equal(
      decideRematchAction(
        { provider: "spotify", provider_id: "old" },
        { status: "matched", score: 1, reason: "ok", candidate: { providerId: "new", title: "T", artist: "A" } },
      ),
      "updated_match",
    );
    assert.equal(
      decideRematchAction(
        { provider: "spotify", provider_id: "bad" },
        { status: "manual_fallback", reason: "nope" },
      ),
      "reverted_to_manual",
    );
    assert.equal(
      decideRematchAction(
        { provider: "manual", provider_id: null },
        { status: "manual_fallback", reason: "nope" },
      ),
      "stayed_manual",
    );
  });
});
