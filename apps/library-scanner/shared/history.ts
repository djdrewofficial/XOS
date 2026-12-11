/** Play-history adapters. Serato is first-class; others plug in cleanly. */

export type PlayHistoryEvent = {
  /** Drive-relative path when known. */
  relativePath: string;
  playedAt: string; // ISO
  durationSec: number;
  sourceApp: "serato" | "rekordbox" | "engine" | "traktor" | "other";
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

/**
 * Serato session database reader stub interface.
 * The Electron main process supplies a concrete filesystem implementation.
 * Session rows with duration <= 30s are dropped by filterLongPlays.
 */
export type SeratoSessionRow = {
  filePath: string;
  startMs: number;
  endMs: number;
};

export function seratoRowsToEvents(
  rows: SeratoSessionRow[],
  toRelativePath: (absoluteOrDrivePath: string) => string | null,
): PlayHistoryEvent[] {
  const events: PlayHistoryEvent[] = [];
  for (const row of rows) {
    const durationSec = Math.max(0, Math.round((row.endMs - row.startMs) / 1000));
    if (durationSec <= MIN_PLAY_DURATION_SEC) continue;
    const relativePath = toRelativePath(row.filePath);
    if (!relativePath) continue;
    events.push({
      relativePath,
      playedAt: new Date(row.startMs).toISOString(),
      durationSec,
      sourceApp: "serato",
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
