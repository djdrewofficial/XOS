/** Hidden per-drive snapshot for incremental scan diffs. */

export type SnapshotTrack = {
  relativePath: string;
  contentHash: string;
  sizeBytes: number;
  mtimeMs: number;
};

export type DriveSnapshot = {
  version: 1;
  volumeIdentity: string;
  updatedAt: string;
  tracks: Record<string, SnapshotTrack>;
  /**
   * Play-history dedupe cursor: stable keys already accepted by XOS.
   * Kept on the snapshot so it is only advanced after a successful ingest.
   */
  syncedPlayKeys?: string[];
};

export type SnapshotDiff = {
  upserts: SnapshotTrack[];
  removals: string[];
};

export function emptySnapshot(volumeIdentity: string): DriveSnapshot {
  return {
    version: 1,
    volumeIdentity,
    updatedAt: new Date(0).toISOString(),
    tracks: {},
    syncedPlayKeys: [],
  };
}

export function diffSnapshots(
  previous: DriveSnapshot,
  currentTracks: SnapshotTrack[],
): SnapshotDiff {
  const nextMap = new Map(currentTracks.map((t) => [t.relativePath, t]));
  const upserts: SnapshotTrack[] = [];
  const removals: string[] = [];

  for (const [path, track] of nextMap) {
    const prev = previous.tracks[path];
    if (
      !prev ||
      prev.contentHash !== track.contentHash ||
      prev.sizeBytes !== track.sizeBytes ||
      prev.mtimeMs !== track.mtimeMs
    ) {
      upserts.push(track);
    }
  }
  for (const path of Object.keys(previous.tracks)) {
    if (!nextMap.has(path)) removals.push(path);
  }
  return { upserts, removals };
}

export function applyDiffToSnapshot(
  previous: DriveSnapshot,
  diff: SnapshotDiff,
  volumeIdentity: string,
  syncedPlayKeys?: string[],
): DriveSnapshot {
  const tracks = { ...previous.tracks };
  for (const path of diff.removals) delete tracks[path];
  for (const t of diff.upserts) tracks[t.relativePath] = t;
  return {
    version: 1,
    volumeIdentity,
    updatedAt: new Date().toISOString(),
    tracks,
    syncedPlayKeys: syncedPlayKeys ?? previous.syncedPlayKeys ?? [],
  };
}

export function serializeSnapshot(snapshot: DriveSnapshot): string {
  return JSON.stringify(snapshot);
}

export function parseSnapshot(text: string): DriveSnapshot {
  const data = JSON.parse(text) as DriveSnapshot;
  if (data.version !== 1 || typeof data.volumeIdentity !== "string" || typeof data.tracks !== "object") {
    throw new Error("invalid_snapshot");
  }
  if (data.syncedPlayKeys != null && !Array.isArray(data.syncedPlayKeys)) {
    throw new Error("invalid_snapshot");
  }
  return {
    version: 1,
    volumeIdentity: data.volumeIdentity,
    updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : new Date(0).toISOString(),
    tracks: data.tracks,
    syncedPlayKeys: Array.isArray(data.syncedPlayKeys)
      ? data.syncedPlayKeys.filter((k) => typeof k === "string")
      : [],
  };
}
