/**
 * Write Serato .crate or m3u8 playlists onto the target drive.
 * Internal libraries → ~/Music/_Serato_/Subcrates
 * External → <driveRoot>/_Serato_/Subcrates
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { encodeSeratoCrate, seratoSubcratesDir } from "../../shared/crate";
import { encodeM3u8 } from "../../shared/m3u8";
import type { ExportPayload, ExportSelection } from "./api";
import { inspectDrive } from "./drive";

function safeFilename(name: string, ext: string): string {
  const base = name
    .replace(/[^\w\s\-().]+/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 80) || "XOS Export";
  return `${base}${ext}`;
}

export type WriteExportResult = {
  written: string[];
  format: "serato_crate" | "m3u8";
};

/**
 * Group selections by drive when volumeIdentityHash / isInternal is present.
 * If the caller provides a preferred driveRoot (from a scanned folder), use that.
 */
export async function writeExportPayload(
  payload: ExportPayload,
  opts?: { preferredFolders?: string[] },
): Promise<WriteExportResult> {
  const written: string[] = [];
  const home = homedir();

  // Prefer grouping by isInternal flag from the API; fall back to preferred folders.
  const internal: ExportSelection[] = [];
  const external: ExportSelection[] = [];
  for (const s of payload.selections) {
    if (s.isInternal) internal.push(s);
    else external.push(s);
  }

  if (payload.format === "serato_crate") {
    if (internal.length) {
      const dir = seratoSubcratesDir({ isInternal: true, driveRoot: home, homeDir: home });
      mkdirSync(dir, { recursive: true });
      const file = join(dir, safeFilename(payload.name, ".crate"));
      const buf = encodeSeratoCrate(internal.map((s) => s.relativePath));
      writeFileSync(file, buf);
      written.push(file);
    }
    if (external.length) {
      // Resolve external drive root from preferred folders or first selection
      let driveRoot: string | null = null;
      for (const folder of opts?.preferredFolders ?? []) {
        const info = await inspectDrive(folder);
        if (!info.isInternal) {
          driveRoot = info.driveRoot;
          break;
        }
      }
      if (!driveRoot && opts?.preferredFolders?.[0]) {
        driveRoot = (await inspectDrive(opts.preferredFolders[0])).driveRoot;
      }
      if (driveRoot) {
        const dir = seratoSubcratesDir({ isInternal: false, driveRoot });
        mkdirSync(dir, { recursive: true });
        const file = join(dir, safeFilename(payload.name, ".crate"));
        const buf = encodeSeratoCrate(external.map((s) => s.relativePath));
        writeFileSync(file, buf);
        written.push(file);
      } else if (!internal.length) {
        // Last resort: write under home Subcrates so the user still gets a file
        const dir = seratoSubcratesDir({ isInternal: true, driveRoot: home, homeDir: home });
        mkdirSync(dir, { recursive: true });
        const file = join(dir, safeFilename(payload.name, ".crate"));
        writeFileSync(file, encodeSeratoCrate(payload.selections.map((s) => s.relativePath)));
        written.push(file);
      }
    }
    if (!payload.selections.length) {
      throw new Error("export_empty");
    }
  } else {
    // m3u8 — write next to Subcrates / Music
    const targetDirs: string[] = [];
    if (internal.length || !external.length) {
      targetDirs.push(join(home, "Music"));
    }
    for (const folder of opts?.preferredFolders ?? []) {
      const info = await inspectDrive(folder);
      if (!info.isInternal) targetDirs.push(info.driveRoot);
    }
    const dir = targetDirs[0] ?? join(home, "Music");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, safeFilename(payload.name, ".m3u8"));
    const text = encodeM3u8(
      payload.selections.map((s) => ({
        path: s.relativePath,
        title: [s.artist, s.title].filter(Boolean).join(" - ") || s.relativePath,
        durationSec: s.durationMs != null ? Math.round(s.durationMs / 1000) : undefined,
      })),
    );
    writeFileSync(file, text, "utf8");
    written.push(file);
  }

  return { written, format: payload.format };
}
