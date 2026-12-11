/** Per-drive snapshot files live in app userData (not on the music drive). */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  emptySnapshot,
  parseSnapshot,
  serializeSnapshot,
  type DriveSnapshot,
} from "../../shared/snapshot";
import { SNAPSHOT_FILENAME, snapshotsDir } from "./config";

function snapshotPath(volumeIdentity: string): string {
  // One file per hashed volume identity
  const safe = volumeIdentity.replace(/[^a-f0-9]/gi, "").slice(0, 64) || "unknown";
  return join(snapshotsDir(), `${safe}${SNAPSHOT_FILENAME}`);
}

export function loadSnapshot(volumeIdentity: string): DriveSnapshot {
  const p = snapshotPath(volumeIdentity);
  if (!existsSync(p)) return emptySnapshot(volumeIdentity);
  try {
    return parseSnapshot(readFileSync(p, "utf8"));
  } catch (err) {
    console.warn("[snapshot] corrupt; starting empty", err instanceof Error ? err.message : err);
    return emptySnapshot(volumeIdentity);
  }
}

export function saveSnapshot(snapshot: DriveSnapshot): void {
  const p = snapshotPath(snapshot.volumeIdentity);
  writeFileSync(p, serializeSnapshot(snapshot), "utf8");
}
