/** Play-history adapters. Serato is first-class; others plug in cleanly. */

import {
  entryDurationSec,
  parseSeratoSessionBuffer,
  seratoEntryDedupeKey,
  type SeratoSessionEntry,
} from "./seratoSession";

export type PlayHistoryEvent = {
  /** Drive-relative path when known. */
  relativePath: string;
  playedAt: string; // ISO
  durationSec: number;
  sourceApp: "serato" | "rekordbox" | "engine" | "traktor" | "other";
  /** Stable client-side key so rescans do not re-upload the same play. */
  dedupeKey: string;
  /** Optional tag fields when the event came from Serato history (for backfill). */
  title?: string | null;
  artist?: string | null;
  /** From Serato asset.dj_play_count when available. */
  assetPlayCount?: number | null;
};

export type SeratoHistoryReadResult = {
  events: PlayHistoryEvent[];
  /** True when Serato 5+ master.sqlite was used (session/CSV skipped). */
  usedSqlite: boolean;
  /** Per-location max history_entry.id observed this read (advance after ingest). */
  seratoDbHwmByLocation: Record<string, number>;
  /** Official Serato play counts from asset.dj_play_count. */
  playCountsByPath: Map<string, number>;
};

export type HistoryAdapter = {
  id: "serato" | "rekordbox" | "engine" | "traktor" | "other";
  label: string;
  /** Return sessions longer than 30 seconds. */
  readPlays(opts: {
    driveRoot: string;
    isInternal: boolean;
    homeDir?: string;
    seratoDbHwmByLocation?: Record<string, number>;
    knownRelativePaths?: ReadonlySet<string>;
  }): Promise<PlayHistoryEvent[]>;
};

export const MIN_PLAY_DURATION_SEC = 30;

export function filterLongPlays(events: PlayHistoryEvent[]): PlayHistoryEvent[] {
  return events.filter((e) => e.durationSec > MIN_PLAY_DURATION_SEC);
}

/** Aggregate play counts by relative path. */
export function countPlaysByPath(events: PlayHistoryEvent[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const e of filterLongPlays(events)) {
    map.set(e.relativePath, (map.get(e.relativePath) ?? 0) + 1);
  }
  return map;
}

/** Latest playedAt ISO per relative path. */
export function lastPlayedByPath(events: PlayHistoryEvent[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const e of filterLongPlays(events)) {
    const prev = map.get(e.relativePath);
    if (!prev || e.playedAt > prev) map.set(e.relativePath, e.playedAt);
  }
  return map;
}

/**
 * Stable play key used in the per-drive snapshot cursor.
 * Prefer the session-file key when present; otherwise path + start time.
 */
export function playDedupeKey(event: PlayHistoryEvent): string {
  return event.dedupeKey;
}

/** Drop events whose dedupe keys were already uploaded. */
export function filterNewPlays(
  events: PlayHistoryEvent[],
  syncedKeys: Iterable<string> | ReadonlySet<string>,
): PlayHistoryEvent[] {
  const seen = syncedKeys instanceof Set ? syncedKeys : new Set(syncedKeys);
  return filterLongPlays(events).filter((e) => !seen.has(e.dedupeKey));
}

/** Merge previously synced keys with keys from newly uploaded plays. */
export function mergeSyncedPlayKeys(
  previous: Iterable<string> | undefined,
  uploaded: PlayHistoryEvent[],
): string[] {
  const set = new Set(previous ?? []);
  for (const e of uploaded) set.add(e.dedupeKey);
  return [...set].sort();
}

/**
 * Raw Serato session row (CSV or binary) before drive-relative mapping.
 */
export type SeratoSessionRow = {
  filePath: string;
  startMs: number;
  endMs: number;
  played?: boolean;
  title?: string | null;
  artist?: string | null;
  deck?: number | null;
  entryIndex?: number;
  sessionFile?: string;
};

export function seratoRowsToEvents(
  rows: SeratoSessionRow[],
  toRelativePath: (absoluteOrDrivePath: string) => string | null,
): PlayHistoryEvent[] {
  const events: PlayHistoryEvent[] = [];
  for (const row of rows) {
    if (row.played === false) continue;
    const durationSec = Math.max(0, Math.round((row.endMs - row.startMs) / 1000));
    if (durationSec <= MIN_PLAY_DURATION_SEC) continue;
    const relativePath = toRelativePath(row.filePath);
    if (!relativePath) continue;
    const dedupeKey =
      row.sessionFile != null && row.entryIndex != null
        ? seratoEntryDedupeKey(row.sessionFile, row.entryIndex)
        : `serato:${relativePath}:${new Date(row.startMs).toISOString()}`;
    events.push({
      relativePath,
      playedAt: new Date(row.startMs).toISOString(),
      durationSec,
      sourceApp: "serato",
      dedupeKey,
    });
  }
  return events;
}

/** Convert a parsed binary entry into a SeratoSessionRow (or null if unusable). */
export function seratoEntryToRow(
  entry: SeratoSessionEntry,
  sessionFile: string,
): SeratoSessionRow | null {
  if (!entry.filePath) return null;
  if (entry.played === false) {
    return {
      filePath: entry.filePath,
      startMs: entry.startMs ?? 0,
      endMs: entry.endMs ?? 0,
      played: false,
      title: entry.title,
      artist: entry.artist,
      deck: entry.deck,
      entryIndex: entry.entryIndex,
      sessionFile,
    };
  }
  const durationSec = entryDurationSec(entry);
  let startMs = entry.startMs;
  let endMs = entry.endMs;
  if (startMs == null && durationSec != null && endMs != null) {
    startMs = endMs - durationSec * 1000;
  }
  if (endMs == null && startMs != null && durationSec != null) {
    endMs = startMs + durationSec * 1000;
  }
  if (startMs == null || endMs == null || endMs <= startMs) return null;
  return {
    filePath: entry.filePath,
    startMs,
    endMs,
    played: true,
    title: entry.title,
    artist: entry.artist,
    deck: entry.deck,
    entryIndex: entry.entryIndex,
    sessionFile,
  };
}

/** Parse binary .session bytes into rows (shared, Electron-free). Never throws. */
export function parseSeratoSessionBinary(
  buf: Buffer,
  sessionFile = "session.session",
): { rows: SeratoSessionRow[]; warnings: string[] } {
  const parsed = parseSeratoSessionBuffer(buf);
  const rows: SeratoSessionRow[] = [];
  for (const entry of parsed.entries) {
    const row = seratoEntryToRow(entry, sessionFile);
    if (row) rows.push(row);
  }
  return { rows, warnings: parsed.warnings.map((w) => `${sessionFile}: ${w}`) };
}

/** Placeholder adapters for other DJ apps — wired later without changing call sites. */
export function createStubAdapter(
  id: HistoryAdapter["id"],
  label: string,
): HistoryAdapter {
  return {
    id,
    label,
    async readPlays() {
      return [];
    },
  };
}

export const REKORDBOX_ADAPTER = createStubAdapter("rekordbox", "Rekordbox");
export const ENGINE_ADAPTER = createStubAdapter("engine", "Engine DJ");
export const TRAKTOR_ADAPTER = createStubAdapter("traktor", "Traktor");

export {
  parseSeratoSessionBuffer,
  parseSeratoHistoryDatabase,
  buildSeratoSessionFile,
  encodeUtf16BE,
  seratoEntryDedupeKey,
  entryDurationSec,
} from "./seratoSession";

export {
  portableIdToDriveRelative,
  seratoDbDedupeKey,
  seratoDbLegacyDedupeKey,
  seratoDbLegacyHwmKey,
  seratoDbLegacyRemapHwmKey,
  historyEntryDurationSec,
  seratoDbRowToPlayEvent,
  mergeSeratoDbHwm,
  chunkPlays,
  locationUuidToHex,
  stripAbsoluteDriveRootPrefix,
  stripForeignVolumesPrefix,
  keepCrossVolumeLegacyRemap,
} from "./seratoSqliteMap";
