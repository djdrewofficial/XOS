import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  filterNewPlays,
  mergeSyncedPlayKeys,
  parseSeratoSessionBinary,
  seratoRowsToEvents,
  type PlayHistoryEvent,
  type SeratoSessionRow,
} from "../shared/history.ts";
import {
  buildSeratoSessionFile,
  decodeUtf16BE,
  encodeUtf16BE,
  entryDurationSec,
  parseSeratoHistoryDatabase,
  parseSeratoSessionBuffer,
  seratoEntryDedupeKey,
  tlvAscii,
  tlvField,
  SERATO_FIELD,
} from "../shared/seratoSession.ts";

function u32be(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0, 0);
  return b;
}

describe("serato UTF-16BE", () => {
  it("round-trips strings with and without NUL terminator", () => {
    const raw = encodeUtf16BE("Café Track", true);
    assert.equal(decodeUtf16BE(raw), "Café Track");
    const noNul = encodeUtf16BE("Artist", false);
    assert.equal(decodeUtf16BE(noNul), "Artist");
  });
});

describe("parseSeratoSessionBuffer", () => {
  it("parses normal played entries with path, times, and playtime", () => {
    const start = 1_700_000_000;
    const buf = buildSeratoSessionFile([
      {
        filePath: "/Users/drew/Music/DJ/Song A.mp3",
        title: "Song A",
        artist: "Artist A",
        startSec: start,
        playtimeSec: 180,
        deck: 1,
        played: true,
      },
      {
        filePath: "/Users/drew/Music/DJ/Song B.flac",
        title: "Song B",
        artist: "Artist B",
        startSec: start + 200,
        endSec: start + 320,
        deck: 2,
        played: true,
      },
    ]);
    const parsed = parseSeratoSessionBuffer(buf);
    assert.equal(parsed.entries.length, 2);
    assert.equal(parsed.entries[0]!.filePath, "/Users/drew/Music/DJ/Song A.mp3");
    assert.equal(parsed.entries[0]!.title, "Song A");
    assert.equal(parsed.entries[0]!.artist, "Artist A");
    assert.equal(parsed.entries[0]!.playtimeSec, 180);
    assert.equal(parsed.entries[0]!.played, true);
    assert.equal(parsed.entries[0]!.entryIndex, 0);
    assert.equal(entryDurationSec(parsed.entries[0]!), 180);
    assert.equal(entryDurationSec(parsed.entries[1]!), 120);
  });

  it("keeps unplayed / skipped entries but marks played=false", () => {
    const buf = buildSeratoSessionFile([
      {
        filePath: "/Users/drew/Music/DJ/Skipped.mp3",
        startSec: 1_700_000_100,
        playtimeSec: 5,
        played: false,
      },
      {
        filePath: "/Users/drew/Music/DJ/Played.mp3",
        startSec: 1_700_000_200,
        playtimeSec: 90,
        played: true,
      },
    ]);
    const parsed = parseSeratoSessionBuffer(buf);
    assert.equal(parsed.entries.length, 2);
    assert.equal(parsed.entries[0]!.played, false);
    assert.equal(entryDurationSec(parsed.entries[0]!), null);
    assert.equal(parsed.entries[1]!.played, true);
  });

  it("handles UTF-16BE paths and titles with non-ASCII", () => {
    const buf = buildSeratoSessionFile([
      {
        filePath: "/Users/drew/Music/DJ/Niño — Rumba.mp3",
        title: "Rumba Española",
        artist: "José",
        startSec: 1_700_000_300,
        playtimeSec: 200,
        played: true,
      },
    ]);
    const entry = parseSeratoSessionBuffer(buf).entries[0]!;
    assert.equal(entry.filePath, "/Users/drew/Music/DJ/Niño — Rumba.mp3");
    assert.equal(entry.title, "Rumba Española");
    assert.equal(entry.artist, "José");
  });

  it("returns partial results for truncated / corrupt files without throwing", () => {
    const good = buildSeratoSessionFile([
      {
        filePath: "/Users/drew/Music/DJ/Ok.mp3",
        startSec: 1_700_000_400,
        playtimeSec: 100,
        played: true,
      },
    ]);
    // Append a broken chunk header claiming a huge length
    const corrupt = Buffer.concat([good, Buffer.from("oent"), u32be(999_999), Buffer.from([1, 2, 3])]);
    const parsed = parseSeratoSessionBuffer(corrupt);
    assert.equal(parsed.entries.length, 1);
    assert.ok(parsed.warnings.length >= 1);

    const truncated = good.subarray(0, 20);
    const t = parseSeratoSessionBuffer(truncated);
    assert.equal(t.entries.length, 0);
    assert.ok(t.warnings.length >= 1);

    assert.doesNotThrow(() => parseSeratoSessionBuffer(Buffer.alloc(0)));
    assert.doesNotThrow(() => parseSeratoSessionBuffer(Buffer.from([0, 1, 2])));
  });

  it("skips unknown top-level chunks and unknown adat fields", () => {
    const adat = Buffer.concat([
      tlvField(SERATO_FIELD.FILE_PATH, encodeUtf16BE("/Users/drew/Music/x.mp3")),
      tlvField(9999, Buffer.from([0, 1, 2, 3])), // unknown field
      tlvField(SERATO_FIELD.START_TIME, u32be(1_700_000_500)),
      tlvField(SERATO_FIELD.PLAY_TIME, u32be(60)),
      tlvField(SERATO_FIELD.PLAYED, Buffer.from([1])),
    ]);
    const buf = Buffer.concat([
      tlvAscii("vrsn", encodeUtf16BE("1.0")),
      tlvAscii("zzzz", Buffer.from([0])), // unknown top-level
      tlvAscii("oent", tlvAscii("adat", adat)),
    ]);
    const parsed = parseSeratoSessionBuffer(buf);
    assert.equal(parsed.entries.length, 1);
    assert.equal(parsed.entries[0]!.filePath, "/Users/drew/Music/x.mp3");
  });
});

describe("external volume paths + event mapping", () => {
  it("maps /Volumes/<Label>/… paths to drive-relative paths", () => {
    const start = 1_700_000_600;
    const buf = buildSeratoSessionFile([
      {
        filePath: "/Volumes/DJSSD/Music/House/Track.mp3",
        startSec: start,
        playtimeSec: 240,
        played: true,
      },
    ]);
    const { rows } = parseSeratoSessionBinary(buf, "3.session");
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.sessionFile, "3.session");
    assert.equal(rows[0]!.entryIndex, 0);

    const events = seratoRowsToEvents(rows, (abs) => {
      const prefix = "/Volumes/DJSSD/";
      if (!abs.startsWith(prefix)) return null;
      return abs.slice(prefix.length);
    });
    assert.equal(events.length, 1);
    assert.equal(events[0]!.relativePath, "Music/House/Track.mp3");
    assert.equal(events[0]!.durationSec, 240);
    assert.equal(events[0]!.dedupeKey, "serato:3.session:0");
    assert.ok(!events[0]!.relativePath.startsWith("/"));
  });

  it("drops plays ≤ 30s and unplayed rows when converting to events", () => {
    const rows: SeratoSessionRow[] = [
      {
        filePath: "/Users/drew/Music/short.mp3",
        startMs: 1_000,
        endMs: 20_000,
        played: true,
        sessionFile: "1.session",
        entryIndex: 0,
      },
      {
        filePath: "/Users/drew/Music/skip.mp3",
        startMs: 1_000,
        endMs: 120_000,
        played: false,
        sessionFile: "1.session",
        entryIndex: 1,
      },
      {
        filePath: "/Users/drew/Music/long.mp3",
        startMs: 1_000,
        endMs: 90_000,
        played: true,
        sessionFile: "1.session",
        entryIndex: 2,
      },
    ];
    const events = seratoRowsToEvents(rows, (p) => p.replace(/^\/Users\/drew\//, ""));
    assert.equal(events.length, 1);
    assert.equal(events[0]!.relativePath, "Music/long.mp3");
    assert.equal(events[0]!.dedupeKey, seratoEntryDedupeKey("1.session", 2));
  });
});

describe("history.database", () => {
  it("reads session index + date entries", () => {
    const adat = Buffer.concat([
      tlvField(SERATO_FIELD.INDEX, u32be(7)),
      tlvField(SERATO_FIELD.SESSION_DATE, encodeUtf16BE("2024-06-01")),
    ]);
    const buf = Buffer.concat([
      tlvAscii("vrsn", encodeUtf16BE("1.0")),
      tlvAscii("oses", tlvAscii("adat", adat)),
    ]);
    const { sessions, warnings } = parseSeratoHistoryDatabase(buf);
    assert.equal(warnings.length, 0);
    assert.deepEqual(sessions, [{ sessionIndex: 7, date: "2024-06-01" }]);
  });
});

describe("dedupe across rescans", () => {
  it("filterNewPlays drops keys already in the snapshot cursor", () => {
    const events: PlayHistoryEvent[] = [
      {
        relativePath: "Music/a.mp3",
        playedAt: "2024-01-01T00:00:00.000Z",
        durationSec: 100,
        sourceApp: "serato",
        dedupeKey: "serato:1.session:0",
      },
      {
        relativePath: "Music/b.mp3",
        playedAt: "2024-01-02T00:00:00.000Z",
        durationSec: 120,
        sourceApp: "serato",
        dedupeKey: "serato:1.session:1",
      },
    ];
    const first = filterNewPlays(events, []);
    assert.equal(first.length, 2);
    const keys = mergeSyncedPlayKeys([], first);
    assert.deepEqual(keys, ["serato:1.session:0", "serato:1.session:1"]);

    const second = filterNewPlays(events, keys);
    assert.equal(second.length, 0);

    const withExtra: PlayHistoryEvent[] = [
      ...events,
      {
        relativePath: "Music/c.mp3",
        playedAt: "2024-01-03T00:00:00.000Z",
        durationSec: 150,
        sourceApp: "serato",
        dedupeKey: "serato:2.session:0",
      },
    ];
    const third = filterNewPlays(withExtra, keys);
    assert.equal(third.length, 1);
    assert.equal(third[0]!.dedupeKey, "serato:2.session:0");
  });
});
