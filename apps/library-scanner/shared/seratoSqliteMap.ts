/**
 * Pure helpers for Serato DJ Pro 5+ SQLite library history (master.sqlite).
 * No DB driver here — safe for unit tests and the Next.js shared contract.
 */

import { validateDriveRelativePath } from "./paths";

/** Must stay in sync with shared/history.ts MIN_PLAY_DURATION_SEC. */
const MIN_PLAY_DURATION_SEC = 30;

/** Serato location uuid blob → lowercase hex (32 chars). */
export function locationUuidToHex(uuid: Buffer | Uint8Array | ArrayBuffer): string {
  const buf = Buffer.isBuffer(uuid)
    ? uuid
    : uuid instanceof ArrayBuffer
      ? Buffer.from(uuid)
      : Buffer.from(uuid);
  return buf.toString("hex").toLowerCase();
}

/** Parse a hex location uuid (with optional dashes / 0x). */
export function parseLocationUuidHex(raw: string): string | null {
  const hex = raw.replace(/^0x/i, "").replace(/-/g, "").trim().toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) return null;
  return hex;
}

/**
 * Map a Serato `portable_id` (no leading slash, relative to the location root)
 * onto the drive-relative path XOS ingest expects.
 *
 * Internal (location root `/`): `Users/<name>/Music/…` → `Music/…` (home-relative).
 * External volume: `_Mac Library/…` stays volume-relative as-is.
 */
export function portableIdToDriveRelative(
  portableId: string,
  opts: { isInternal: boolean },
): string | null {
  if (typeof portableId !== "string" || !portableId.trim()) return null;
  let path = portableId.replace(/\\/g, "/").replace(/^\/+/, "").trim();
  if (!path) return null;

  if (opts.isInternal) {
    // Users/<account>/… → strip the account prefix (home-relative ingest).
    const users = /^Users\/[^/]+\/(.+)$/i.exec(path);
    if (users) path = users[1]!;
    else if (/^Users\//i.test(path)) return null; // incomplete Users/ path
  }

  const validated = validateDriveRelativePath(path);
  return validated.ok ? validated.path : null;
}

/** Stable client/server-side dedupe key for a SQLite history_entry. */
export function seratoDbDedupeKey(locationUuidHex: string, entryId: number): string {
  const hex = parseLocationUuidHex(locationUuidHex) ?? locationUuidHex.toLowerCase();
  return `serato-db:${hex}:${entryId}`;
}

/** Spans longer than this (or >3× track length) treat end_time as corrupt. */
const MAX_TRUSTED_PLAY_SPAN_SEC = 6 * 60 * 60;

/**
 * Effective play duration in seconds from history_entry columns.
 * `end_time === -1` means "no end" — fall back to length_sec when present.
 * Open-ended / absurd spans (e.g. end left running for days) also fall back
 * to length_sec, or drop the play when length is unknown.
 */
export function historyEntryDurationSec(opts: {
  startTime: number | null | undefined;
  endTime: number | null | undefined;
  lengthSec?: number | null | undefined;
}): number | null {
  const start = opts.startTime;
  if (start == null || !Number.isFinite(start) || start <= 0) return null;
  const lengthOk =
    opts.lengthSec != null && Number.isFinite(opts.lengthSec) && opts.lengthSec > 0
      ? Math.round(opts.lengthSec)
      : null;
  const end = opts.endTime;
  if (end != null && end > 0 && end > start) {
    const span = Math.round(end - start);
    const absurd =
      span > MAX_TRUSTED_PLAY_SPAN_SEC || (lengthOk != null && span > 3 * lengthOk);
    if (!absurd) return span;
    // Bad end_time — prefer track length over a multi-hour ghost span.
    return lengthOk;
  }
  return lengthOk;
}

export function isLongSeratoPlay(durationSec: number | null | undefined): boolean {
  return durationSec != null && durationSec > MIN_PLAY_DURATION_SEC;
}

export type SeratoDbHistoryRow = {
  entryId: number;
  locationId: number;
  locationUuidHex: string;
  portableId: string;
  title: string | null;
  artist: string | null;
  startTime: number;
  endTime: number;
  lengthSec: number | null;
  played: boolean;
  deck: string | null;
  assetPlayCount: number | null;
};

export type SeratoDbPlayEvent = {
  relativePath: string;
  playedAt: string;
  durationSec: number;
  dedupeKey: string;
  entryId: number;
  locationUuidHex: string;
  title: string | null;
  artist: string | null;
  /** From asset.dj_play_count when joined. */
  assetPlayCount: number | null;
};

/** Convert a DB history row into a drive-relative play event, or null if unusable. */
export function seratoDbRowToPlayEvent(
  row: SeratoDbHistoryRow,
  opts: { isInternal: boolean },
): SeratoDbPlayEvent | null {
  if (!row.played) return null;
  const durationSec = historyEntryDurationSec({
    startTime: row.startTime,
    endTime: row.endTime,
    lengthSec: row.lengthSec,
  });
  if (!isLongSeratoPlay(durationSec)) return null;
  const relativePath = portableIdToDriveRelative(row.portableId, opts);
  if (!relativePath) return null;
  return {
    relativePath,
    playedAt: new Date(row.startTime * 1000).toISOString(),
    durationSec: durationSec!,
    dedupeKey: seratoDbDedupeKey(row.locationUuidHex, row.entryId),
    entryId: row.entryId,
    locationUuidHex: row.locationUuidHex,
    title: row.title,
    artist: row.artist,
    assetPlayCount: row.assetPlayCount,
  };
}

/** Merge per-location high-water marks (max entry id synced). */
export function mergeSeratoDbHwm(
  previous: Record<string, number> | undefined,
  updates: Record<string, number>,
): Record<string, number> {
  const out: Record<string, number> = { ...(previous ?? {}) };
  for (const [hex, id] of Object.entries(updates)) {
    const key = parseLocationUuidHex(hex) ?? hex.toLowerCase();
    const prev = out[key] ?? 0;
    if (id > prev) out[key] = id;
  }
  return out;
}

/** Chunk plays into ingest-sized batches (server allows ≤50 plays per songUpdate). */
export function chunkPlays<T>(plays: T[], size = 50): T[][] {
  if (plays.length === 0) return [[]];
  const out: T[][] = [];
  for (let i = 0; i < plays.length; i += size) out.push(plays.slice(i, i + size));
  return out;
}
