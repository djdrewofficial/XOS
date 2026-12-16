import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  filterLongPlays,
  filterUnsyncedPlays,
  mergeSyncedPlayKeys,
  seratoRowsToEvents,
  type SeratoSessionRow,
} from "../shared/history.ts";
import {
  encodeSeratoChunk,
  encodeSeratoSessionFile,
  encodeU32Be,
  encodeUtf16Be,
  parseSeratoHistoryDatabase,
  parseSeratoSessionBuffer,
  SERATO_FIELD,
} from "../shared/seratoSession.ts";

describe("parseSeratoSessionBuffer", () => {
  it("parses normal played entries with UTF-16BE paths and times", () => {
    const start = 1_700_000_000;
    const buf = encodeSeratoSessionFile([
      {
        filePath: "/Users/drew/Music/DJ/Café Del Mar.mp3",
        title: "Café Del Mar",
        artist: "Energy 52",
        startSec: start,
        playtimeSec: 180,
        deck: 1,
        played: true,
      },
      {
        filePath: "/Users/drew/Music/DJ/Track B.mp3",
        title: "Track B",
        artist: "Someone",
        startSec: start + 200,
        endSec: start + 260,
        played: true,
      },
    ]);

    const parsed = parseSeratoSessionBuffer(buf);
    assert.equal(parsed.entries.length, 2);
    assert.equal(parsed.entries[0].filePath, "/Users/drew/Music/DJ/Café Del Mar.mp3");
    assert.equal(parsed.entries[0].title, "Café Del Mar");
    assert.equal(parsed.entries[0].artist, "Energy 52");
    assert.equal(parsed.entries[0].startSec, start);
    assert.equal(parsed.entries[0].playtimeSec, 180);
    assert.equal(parsed.entries[0].played, true);
    assert.equal(parsed.entries[0].entryIndex, 0);
    assert.equal(parsed.entries[1].endSec, start + 260);
    assert.equal(parsed.entries[1].entryIndex, 1);
    assert.equal(parsed.warnings.length, 0);
  });

  it("keeps unplayed/skipped entries with played=false", () => {
    const buf = encodeSeratoSessionFile([
      {
        filePath: "/Users/drew/Music/skip.mp3",
        startSec: 1_700_000_100,
        playtimeSec: 5,
        played: false,
      },
      {
        filePath: "/Users/drew/Music/play.mp3",
        startSec: 1_700_000_200,
        playtimeSec: 90,
        played: true,
      },
    ]);
    const parsed = parseSeratoSessionBuffer(buf);
    assert.equal(parsed.entries.length, 2);
    assert.equal(parsed.entries[0].played, false);
    assert.equal(parsed.entries[1].played, true);
  });

  it("handles CJK UTF-16BE strings", () => {
    const buf = encodeSeratoSessionFile([
      {
        filePath: "/Users/drew/Music/日本語/曲.mp3",
        title: "夜の踊り",
        artist: "アーティスト",
        startSec: 1_700_000_300,
        playtimeSec: 120,
        played: true,
      },
    ]);
    const parsed = parseSeratoSessionBuffer(buf);
    assert.equal(parsed.entries[0].title, "夜の踊り");
    assert.equal(parsed.entries[0].artist, "アーティスト");
    assert.ok(parsed.entries[0].filePath.includes("日本語"));
  });

  it("skips unknown chunks and recovers", () => {
    const junk = encodeSeratoChunk("zzzz", Buffer.from([1, 2, 3, 4]));
    const entry = encodeSeratoSessionFile([
      {
        filePath: "/Users/drew/Music/ok.mp3",
        startSec: 1_700_000_400,
        playtimeSec: 60,
        played: true,
      },
    ]);
    // Insert junk after vrsn (first chunk)
    const vrsnEnd = 8 + entry.readUInt32BE(4);
    const buf = Buffer.concat([entry.subarray(0, vrsnEnd), junk, entry.subarray(vrsnEnd)]);
    const parsed = parseSeratoSessionBuffer(buf);
    assert.equal(parsed.entries.length, 1);
    assert.equal(parsed.entries[0].filePath, "/Users/drew/Music/ok.mp3");
  });

  it("returns empty + warning on truncated/corrupt file without throwing", () => {
    const good = encodeSeratoSessionFile([
      {
        filePath: "/Users/drew/Music/a.mp3",
        startSec: 1_700_000_500,
        playtimeSec: 90,
        played: true,
      },
    ]);
    // Truncate mid-chunk
    const truncated = good.subarray(0, Math.min(20, good.length - 1));
    const parsed = parseSeratoSessionBuffer(truncated);
    assert.ok(Array.isArray(parsed.entries));
    assert.ok(parsed.warnings.length > 0 || parsed.entries.length === 0);

    const empty = parseSeratoSessionBuffer(Buffer.alloc(0));
    assert.deepEqual(empty.entries, []);

    const garbage = parseSeratoSessionBuffer(Buffer.from([0xff, 0xfe, 0x00, 0x01, 0xff, 0xff]));
    assert.ok(Array.isArray(garbage.entries));
  });

  it("parses external volume paths in entries", () => {
    const buf = encodeSeratoSessionFile([
      {
        filePath: "/Volumes/DJSSD/Music/House/track.mp3",
        title: "External",
        startSec: 1_700_000_600,
        playtimeSec: 200,
        played: true,
      },
    ]);
    const parsed = parseSeratoSessionBuffer(buf);
    assert.equal(parsed.entries[0].filePath, "/Volumes/DJSSD/Music/House/track.mp3");
  });
});

describe("seratoRowsToEvents + path mapping", () => {
  function toRel(driveRoot: string) {
    return (absolute: string): string | null => {
      const root = driveRoot.replace(/\/$/, "");
      if (!absolute.startsWith(root + "/") && absolute !== root) return null;
      return absolute.slice(root.length + 1);
    };
  }

  it("maps internal and external paths to drive-relative; drops unplayed", () => {
    const rows: SeratoSessionRow[] = [
      {
        filePath: "/Users/drew/Music/a.mp3",
        startMs: 1_700_000_000_000,
        endMs: 1_700_000_000_000 + 120_000,
        sessionFile: "12.session",
        entryIndex: 0,
        played: true,
      },
      {
        filePath: "/Users/drew/Music/skipped.mp3",
        startMs: 1_700_000_100_000,
        endMs: 1_700_000_100_000 + 90_000,
        sessionFile: "12.session",
        entryIndex: 1,
        played: false,
      },
      {
        filePath: "/Volumes/Other/Music/x.mp3",
        startMs: 1_700_000_200_000,
        endMs: 1_700_000_200_000 + 90_000,
        sessionFile: "12.session",
        entryIndex: 2,
        played: true,
      },
    ];
    const events = seratoRowsToEvents(rows, toRel("/Users/drew"));
    assert.equal(events.length, 1);
    assert.equal(events[0].relativePath, "Music/a.mp3");
    assert.equal(events[0].sourceApp, "serato");
    assert.equal(events[0].dedupeKey, "serato:session:12.session#0");
    assert.ok(!events[0].relativePath.startsWith("/"));

    const ext = seratoRowsToEvents(
      [
        {
          filePath: "/Volumes/DJSSD/Music/House/track.mp3",
          startMs: 1_700_000_600_000,
          endMs: 1_700_000_600_000 + 200_000,
          sessionFile: "3.session",
          entryIndex: 0,
          played: true,
        },
      ],
      toRel("/Volumes/DJSSD"),
    );
    assert.equal(ext[0].relativePath, "Music/House/track.mp3");
  });

  it("drops plays at or under 30 seconds", () => {
    const rows: SeratoSessionRow[] = [
      {
        filePath: "/Users/drew/Music/short.mp3",
        startMs: 1000,
        endMs: 1000 + 30_000,
        sessionFile: "1.session",
        entryIndex: 0,
        played: true,
      },
      {
        filePath: "/Users/drew/Music/long.mp3",
        startMs: 2000,
        endMs: 2000 + 31_000,
        sessionFile: "1.session",
        entryIndex: 1,
        played: true,
      },
    ];
    const events = filterLongPlays(seratoRowsToEvents(rows, toRel("/Users/drew")));
    assert.equal(events.length, 1);
    assert.equal(events[0].relativePath, "Music/long.mp3");
  });
});

describe("history dedupe across rescans", () => {
  it("filterUnsyncedPlays drops already-synced keys", () => {
    const events = [
      {
        relativePath: "Music/a.mp3",
        playedAt: "2024-01-01T00:00:00.000Z",
        durationSec: 60,
        sourceApp: "serato" as const,
        dedupeKey: "serato:session:1.session#0",
      },
      {
        relativePath: "Music/b.mp3",
        playedAt: "2024-01-02T00:00:00.000Z",
        durationSec: 90,
        sourceApp: "serato" as const,
        dedupeKey: "serato:session:1.session#1",
      },
    ];
    const unsynced = filterUnsyncedPlays(events, ["serato:session:1.session#0"]);
    assert.equal(unsynced.length, 1);
    assert.equal(unsynced[0].dedupeKey, "serato:session:1.session#1");
  });

  it("mergeSyncedPlayKeys prefers newly synced and caps size", () => {
    const merged = mergeSyncedPlayKeys(["old-a", "old-b"], ["new-1", "old-a"], 3);
    assert.deepEqual(merged, ["new-1", "old-a", "old-b"]);
    const capped = mergeSyncedPlayKeys(["a", "b", "c"], ["d", "e"], 3);
    assert.equal(capped.length, 3);
    assert.deepEqual(capped, ["d", "e", "a"]);
  });

  it("same session entry is never ingested twice after cursor update", () => {
    const buf = encodeSeratoSessionFile([
      {
        filePath: "/Users/drew/Music/DJ/track.mp3",
        startSec: 1_700_000_700,
        playtimeSec: 100,
        played: true,
      },
    ]);
    const parsed = parseSeratoSessionBuffer(buf);
    const rows: SeratoSessionRow[] = parsed.entries.map((e) => ({
      filePath: e.filePath,
      startMs: (e.startSec ?? 0) * 1000,
      endMs: (e.startSec ?? 0) * 1000 + (e.playtimeSec ?? 0) * 1000,
      sessionFile: "5.session",
      entryIndex: e.entryIndex,
      played: e.played,
    }));
    const toRel = (p: string) => (p.startsWith("/Users/drew/") ? p.slice("/Users/drew/".length) : null);
    const first = seratoRowsToEvents(rows, toRel);
    assert.equal(first.length, 1);
    const keys = mergeSyncedPlayKeys([], first.map((e) => e.dedupeKey));
    const second = filterUnsyncedPlays(seratoRowsToEvents(rows, toRel), keys);
    assert.equal(second.length, 0);
  });
});

describe("parseSeratoHistoryDatabase", () => {
  it("reads oses/adat session index + date", () => {
    const adat = Buffer.concat([
      encodeSeratoChunk(SERATO_FIELD.ROW, encodeU32Be(7)),
      encodeSeratoChunk(41, encodeUtf16Be("2024-06-01")),
    ]);
    const buf = Buffer.concat([
      encodeSeratoChunk("vrsn", encodeUtf16Be("1.0")),
      encodeSeratoChunk("oses", encodeSeratoChunk("adat", adat)),
    ]);
    const { sessions, warnings } = parseSeratoHistoryDatabase(buf);
    assert.equal(warnings.length, 0);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].index, 7);
    assert.equal(sessions[0].date, "2024-06-01");
  });
});
