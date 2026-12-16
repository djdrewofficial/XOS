/**
 * Recursive audio walk + tag read. Never uploads audio bytes.
 */

import { createHash } from "node:crypto";
import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { isAudioFileName } from "../../shared/audioExt";
import { normalizeSong } from "../../shared/normalize";
import {
  applyDiffToSnapshot,
  diffSnapshots,
  type DriveSnapshot,
  type SnapshotTrack,
} from "../../shared/snapshot";
import type { IngestAction, SongUpdateAction } from "../../shared/ingest";
import {
  ENGINE_ADAPTER,
  REKORDBOX_ADAPTER,
  TRAKTOR_ADAPTER,
  countPlaysByPath,
  filterLongPlays,
  filterUnsyncedPlays,
  mergeSyncedPlayKeys,
  type PlayHistoryEvent,
} from "../../shared/history";
import { TAG_READ_TIMEOUT_MS } from "./config";
import { inspectDrive, toDriveRelativePath, type DriveInfo } from "./drive";
import { SERATO_ADAPTER } from "./seratoHistory";
import { loadSnapshot } from "./snapshotStore";

export type ScanProgress = {
  phase: "walk" | "tags" | "history" | "diff" | "done";
  filesSeen: number;
  filesTagged: number;
  currentFile?: string;
  message?: string;
};

export type ScannedTrack = {
  absolutePath: string;
  relativePath: string;
  sizeBytes: number;
  mtimeMs: number;
  contentHash: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  genre: string | null;
  key: string | null;
  bpm: number | null;
  durationMs: number | null;
  bitrate: number | null;
  codec: string | null;
  isrc: string | null;
  versionTags: string[];
};

export type FolderScanResult = {
  drive: DriveInfo;
  actions: IngestAction[];
  /** Persist with saveSnapshot only after the server accepted `actions`. */
  nextSnapshot: DriveSnapshot;
  filesSeen: number;
  upserts: number;
  removals: number;
};

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error("tag_timeout")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Cheap content fingerprint: size + mtime + first 64 KiB. */
export async function hashFileContent(
  absolutePath: string,
  sizeBytes: number,
  mtimeMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    hash.update(`${sizeBytes}:${mtimeMs}:`);
    const stream = createReadStream(absolutePath, { start: 0, end: 64 * 1024 - 1 });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

export function walkAudioFiles(roots: string[]): string[] {
  const out: string[] = [];
  const stack = [...roots.map((r) => join(r))];
  const seen = new Set<string>();
  while (stack.length) {
    const dir = stack.pop()!;
    if (seen.has(dir)) continue;
    seen.add(dir);
    if (!existsSync(dir)) continue;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      // Skip AppleDouble / hidden
      if (name.startsWith("._") || name === ".DS_Store") continue;
      if (name.startsWith(".") && name !== ".") continue;
      const full = join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (st.isFile() && isAudioFileName(name)) out.push(full);
    }
  }
  return out;
}

async function readTags(absolutePath: string): Promise<{
  title: string | null;
  artist: string | null;
  album: string | null;
  genre: string | null;
  key: string | null;
  bpm: number | null;
  durationMs: number | null;
  bitrate: number | null;
  codec: string | null;
  isrc: string | null;
  versionTags: string[];
}> {
  const empty = {
    title: null as string | null,
    artist: null as string | null,
    album: null as string | null,
    genre: null as string | null,
    key: null as string | null,
    bpm: null as number | null,
    durationMs: null as number | null,
    bitrate: null as number | null,
    codec: null as string | null,
    isrc: null as string | null,
    versionTags: [] as string[],
  };
  try {
    // music-metadata is ESM-only — dynamic import from CJS main.
    const { parseFile } = await import("music-metadata");
    const meta = await withTimeout(
      parseFile(absolutePath, { duration: true, skipCovers: true }),
      TAG_READ_TIMEOUT_MS,
    );
    const common = meta.common;
    const format = meta.format;
    const title = common.title?.trim() || null;
    const artist = (common.artist ?? common.artists?.[0])?.trim() || null;
    const normalized = normalizeSong(title ?? basename(absolutePath, extname(absolutePath)), artist ?? "");
    const bpmRaw = common.bpm;
    const bpm =
      typeof bpmRaw === "number" && Number.isFinite(bpmRaw)
        ? bpmRaw
        : typeof bpmRaw === "string"
          ? Number(bpmRaw) || null
          : null;
    return {
      title,
      artist,
      album: common.album?.trim() || null,
      genre: common.genre?.[0]?.trim() || null,
      key: (common as { key?: string }).key?.trim() || null,
      bpm: bpm != null && bpm > 0 && bpm <= 400 ? bpm : null,
      durationMs:
        format.duration != null && Number.isFinite(format.duration)
          ? Math.round(format.duration * 1000)
          : null,
      bitrate: format.bitrate != null ? Math.round(format.bitrate) : null,
      codec: format.codec?.slice(0, 40) || extname(absolutePath).slice(1).toLowerCase() || null,
      isrc: common.isrc?.[0]?.slice(0, 20) || null,
      versionTags: normalized.versionTags,
    };
  } catch {
    return empty;
  }
}

async function gatherPlayEvents(drive: DriveInfo): Promise<PlayHistoryEvent[]> {
  const adapters = [SERATO_ADAPTER, REKORDBOX_ADAPTER, ENGINE_ADAPTER, TRAKTOR_ADAPTER];
  const all: PlayHistoryEvent[] = [];
  for (const adapter of adapters) {
    try {
      const plays = await adapter.readPlays({
        driveRoot: drive.driveRoot,
        isInternal: drive.isInternal,
      });
      all.push(...plays);
    } catch (err) {
      console.warn(`[history] ${adapter.id} failed`, err instanceof Error ? err.message : err);
    }
  }
  return all;
}

export async function scanFolders(
  folders: string[],
  onProgress?: (p: ScanProgress) => void,
): Promise<FolderScanResult[]> {
  // Group folders by drive identity
  const byDrive = new Map<string, { drive: DriveInfo; folders: string[] }>();
  for (const folder of folders) {
    const drive = await inspectDrive(folder);
    const existing = byDrive.get(drive.volumeIdentity);
    if (existing) existing.folders.push(folder);
    else byDrive.set(drive.volumeIdentity, { drive, folders: [folder] });
  }

  const results: FolderScanResult[] = [];

  for (const { drive, folders: driveFolders } of byDrive.values()) {
    onProgress?.({
      phase: "walk",
      filesSeen: 0,
      filesTagged: 0,
      message: `Walking ${drive.driveLabel}…`,
    });
    const files = walkAudioFiles(driveFolders);
    onProgress?.({
      phase: "tags",
      filesSeen: files.length,
      filesTagged: 0,
      message: `Reading tags (${files.length} files)…`,
    });

    const snapshotTracks: SnapshotTrack[] = [];
    const scanned: ScannedTrack[] = [];

    for (let i = 0; i < files.length; i++) {
      const absolutePath = files[i];
      const relativePath = toDriveRelativePath(absolutePath, drive.driveRoot);
      if (!relativePath) continue;
      let st;
      try {
        st = statSync(absolutePath);
      } catch {
        continue;
      }
      const contentHash = await hashFileContent(absolutePath, st.size, st.mtimeMs).catch(() =>
        createHash("sha256").update(`${st.size}:${st.mtimeMs}:${relativePath}`).digest("hex"),
      );
      snapshotTracks.push({
        relativePath,
        contentHash,
        sizeBytes: st.size,
        mtimeMs: Math.round(st.mtimeMs),
      });

      const tags = await readTags(absolutePath);
      scanned.push({
        absolutePath,
        relativePath,
        sizeBytes: st.size,
        mtimeMs: Math.round(st.mtimeMs),
        contentHash,
        ...tags,
      });

      if (i % 25 === 0 || i === files.length - 1) {
        onProgress?.({
          phase: "tags",
          filesSeen: files.length,
          filesTagged: i + 1,
          currentFile: relativePath,
        });
      }
    }

    onProgress?.({
      phase: "history",
      filesSeen: files.length,
      filesTagged: scanned.length,
      message: "Reading DJ play history…",
    });
    const previous = loadSnapshot(drive.volumeIdentity);
    const allPlayEvents = filterLongPlays(await gatherPlayEvents(drive));
    const playCounts = countPlaysByPath(allPlayEvents);
    // Only upload plays we have not already synced for this drive.
    const newPlayEvents = filterUnsyncedPlays(allPlayEvents, previous.syncedPlayKeys);
    const newPlaysByPath = new Map<string, PlayHistoryEvent[]>();
    for (const ev of newPlayEvents) {
      const list = newPlaysByPath.get(ev.relativePath) ?? [];
      list.push(ev);
      newPlaysByPath.set(ev.relativePath, list);
    }

    onProgress?.({
      phase: "diff",
      filesSeen: files.length,
      filesTagged: scanned.length,
      message: "Diffing against last snapshot…",
    });

    const diff = diffSnapshots(previous, snapshotTracks);
    const upsertSet = new Set(diff.upserts.map((u) => u.relativePath));
    const scannedByPath = new Map(scanned.map((s) => [s.relativePath, s]));
    // History-only paths: scanned this run, content unchanged, but new plays.
    for (const path of newPlaysByPath.keys()) {
      if (scannedByPath.has(path)) upsertSet.add(path);
    }

    const actions: IngestAction[] = [];
    const uploadedPlayKeys: string[] = [];

    for (const path of upsertSet) {
      const track = scannedByPath.get(path);
      if (!track) continue;
      const recentPlays = (newPlaysByPath.get(path) ?? [])
        .slice(-50)
        .map((p) => {
          uploadedPlayKeys.push(p.dedupeKey);
          return {
            sourceApp: p.sourceApp,
            playedAt: p.playedAt,
            durationSec: Math.max(31, p.durationSec),
          };
        });
      const seratoCount = playCounts.get(path) ?? 0;
      const action: SongUpdateAction = {
        type: "songUpdate",
        driveVolumeIdentity: drive.volumeIdentity,
        driveLabel: drive.driveLabel,
        isInternal: drive.isInternal,
        relativePath: track.relativePath,
        title: track.title,
        artist: track.artist,
        album: track.album,
        genre: track.genre,
        key: track.key,
        bpm: track.bpm,
        durationMs: track.durationMs,
        bitrate: track.bitrate,
        codec: track.codec,
        sizeBytes: track.sizeBytes,
        isrc: track.isrc,
        contentHash: track.contentHash,
        versionTags: track.versionTags,
        playCountSerato: seratoCount,
        playCountRekordbox: 0,
        playCountEngine: 0,
        playCountTraktor: 0,
        plays: recentPlays,
      };
      actions.push(action);
    }

    for (const path of diff.removals) {
      actions.push({
        type: "songRemoval",
        driveVolumeIdentity: drive.volumeIdentity,
        relativePath: path,
      });
    }

    const nextKeys = mergeSyncedPlayKeys(previous.syncedPlayKeys, uploadedPlayKeys);
    results.push({
      drive,
      actions,
      nextSnapshot: applyDiffToSnapshot(previous, diff, drive.volumeIdentity, nextKeys),
      filesSeen: files.length,
      upserts: diff.upserts.length,
      removals: diff.removals.length,
    });
  }

  onProgress?.({
    phase: "done",
    filesSeen: results.reduce((n, r) => n + r.filesSeen, 0),
    filesTagged: results.reduce((n, r) => n + r.upserts, 0),
    message: "Scan complete",
  });

  return results;
}
