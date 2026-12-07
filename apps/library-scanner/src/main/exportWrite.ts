/**
 * Write Serato .crate or m3u8 playlists for an XOS export.
 * Internal libraries → ~/Music/_Serato_/Subcrates
 * External → <driveRoot>/_Serato_/Subcrates (one crate per connected drive)
 */

import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { planExport, type MountedDrive, type SkippedSelection } from "../../shared/exportPlan";
import { hashVolumeIdentity } from "../../shared/paths";
import type { ExportPayload } from "./api";
import { inspectDrive } from "./drive";

export type WriteExportResult = {
  written: string[];
  skipped: SkippedSelection[];
  format: "serato_crate" | "m3u8";
};

/** External drives currently mounted: configured folders plus anything under /Volumes. */
async function mountedExternalDrives(folders: string[]): Promise<MountedDrive[]> {
  const candidates = [...folders];
  try {
    for (const entry of readdirSync("/Volumes", { withFileTypes: true })) {
      if (entry.isDirectory() || entry.isSymbolicLink()) candidates.push(join("/Volumes", entry.name));
    }
  } catch {
    // no /Volumes (non-mac test environments)
  }
  const out = new Map<string, MountedDrive>();
  for (const folder of candidates) {
    try {
      const info = await inspectDrive(folder);
      if (info.isInternal) continue;
      const volumeIdentityHash = await hashVolumeIdentity(info.volumeIdentity);
      if (!out.has(volumeIdentityHash)) {
        out.set(volumeIdentityHash, {
          volumeIdentityHash,
          driveRoot: info.driveRoot,
          label: info.driveLabel,
        });
      }
    } catch (err) {
      console.warn("[export] could not inspect", folder, err instanceof Error ? err.message : err);
    }
  }
  return [...out.values()];
}

export async function writeExportPayload(
  payload: ExportPayload,
  opts?: { preferredFolders?: string[] },
): Promise<WriteExportResult> {
  const needsExternal = payload.selections.some((s) => !s.isInternal);
  const mounted = needsExternal ? await mountedExternalDrives(opts?.preferredFolders ?? []) : [];
  const plan = planExport({
    format: payload.format,
    name: payload.name,
    selections: payload.selections,
    homeDir: homedir(),
    mounted,
  });
  if (!plan.files.length) throw new Error("export_drives_not_connected");
  const written: string[] = [];
  for (const file of plan.files) {
    mkdirSync(dirname(file.path), { recursive: true });
    writeFileSync(file.path, file.contents);
    written.push(file.path);
  }
  return { written, skipped: plan.skipped, format: payload.format };
}
