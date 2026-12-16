import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, after } from "node:test";
import {
  chunkPlays,
  historyEntryDurationSec,
  keepCrossVolumeLegacyRemap,
  locationUuidToHex,
  mergeSeratoDbHwm,
  portableIdToDriveRelative,
  seratoDbDedupeKey,
  seratoDbLegacyDedupeKey,
  seratoDbLegacyHwmKey,
  seratoDbLegacyRemapHwmKey,
  seratoDbRowToPlayEvent,
  stripAbsoluteDriveRootPrefix,
  stripForeignVolumesPrefix,
} from "../shared/seratoSqliteMap.ts";
import { splitIngestBatches } from "../shared/syncClient.ts";
import type { IngestAction } from "../shared/ingest.ts";
import {
  queryAssetPlayCounts,
  queryHistoryForLocation,
  queryLegacyNullLocationForDriveRoot,
  queryLegacyNullLocationOtherVolumes,
} from "../src/main/seratoSqlite.ts";

const LOC_INTERNAL = Buffer.from("00112233445566778899aabbccddeeff", "hex");
const LOC_EXTERNAL = Buffer.from("7b705a46bff344298261e70f34eca55d", "hex");

function createSyntheticMaster(): string {
  const dir = mkdtempSync(join(tmpdir(), "xos-serato-fix-"));
  const path = join(dir, "master.sqlite");
  const db = new Database(path);
  db.exec(`
    CREATE TABLE location (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      path TEXT,
      uuid BLOB,
      revision INTEGER,
      show_when_disconnected INTEGER,
      last_sync_time INTEGER,
      last_sync_secret INTEGER
    );
    CREATE TABLE asset (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER,
      portable_id TEXT,
      file_name TEXT,
      dj_play_count INTEGER,
      dj_recently_played INTEGER
    );
    CREATE TABLE history_session (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      start_time INTEGER,
      end_time INTEGER,
      name TEXT
    );
    CREATE TABLE history_entry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER,
      portable_id TEXT,
      file_name TEXT,
      type TEXT,
      artist TEXT,
      name TEXT,
      length_sec REAL,
      length_ms INTEGER,
      dj_play_count INTEGER,
      session_id INTEGER,
      asset_id INTEGER,
      start_time INTEGER,
      end_time INTEGER,
      played INTEGER,
      deck TEXT,
      device TEXT,
      app_name TEXT,
      app_version TEXT
    );
  `);

  db.prepare("INSERT INTO location (id, path, uuid) VALUES (1, '', ?)").run(LOC_INTERNAL);
  db.prepare("INSERT INTO location (id, path, uuid) VALUES (2, '', ?)").run(LOC_EXTERNAL);

  db.prepare(
    `INSERT INTO asset (id, location_id, portable_id, file_name, dj_play_count)
     VALUES (1, 1, 'Users/demo/Music/DJ/Alpha.m4a', 'Alpha.m4a', 12)`,
  ).run();
  db.prepare(
    `INSERT INTO asset (id, location_id, portable_id, file_name, dj_play_count)
     VALUES (2, 2, '_Mac Library/Beta.wav', 'Beta.wav', 3)`,
  ).run();
  // Streaming-ish / unmapped location left empty on purpose

  db.prepare(
    `INSERT INTO history_session (id, start_time, end_time, name) VALUES (1, 1700000000, 1700003600, 'Set')`,
  ).run();

  // Played long internal
  db.prepare(
    `INSERT INTO history_entry
      (id, location_id, portable_id, artist, name, length_sec, session_id, asset_id,
       start_time, end_time, played, deck, app_name, app_version)
     VALUES (10, 1, 'Users/demo/Music/DJ/Alpha.m4a', 'Artist A', 'Alpha', 240, 1, 1,
       1700000100, 1700000340, 1, '1', 'Serato DJ', '5.1.0.25')`,
  ).run();
  // Unplayed (loaded only)
  db.prepare(
    `INSERT INTO history_entry
      (id, location_id, portable_id, artist, name, length_sec, session_id, asset_id,
       start_time, end_time, played, deck)
     VALUES (11, 1, 'Users/demo/Music/DJ/Skip.m4a', 'X', 'Skip', 200, 1, NULL,
       1700000400, 1700000500, 0, '2')`,
  ).run();
  // Short play (<30s) — should drop
  db.prepare(
    `INSERT INTO history_entry
      (id, location_id, portable_id, artist, name, length_sec, session_id, asset_id,
       start_time, end_time, played, deck)
     VALUES (12, 1, 'Users/demo/Music/DJ/Short.m4a', 'Y', 'Short', 10, 1, NULL,
       1700000600, 1700000610, 1, '1')`,
  ).run();
  // External long play, end_time = -1 → use length_sec
  db.prepare(
    `INSERT INTO history_entry
      (id, location_id, portable_id, artist, name, length_sec, session_id, asset_id,
       start_time, end_time, played, deck)
     VALUES (20, 2, '_Mac Library/Beta.wav', 'Artist B', 'Beta', 180, 1, 2,
       1700001000, -1, 1, '1')`,
  ).run();
  // Above HWM boundary helper (id 30)
  db.prepare(
    `INSERT INTO history_entry
      (id, location_id, portable_id, artist, name, length_sec, session_id, asset_id,
       start_time, end_time, played, deck)
     VALUES (30, 1, 'Users/demo/Music/DJ/Later.m4a', 'Z', 'Later', 90, 1, NULL,
       1700002000, 1700002090, 1, '2')`,
  ).run();

  // Serato 5.1 NULL-location absolute paths (pre-location-row history).
  db.prepare(
    `INSERT INTO history_entry
      (id, location_id, portable_id, artist, name, length_sec, session_id, asset_id,
       start_time, end_time, played, deck)
     VALUES (40, NULL, '/Users/demo/Music/DJ/LegacyInternal.m4a', 'LI', 'LegacyInternal', 120, 1, NULL,
       1690000100, 1690000220, 1, '1')`,
  ).run();
  db.prepare(
    `INSERT INTO history_entry
      (id, location_id, portable_id, artist, name, length_sec, session_id, asset_id,
       start_time, end_time, played, deck)
     VALUES (41, NULL, '/Volumes/T7 Shield/_Mac Library/LegacyT7.wav', 'LT', 'LegacyT7', 200, 1, NULL,
       1690000300, 1690000500, 1, '1')`,
  ).run();
  // Underscore in label must be escaped for LIKE
  db.prepare(
    `INSERT INTO history_entry
      (id, location_id, portable_id, artist, name, length_sec, session_id, asset_id,
       start_time, end_time, played, deck)
     VALUES (42, NULL, '/Volumes/Samsung_T5/_Mac Library/RemapHit.wav', 'RH', 'RemapHit', 180, 1, NULL,
       1690000600, 1690000780, 1, '2')`,
  ).run();
  db.prepare(
    `INSERT INTO history_entry
      (id, location_id, portable_id, artist, name, length_sec, session_id, asset_id,
       start_time, end_time, played, deck)
     VALUES (43, NULL, '/Volumes/Samsung_T5/_Mac Library/RemapMiss.wav', 'RM', 'RemapMiss', 180, 1, NULL,
       1690000800, 1690000980, 1, '2')`,
  ).run();
  // NFD accent in absolute path — should NFC-match drive-relative Café file
  db.prepare(
    `INSERT INTO history_entry
      (id, location_id, portable_id, artist, name, length_sec, session_id, asset_id,
       start_time, end_time, played, deck)
     VALUES (44, NULL, '/Volumes/T7 Shield/_Mac Library/Cafe\u0301/Accent.mp3', 'AC', 'Accent', 100, 1, NULL,
       1690001000, 1690001100, 1, '1')`,
  ).run();

  db.close();
  return path;
}

describe("serato sqlite mapping", () => {
  it("strips Users/<name>/ for internal portable_ids", () => {
    assert.equal(
      portableIdToDriveRelative("Users/djdrewofficial/Music/DJ/Track.m4a", { isInternal: true }),
      "Music/DJ/Track.m4a",
    );
    assert.equal(
      portableIdToDriveRelative("_Mac Library/House/Track.wav", { isInternal: false }),
      "_Mac Library/House/Track.wav",
    );
    assert.equal(
      portableIdToDriveRelative("Users/x/Music/a.mp3", { isInternal: false }),
      null, // external must not keep a Users/ first segment
    );
  });

  it("NFC-normalizes portable_id paths so NFD and NFC match", () => {
    const nfd = "_Mac Library/Cafe\u0301/Track.mp3";
    const nfc = "_Mac Library/Caf\u00e9/Track.mp3";
    assert.equal(portableIdToDriveRelative(nfd, { isInternal: false }), nfc);
    assert.equal(portableIdToDriveRelative(nfc, { isInternal: false }), nfc);
  });

  it("strips absolute drive roots and builds legacy dedupe / HWM keys", () => {
    const hex = locationUuidToHex(LOC_EXTERNAL);
    assert.equal(
      stripAbsoluteDriveRootPrefix("/Volumes/T7 Shield/_Mac Library/a.wav", "/Volumes/T7 Shield"),
      "_Mac Library/a.wav",
    );
    assert.equal(
      stripAbsoluteDriveRootPrefix("/Users/demo/Music/DJ/a.m4a", "/Users/demo"),
      "Music/DJ/a.m4a",
    );
    assert.equal(
      stripForeignVolumesPrefix("/Volumes/Samsung_T5/_Mac Library/a.wav", "/Volumes/T7 Shield"),
      "_Mac Library/a.wav",
    );
    assert.equal(
      stripForeignVolumesPrefix("/Volumes/T7 Shield/_Mac Library/a.wav", "/Volumes/T7 Shield"),
      null,
    );
    assert.equal(
      stripForeignVolumesPrefix("/Users/demo/Music/a.m4a", "/Volumes/T7 Shield"),
      null,
    );
    assert.equal(seratoDbLegacyDedupeKey(hex, 41), `serato-db:legacy:${hex}:41`);
    assert.equal(seratoDbLegacyHwmKey(hex), `${hex}:legacy`);
    assert.equal(seratoDbLegacyRemapHwmKey(hex), `${hex}:legacy-remap`);
  });

  it("keeps cross-volume remap only when the relative path exists on this drive", () => {
    const known = new Set(["_Mac Library/RemapHit.wav"]);
    assert.equal(
      keepCrossVolumeLegacyRemap("/Volumes/Samsung_T5/_Mac Library/RemapHit.wav", {
        driveRoot: "/Volumes/T7 Shield",
        isInternal: false,
        knownRelativePaths: known,
      }),
      "_Mac Library/RemapHit.wav",
    );
    assert.equal(
      keepCrossVolumeLegacyRemap("/Volumes/Samsung_T5/_Mac Library/RemapMiss.wav", {
        driveRoot: "/Volumes/T7 Shield",
        isInternal: false,
        knownRelativePaths: known,
      }),
      null,
    );
    assert.equal(
      keepCrossVolumeLegacyRemap("/Volumes/Samsung_T5/_Mac Library/RemapHit.wav", {
        driveRoot: "/Volumes/T7 Shield",
        isInternal: true,
        knownRelativePaths: known,
      }),
      null,
    );
  });

  it("builds stable dedupe keys and durations", () => {
    const hex = locationUuidToHex(LOC_INTERNAL);
    assert.equal(seratoDbDedupeKey(hex, 10), `serato-db:${hex}:10`);
    assert.equal(historyEntryDurationSec({ startTime: 100, endTime: 250 }), 150);
    assert.equal(historyEntryDurationSec({ startTime: 100, endTime: -1, lengthSec: 90 }), 90);
    assert.equal(historyEntryDurationSec({ startTime: 100, endTime: 110 }), 10);
  });

  it("treats open-ended / absurd end_time as bad and falls back to length_sec", () => {
    // ~41 hours open after start (real Serato ghost play that broke sync).
    assert.equal(
      historyEntryDurationSec({ startTime: 1_700_000_000, endTime: 1_700_000_000 + 148_687, lengthSec: 240 }),
      240,
    );
    // >6h span with no length → drop
    assert.equal(
      historyEntryDurationSec({ startTime: 1_700_000_000, endTime: 1_700_000_000 + 22_000 }),
      null,
    );
    // >3× length_sec even under 6h
    assert.equal(
      historyEntryDurationSec({ startTime: 100, endTime: 100 + 900, lengthSec: 200 }),
      200,
    );
  });

  it("maps open-ended rows to length_sec plays (or drops when unknown)", () => {
    const good = seratoDbRowToPlayEvent(
      {
        entryId: 99,
        locationId: 1,
        locationUuidHex: locationUuidToHex(LOC_INTERNAL),
        portableId: "Users/demo/Music/DJ/Ghost.m4a",
        title: "Ghost",
        artist: "A",
        startTime: 1_700_000_000,
        endTime: 1_700_000_000 + 148_687,
        lengthSec: 210,
        played: true,
        deck: "1",
        assetPlayCount: 1,
      },
      { isInternal: true },
    );
    assert.ok(good);
    assert.equal(good!.durationSec, 210);
    assert.equal(good!.relativePath, "Music/DJ/Ghost.m4a");

    const dropped = seratoDbRowToPlayEvent(
      {
        entryId: 100,
        locationId: 1,
        locationUuidHex: locationUuidToHex(LOC_INTERNAL),
        portableId: "Users/demo/Music/DJ/NoLength.m4a",
        title: "NoLength",
        artist: "B",
        startTime: 1_700_000_000,
        endTime: 1_700_000_000 + 148_687,
        lengthSec: null,
        played: true,
        deck: "1",
        assetPlayCount: null,
      },
      { isInternal: true },
    );
    assert.equal(dropped, null);
  });

  it("merges HWM and chunks plays", () => {
    assert.deepEqual(mergeSeratoDbHwm({ a: 5 }, { a: 9, b: 1 }), { a: 9, b: 1 });
    assert.deepEqual(chunkPlays([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  });
});

describe("synthetic master.sqlite", () => {
  const dbPath = createSyntheticMaster();
  after(() => {
    try {
      rmSync(join(dbPath, ".."), { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  it("reads played long entries and respects HWM", () => {
    const db = new Database(dbPath, { readonly: true });
    const hex = locationUuidToHex(LOC_INTERNAL);
    const all = queryHistoryForLocation(db, 1, hex, 0);
    assert.ok(all.maxEntryId >= 30);
    const events = all.rows
      .map((r) => seratoDbRowToPlayEvent(r, { isInternal: true }))
      .filter(Boolean);
    // Alpha (10) + Later (30); Skip unplayed; Short too brief
    assert.equal(events.length, 2);
    assert.equal(events[0]!.relativePath, "Music/DJ/Alpha.m4a");
    assert.equal(events[0]!.dedupeKey, `serato-db:${hex}:10`);
    assert.equal(events[0]!.assetPlayCount, 12);

    const after = queryHistoryForLocation(db, 1, hex, 12);
    const afterEvents = after.rows
      .map((r) => seratoDbRowToPlayEvent(r, { isInternal: true }))
      .filter(Boolean);
    assert.equal(afterEvents.length, 1);
    assert.equal(afterEvents[0]!.relativePath, "Music/DJ/Later.m4a");

    const extHex = locationUuidToHex(LOC_EXTERNAL);
    const ext = queryHistoryForLocation(db, 2, extHex, 0);
    const extEvents = ext.rows
      .map((r) => seratoDbRowToPlayEvent(r, { isInternal: false }))
      .filter(Boolean);
    assert.equal(extEvents.length, 1);
    assert.equal(extEvents[0]!.relativePath, "_Mac Library/Beta.wav");
    assert.equal(extEvents[0]!.durationSec, 180);

    const counts = queryAssetPlayCounts(db, 1);
    assert.equal(counts.length, 1);
    assert.equal(counts[0]!.dj_play_count, 12);
    db.close();
  });

  it("does not mutate the fixture file (read-only open)", () => {
    const db = new Database(dbPath, { readonly: true });
    db.pragma("query_only = ON");
    assert.throws(() => {
      db.prepare("INSERT INTO history_entry (played) VALUES (1)").run();
    });
    db.close();
  });

  it("reads NULL-location absolute paths for external and internal drive roots", () => {
    const db = new Database(dbPath, { readonly: true });
    const intHex = locationUuidToHex(LOC_INTERNAL);
    const extHex = locationUuidToHex(LOC_EXTERNAL);

    const internal = queryLegacyNullLocationForDriveRoot(db, intHex, "/Users/demo", 0);
    assert.ok(internal.rows.some((r) => r.entryId === 40));
    const intEv = internal.rows
      .map((r) => {
        const rem = stripAbsoluteDriveRootPrefix(r.portableId, "/Users/demo");
        if (!rem) return null;
        return seratoDbRowToPlayEvent(
          { ...r, portableId: rem },
          { isInternal: true, legacy: true },
        );
      })
      .filter(Boolean);
    assert.equal(intEv.length, 1);
    assert.equal(intEv[0]!.relativePath, "Music/DJ/LegacyInternal.m4a");
    assert.equal(intEv[0]!.dedupeKey, `serato-db:legacy:${intHex}:40`);

    const external = queryLegacyNullLocationForDriveRoot(db, extHex, "/Volumes/T7 Shield", 0);
    const extIds = new Set(external.rows.map((r) => r.entryId));
    assert.ok(extIds.has(41));
    assert.ok(extIds.has(44));
    assert.ok(!extIds.has(42), "Samsung_T5 rows must not match T7 same-drive query");

    // Legacy HWM: after 41, Accent (44) still returns
    const after = queryLegacyNullLocationForDriveRoot(db, extHex, "/Volumes/T7 Shield", 41);
    assert.ok(after.rows.every((r) => r.entryId > 41));
    assert.ok(after.rows.some((r) => r.entryId === 44));
    db.close();
  });

  it("remaps other volume NULL rows when path exists; skips misses; no double count", () => {
    const db = new Database(dbPath, { readonly: true });
    const extHex = locationUuidToHex(LOC_EXTERNAL);
    const known = new Set([
      "_Mac Library/RemapHit.wav",
      "_Mac Library/Caf\u00e9/Accent.mp3",
    ]);

    const other = queryLegacyNullLocationOtherVolumes(db, extHex, "/Volumes/T7 Shield", 0);
    const otherIds = new Set(other.rows.map((r) => r.entryId));
    assert.ok(otherIds.has(42));
    assert.ok(otherIds.has(43));
    assert.ok(!otherIds.has(41), "T7 same-drive legacy must not appear in other-volumes query");

    const remapped: ReturnType<typeof seratoDbRowToPlayEvent>[] = [];
    const seen = new Set<number>();
    for (const row of other.rows) {
      const path = keepCrossVolumeLegacyRemap(row.portableId, {
        driveRoot: "/Volumes/T7 Shield",
        isInternal: false,
        knownRelativePaths: known,
      });
      if (!path) continue;
      if (seen.has(row.entryId)) continue;
      seen.add(row.entryId);
      remapped.push(
        seratoDbRowToPlayEvent(row, {
          isInternal: false,
          legacy: true,
          relativePathOverride: path,
        }),
      );
    }
    const kept = remapped.filter(Boolean);
    assert.equal(kept.length, 1);
    assert.equal(kept[0]!.relativePath, "_Mac Library/RemapHit.wav");
    assert.equal(kept[0]!.dedupeKey, `serato-db:legacy:${extHex}:42`);

    // Same-drive legacy + remap share entry-id guard: 41 stays on same-drive key space only
    const same = queryLegacyNullLocationForDriveRoot(db, extHex, "/Volumes/T7 Shield", 0);
    const sameEvents = same.rows
      .map((r) => {
        const rem = stripAbsoluteDriveRootPrefix(r.portableId, "/Volumes/T7 Shield");
        if (!rem) return null;
        return seratoDbRowToPlayEvent(
          { ...r, portableId: rem },
          { isInternal: false, legacy: true },
        );
      })
      .filter(Boolean);
    const allKeys = new Set([
      ...sameEvents.map((e) => e!.dedupeKey),
      ...kept.map((e) => e!.dedupeKey),
    ]);
    assert.equal(allKeys.size, sameEvents.length + kept.length);

    // Remap HWM: after 42, RemapMiss (43) still queried but no-match skipped
    const afterRemap = queryLegacyNullLocationOtherVolumes(db, extHex, "/Volumes/T7 Shield", 42);
    assert.ok(afterRemap.rows.every((r) => r.entryId > 42));
    assert.ok(afterRemap.maxEntryId >= 43);
    db.close();
  });
});

describe("ingest batch splitting for large play backfills", () => {
  it("splits when body would exceed the cap", () => {
    const plays = Array.from({ length: 50 }, (_, i) => ({
      sourceApp: "serato" as const,
      playedAt: new Date(1_700_000_000_000 + i * 1000).toISOString(),
      durationSec: 120,
    }));
    const actions: IngestAction[] = Array.from({ length: 800 }, (_, i) => ({
      type: "songUpdate",
      driveVolumeIdentity: "a".repeat(64),
      driveLabel: "Internal",
      isInternal: true,
      relativePath: `Music/Track${i}.m4a`,
      title: `Track ${i}`,
      artist: "Artist",
      playCountSerato: 3,
      plays,
    }));
    const cap = 1 * 1024 * 1024;
    const batches = splitIngestBatches(actions, 1000, cap);
    assert.ok(batches.length >= 2, `expected multiple batches, got ${batches.length}`);
    for (const b of batches) {
      const body = JSON.stringify({ idempotencyKey: "x".repeat(40), actions: b });
      assert.ok(Buffer.byteLength(body, "utf8") <= cap);
      assert.ok(b.length <= 1000);
    }
  });
});

describe("location.sqlite / root.sqlite uuid view shape", () => {
  it("reads serato_db uuid blobs the same way as Serato volume DBs", () => {
    const dir = mkdtempSync(join(tmpdir(), "xos-loc-"));
    const path = join(dir, "location.sqlite");
    const db = new Database(path);
    db.exec(`CREATE TABLE serato_db_raw (uuid BLOB, role INTEGER);`);
    db.prepare("INSERT INTO serato_db_raw (uuid, role) VALUES (?, 1)").run(LOC_EXTERNAL);
    db.exec(`CREATE VIEW serato_db AS SELECT uuid, role FROM serato_db_raw;`);
    db.close();

    const ro = new Database(path, { readonly: true });
    const row = ro.prepare("SELECT uuid FROM serato_db LIMIT 1").get() as { uuid: Buffer };
    assert.equal(locationUuidToHex(row.uuid), locationUuidToHex(LOC_EXTERNAL));
    ro.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
