/**
 * Turns an XOS export payload into the files to write on this Mac.
 *
 * Server paths are drive-relative: relative to $HOME for the internal drive,
 * relative to the volume root for external drives. Serato wants each crate on
 * the drive that holds its tracks, with paths relative to that drive's root —
 * for the internal drive that root is "/", so the home prefix (which never
 * leaves the Mac) is re-attached here.
 */

import { cratePath, encodeSeratoCrate, seratoSubcratesDir } from "./crate";
import { encodeM3u8 } from "./m3u8";

export type PlanSelection = {
  relativePath: string;
  volumeIdentityHash?: string;
  isInternal?: boolean;
  title?: string | null;
  artist?: string | null;
  durationMs?: number | null;
};

export type MountedDrive = {
  /** Same value the server returns: hashVolumeIdentity(scanner volumeIdentity). */
  volumeIdentityHash: string;
  driveRoot: string;
  label: string;
};

export type PlannedFile = { path: string; contents: Buffer | string };
export type SkippedSelection = { relativePath: string; reason: "drive_not_connected" };

function trimSlash(p: string): string {
  return p.replace(/\/+$/, "");
}

export function safeExportFilename(name: string, ext: string): string {
  const base =
    name
      .replace(/[^\w\s\-().]+/g, "")
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 80) || "XOS Export";
  return `${base}${ext}`;
}

/** Path to store in a crate on the internal drive: relative to "/". */
export function internalCratePath(homeDir: string, relativePath: string): string {
  return cratePath(`${trimSlash(homeDir)}/${cratePath(relativePath)}`);
}

export function planExport(opts: {
  format: "serato_crate" | "m3u8";
  name: string;
  selections: PlanSelection[];
  homeDir: string;
  mounted: MountedDrive[];
}): { files: PlannedFile[]; skipped: SkippedSelection[] } {
  if (!opts.selections.length) throw new Error("export_empty");
  const home = trimSlash(opts.homeDir);
  const mountedByHash = new Map(opts.mounted.map((d) => [d.volumeIdentityHash, d]));

  const internal: PlanSelection[] = [];
  const byDrive = new Map<string, { drive: MountedDrive; selections: PlanSelection[] }>();
  const skipped: SkippedSelection[] = [];
  const ordered: { sel: PlanSelection; absolute: string }[] = [];

  for (const sel of opts.selections) {
    if (sel.isInternal) {
      internal.push(sel);
      ordered.push({ sel, absolute: `${home}/${cratePath(sel.relativePath)}` });
      continue;
    }
    const drive = sel.volumeIdentityHash ? mountedByHash.get(sel.volumeIdentityHash) : undefined;
    if (!drive) {
      skipped.push({ relativePath: sel.relativePath, reason: "drive_not_connected" });
      continue;
    }
    const group = byDrive.get(drive.volumeIdentityHash) ?? { drive, selections: [] };
    group.selections.push(sel);
    byDrive.set(drive.volumeIdentityHash, group);
    ordered.push({ sel, absolute: `${trimSlash(drive.driveRoot)}/${cratePath(sel.relativePath)}` });
  }

  const files: PlannedFile[] = [];
  if (opts.format === "serato_crate") {
    const filename = safeExportFilename(opts.name, ".crate");
    if (internal.length) {
      const dir = seratoSubcratesDir({ isInternal: true, driveRoot: home, homeDir: home });
      files.push({
        path: `${dir}/${filename}`,
        contents: encodeSeratoCrate(internal.map((s) => internalCratePath(home, s.relativePath))),
      });
    }
    for (const { drive, selections } of byDrive.values()) {
      const dir = seratoSubcratesDir({ isInternal: false, driveRoot: drive.driveRoot });
      files.push({
        path: `${dir}/${filename}`,
        contents: encodeSeratoCrate(selections.map((s) => s.relativePath)),
      });
    }
  } else if (ordered.length) {
    // A playlist file can't hold drive-relative paths that resolve on more than
    // one drive, so it uses absolute local paths. It never leaves this Mac.
    files.push({
      path: `${home}/Music/${safeExportFilename(opts.name, ".m3u8")}`,
      contents: encodeM3u8(
        ordered.map(({ sel, absolute }) => ({
          path: absolute,
          title: [sel.artist, sel.title].filter(Boolean).join(" - ") || sel.relativePath,
          durationSec: sel.durationMs != null ? Math.round(sel.durationMs / 1000) : undefined,
        })),
      ),
    });
  }
  return { files, skipped };
}
