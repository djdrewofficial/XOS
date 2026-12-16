/**
 * Serato DJ Pro 5+ library history via master.sqlite.
 *
 * Never opens the live DB for writing: copy master.sqlite (+ WAL/SHM) to a
 * temp dir, open the copy read-only, then delete. If Serato is mid-write,
 * retry once; on failure log and return empty (never crash a scan).
 */

import Database from "better-sqlite3";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  locationUuidToHex,
  parseLocationUuidHex,
  portableIdToDriveRelative,
  seratoDbRowToPlayEvent,
  type SeratoDbHistoryRow,
  type SeratoDbPlayEvent,
} from "../../shared/seratoSqliteMap";

export type SeratoSqliteReadResult = {
  /** True when master.sqlite existed and was opened (even if zero rows). */
  available: boolean;
  events: SeratoDbPlayEvent[];
  /** Max history_entry.id seen per location uuid (for HWM advance). */
  maxEntryIdByLocation: Record<string, number>;
  /** asset.dj_play_count keyed by drive-relative path. */
  playCountsByPath: Map<string, number>;
  warnings: string[];
};

function seratoLibraryDir(homeDir: string): string {
  return join(homeDir, "Library", "Application Support", "Serato", "Library");
}

export function masterSqlitePath(homeDir: string): string {
  return join(seratoLibraryDir(homeDir), "master.sqlite");
}

export function rootSqlitePath(homeDir: string): string {
  return join(seratoLibraryDir(homeDir), "root.sqlite");
}

export function volumeLocationSqlitePath(driveRoot: string): string {
  return join(driveRoot, "_Serato_", "Library", "location.sqlite");
}

/** Read `SELECT uuid FROM serato_db` (Serato location identity view). */
export function readSeratoDbUuidFromFile(sqlitePath: string): string | null {
  if (!existsSync(sqlitePath)) return null;
  let db: Database.Database | null = null;
  try {
    db = new Database(sqlitePath, { readonly: true, fileMustExist: true });
    const row = db.prepare("SELECT uuid FROM serato_db LIMIT 1").get() as
      | { uuid: Buffer | Uint8Array | string }
      | undefined;
    if (!row?.uuid) return null;
    if (typeof row.uuid === "string") return parseLocationUuidHex(row.uuid);
    return locationUuidToHex(row.uuid);
  } catch (err) {
    console.warn(
      `[serato-sqlite] serato_db uuid unreadable in ${sqlitePath}`,
      err instanceof Error ? err.message : err,
    );
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
  }
}

/**
 * Resolve which master.location.uuid hex belongs to this scan's drive.
 * External: `<volume>/_Serato_/Library/location.sqlite`.
 * Internal: `~/Library/Application Support/Serato/Library/root.sqlite`.
 */
export function resolveDriveLocationUuid(opts: {
  driveRoot: string;
  isInternal: boolean;
  homeDir: string;
}): string | null {
  if (opts.isInternal) {
    return readSeratoDbUuidFromFile(rootSqlitePath(opts.homeDir));
  }
  return readSeratoDbUuidFromFile(volumeLocationSqlitePath(opts.driveRoot));
}

function sleepSync(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    /* brief spin — copy retry only */
  }
}

/** Copy master.sqlite and sidecars into a fresh temp directory; returns copied master path. */
export function copyMasterDbToTemp(masterPath: string): string {
  const dir = mkdtempSync(join(tmpdir(), "xos-serato-"));
  const destMaster = join(dir, "master.sqlite");
  copyFileSync(masterPath, destMaster);
  const parent = join(masterPath, "..");
  for (const name of readdirSync(parent)) {
    if (name === "master.sqlite-wal" || name === "master.sqlite-shm") {
      copyFileSync(join(parent, name), join(dir, name));
    }
  }
  return destMaster;
}

function cleanupTempDb(copiedMasterPath: string): void {
  const dir = join(copiedMasterPath, "..");
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

function openReadonlyCopy(masterPath: string): { db: Database.Database; copiedPath: string } {
  const copiedPath = copyMasterDbToTemp(masterPath);
  const db = new Database(copiedPath, { readonly: true, fileMustExist: true });
  db.pragma("query_only = ON");
  return { db, copiedPath };
}

function openWithRetry(masterPath: string): { db: Database.Database; copiedPath: string } {
  try {
    return openReadonlyCopy(masterPath);
  } catch (err) {
    console.warn(
      "[serato-sqlite] first open failed; retrying once",
      err instanceof Error ? err.message : err,
    );
    sleepSync(250);
    return openReadonlyCopy(masterPath);
  }
}

type LocRow = { id: number; uuid: Buffer | Uint8Array | null; path: string | null };

type EntryRow = {
  id: number;
  location_id: number;
  portable_id: string | null;
  name: string | null;
  artist: string | null;
  start_time: number | null;
  end_time: number | null;
  length_sec: number | null;
  played: number | null;
  deck: string | null;
  asset_play_count: number | null;
};

type AssetRow = {
  location_id: number;
  portable_id: string | null;
  dj_play_count: number | null;
};

function locationsByUuid(db: Database.Database): Map<string, number> {
  const map = new Map<string, number>();
  const rows = db.prepare("SELECT id, uuid, path FROM location").all() as LocRow[];
  for (const row of rows) {
    if (!row.uuid) continue;
    map.set(locationUuidToHex(row.uuid), row.id);
  }
  return map;
}

export function queryHistoryForLocation(
  db: Database.Database,
  locationId: number,
  locationUuidHex: string,
  afterEntryId: number,
): { rows: SeratoDbHistoryRow[]; maxEntryId: number } {
  const sql = `
    SELECT
      e.id AS id,
      e.location_id AS location_id,
      e.portable_id AS portable_id,
      e.name AS name,
      e.artist AS artist,
      e.start_time AS start_time,
      e.end_time AS end_time,
      e.length_sec AS length_sec,
      e.played AS played,
      e.deck AS deck,
      a.dj_play_count AS asset_play_count
    FROM history_entry e
    LEFT JOIN asset a ON a.id = e.asset_id
    WHERE e.location_id = ?
      AND e.id > ?
      AND e.played = 1
    ORDER BY e.id ASC
  `;
  const raw = db.prepare(sql).all(locationId, afterEntryId) as EntryRow[];
  let maxEntryId = afterEntryId;
  const rows: SeratoDbHistoryRow[] = [];
  for (const r of raw) {
    if (r.id > maxEntryId) maxEntryId = r.id;
    if (!r.portable_id || r.start_time == null || r.start_time <= 0) continue;
    rows.push({
      entryId: r.id,
      locationId: r.location_id,
      locationUuidHex,
      portableId: r.portable_id,
      title: r.name ?? null,
      artist: r.artist ?? null,
      startTime: r.start_time,
      endTime: r.end_time ?? -1,
      lengthSec: r.length_sec ?? null,
      played: (r.played ?? 0) !== 0,
      deck: r.deck ?? null,
      assetPlayCount: r.asset_play_count ?? null,
    });
  }
  return { rows, maxEntryId };
}

export function queryAssetPlayCounts(db: Database.Database, locationId: number): AssetRow[] {
  return db
    .prepare(
      `
      SELECT location_id, portable_id, dj_play_count
      FROM asset
      WHERE location_id = ?
        AND dj_play_count IS NOT NULL
        AND dj_play_count > 0
        AND portable_id IS NOT NULL
        AND portable_id != ''
    `,
    )
    .all(locationId) as AssetRow[];
}

/**
 * Primary Serato 5+ history reader for one scanned drive.
 * Returns available:false when master.sqlite is missing (caller should fall back).
 */
export function readSeratoSqliteForDrive(opts: {
  driveRoot: string;
  isInternal: boolean;
  homeDir: string;
  hwmByLocation?: Record<string, number>;
}): SeratoSqliteReadResult {
  const warnings: string[] = [];
  const empty: SeratoSqliteReadResult = {
    available: false,
    events: [],
    maxEntryIdByLocation: {},
    playCountsByPath: new Map(),
    warnings,
  };

  const masterPath = masterSqlitePath(opts.homeDir);
  if (!existsSync(masterPath)) return empty;

  try {
    const st = statSync(masterPath);
    if (!st.isFile() || st.size <= 0) {
      warnings.push("master.sqlite empty or not a file");
      return { ...empty, warnings };
    }
  } catch (err) {
    warnings.push(`master.sqlite stat failed: ${err instanceof Error ? err.message : String(err)}`);
    return { ...empty, warnings };
  }

  const driveUuid = resolveDriveLocationUuid(opts);

  let db: Database.Database | null = null;
  let copiedPath: string | null = null;
  try {
    const opened = openWithRetry(masterPath);
    db = opened.db;
    copiedPath = opened.copiedPath;

    const locMap = locationsByUuid(db);
    let locationId: number | null = null;
    let locationUuidHex: string | null = driveUuid;

    if (driveUuid && locMap.has(driveUuid)) {
      locationId = locMap.get(driveUuid)!;
    } else if (opts.isInternal) {
      // Fallback when root.sqlite is missing: location with the most Users/ assets.
      const guess = db
        .prepare(
          `
          SELECT location_id AS id, COUNT(*) AS n
          FROM asset
          WHERE portable_id LIKE 'Users/%'
          GROUP BY location_id
          ORDER BY n DESC
          LIMIT 1
        `,
        )
        .get() as { id: number; n: number } | undefined;
      if (guess?.id != null) {
        locationId = guess.id;
        for (const [hex, id] of locMap) {
          if (id === guess.id) {
            locationUuidHex = hex;
            break;
          }
        }
        if (!locationUuidHex) {
          warnings.push("internal location uuid missing; using synthetic key");
          locationUuidHex = `internal-loc-${guess.id}`;
        }
      }
    }

    if (locationId == null || !locationUuidHex) {
      warnings.push(
        opts.isInternal
          ? "could not resolve internal Serato location"
          : `no master.location match for volume serato uuid ${driveUuid ?? "(missing location.sqlite)"}`,
      );
      return {
        available: true,
        events: [],
        maxEntryIdByLocation: {},
        playCountsByPath: new Map(),
        warnings,
      };
    }

    const afterId = opts.hwmByLocation?.[locationUuidHex] ?? 0;
    const { rows, maxEntryId } = queryHistoryForLocation(db, locationId, locationUuidHex, afterId);
    const events: SeratoDbPlayEvent[] = [];
    for (const row of rows) {
      const ev = seratoDbRowToPlayEvent(row, { isInternal: opts.isInternal });
      if (ev) events.push(ev);
    }

    const playCountsByPath = new Map<string, number>();
    for (const asset of queryAssetPlayCounts(db, locationId)) {
      if (!asset.portable_id) continue;
      const rel = portableIdToDriveRelative(asset.portable_id, { isInternal: opts.isInternal });
      if (!rel) continue;
      const n = asset.dj_play_count ?? 0;
      if (n > (playCountsByPath.get(rel) ?? 0)) playCountsByPath.set(rel, n);
    }

    return {
      available: true,
      events,
      maxEntryIdByLocation: { [locationUuidHex]: maxEntryId },
      playCountsByPath,
      warnings,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn("[serato-sqlite] read failed; skipping", msg);
    warnings.push(msg);
    return { ...empty, available: false, warnings };
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
    if (copiedPath) cleanupTempDb(copiedPath);
  }
}

/** Test helper: open an already-copied (or fixture) sqlite file read-only. */
export function openFixtureDb(path: string): Database.Database {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  db.pragma("query_only = ON");
  return db;
}

export function fixtureBasename(path: string): string {
  return basename(path);
}
