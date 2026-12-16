/** Play-history adapters. Serato is first-class; others plug in cleanly. */

export type PlayHistoryEvent = {
  /** Drive-relative path when known. */
  relativePath: string;
  playedAt: string; // ISO
  durationSec: number;
  sourceApp: "serato" | "rekordbox" | "engine" | "traktor" | "other";
  /**
   * Stable id for dedupe across rescans.
   * Prefer `sessionFile#entryIndex`; fall back to path|playedAt|source.
   */
  dedupeKey: string;
};

export type HistoryAdapter = {
  id: "serato" | "rekordbox" | "engine" | "traktor" | "other";
  label: string;
  /** Return sessions longer than 30 seconds. */
  readPlays(opts: {
    driveRoot: string;
    isInternal: boolean;
    homeDir?: string;
  }): Promise<PlayHistoryEvent[]>;
};

export const MIN_PLAY_DURATION_SEC = 30;
/** Cap how many synced play keys we keep in the per-drive snapshot. */
export const MAX_SYNCED_PLAY_KEYS = 100_000;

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

/** Latest playedAt ISO per relative path (from long plays only). */
export function lastPlayedByPath(events: PlayHistoryEvent[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const e of filterLongPlays(events)) {
    const prev = map.get(e.relativePath);
    if (!prev || e.playedAt > prev) map.set(e.relativePath, e.playedAt);
  }
  return map;
}

export function playDedupeKey(parts: {
  sessionFile?: string | null;
  entryIndex?: number | null;
  relativePath: string;
  playedAt: string;
  sourceApp: PlayHistoryEvent["sourceApp"];
}): string {
  if (parts.sessionFile != null && parts.entryIndex != null && parts.entryIndex >= 0) {
    return `${parts.sourceApp}:session:${parts.sessionFile}#${parts.entryIndex}`;
  }
  return `${parts.sourceApp}:path:${parts.relativePath}|${parts.playedAt}`;
}

/** Drop events whose dedupeKey is already in the synced set. */
export function filterUnsyncedPlays(
  events: PlayHistoryEvent[],
  syncedKeys: Iterable<string> | null | undefined,
): PlayHistoryEvent[] {
  const set = syncedKeys instanceof Set ? syncedKeys : new Set(syncedKeys ?? []);
  if (set.size === 0) return events;
  return events.filter((e) => !set.has(e.dedupeKey));
}

/** Merge newly uploaded keys into the cursor list (newest last; capped). */
export function mergeSyncedPlayKeys(
  previous: string[] | null | undefined,
  newlySynced: string[],
  maxKeys = MAX_SYNCED_PLAY_KEYS,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const k of newlySynced) {
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  for (const k of previous ?? []) {
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  if (out.length <= maxKeys) return out;
  // Keep the most recently appended keys (front of list).
  return out.slice(0, maxKeys);
}

/**
 * Serato session database reader stub interface.
 * The Electron main process supplies a concrete filesystem implementation.
 * Session rows with duration <= 30s are dropped by filterLongPlays.
 */
export type SeratoSessionRow = {
  filePath: string;
  startMs: number;
  endMs: number;
  /** Basename of the .session / .csv source file when known. */
  sessionFile?: string;
  /** 0-based entry index inside that file. */
  entryIndex?: number;
  /** When false, the row was loaded but not played — skip. */
  played?: boolean | null;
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
    const playedAt = new Date(row.startMs).toISOString();
    const sourceApp = "serato" as const;
    events.push({
      relativePath,
      playedAt,
      durationSec,
      sourceApp,
      dedupeKey: playDedupeKey({
        sessionFile: row.sessionFile,
        entryIndex: row.entryIndex,
        relativePath,
        playedAt,
        sourceApp,
      }),
    });
  }
  return events;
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
