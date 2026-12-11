/**
 * Volume identity for Mac drives.
 *
 * Uses `diskutil info` Volume UUID (or Disk / Volume UUID fallbacks).
 * Identity is hashed with shared hashVolumeIdentity — never send mount paths.
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { hashVolumeIdentity, validateDriveRelativePath } from "../../shared/paths";

const execFileAsync = promisify(execFile);

export type DriveInfo = {
  /** Raw volume UUID / stable id before hashing. */
  volumeUuid: string;
  /** SHA-256 hex from shared hashVolumeIdentity. */
  volumeIdentity: string;
  /** Mount point / root used for relative paths. */
  driveRoot: string;
  /** Display label for ingest. */
  driveLabel: string;
  /** True when the folder lives under the user home (internal library). */
  isInternal: boolean;
};

function parseDiskutilField(stdout: string, keys: string[]): string | null {
  for (const key of keys) {
    const re = new RegExp(`^\\s*${key}:\\s*(.+)$`, "im");
    const m = re.exec(stdout);
    if (m) {
      const v = m[1].trim();
      if (v && !/^not\s+applicable$/i.test(v) && v !== "None") return v;
    }
  }
  return null;
}

/** Resolve a filesystem path to its volume UUID via diskutil. */
export async function readVolumeUuid(targetPath: string): Promise<string> {
  const abs = resolve(targetPath);
  try {
    const { stdout } = await execFileAsync("diskutil", ["info", abs], {
      timeout: 8_000,
      maxBuffer: 1024 * 1024,
    });
    const uuid =
      parseDiskutilField(stdout, [
        "Volume UUID",
        "Disk / Partition UUID",
        "Volume UUID \\(from GPT\\)",
      ]) ?? null;
    if (uuid) return uuid.toLowerCase();
  } catch (err) {
    console.warn(
      "[drive] diskutil failed for",
      abs,
      err instanceof Error ? err.message : err,
    );
  }
  // Fallback: stable hash of the resolved mount-ish prefix so scans still work
  // in CI / non-mac environments (tests). Not sent as a path — only hashed.
  return createHash("sha256").update(`fallback:${abs}`).digest("hex").slice(0, 32);
}

export function isUnderHome(absPath: string, home = homedir()): boolean {
  const abs = resolve(absPath);
  const homeAbs = resolve(home);
  return abs === homeAbs || abs.startsWith(homeAbs + sep);
}

/**
 * For internal libraries, relative paths are relative to $HOME.
 * For external volumes (/Volumes/...), relative to the volume mount root.
 */
export function resolveDriveRoot(folderPath: string, home = homedir()): {
  driveRoot: string;
  isInternal: boolean;
} {
  const abs = resolve(folderPath);
  if (isUnderHome(abs, home)) {
    return { driveRoot: resolve(home), isInternal: true };
  }
  // /Volumes/Name/... → /Volumes/Name
  const parts = abs.split(sep).filter(Boolean);
  if (parts[0] === "Volumes" && parts.length >= 2) {
    return { driveRoot: sep + parts[0] + sep + parts[1], isInternal: false };
  }
  // Other absolute roots (rare): treat the folder itself as root
  return { driveRoot: abs, isInternal: false };
}

export function toDriveRelativePath(
  absoluteFilePath: string,
  driveRoot: string,
): string | null {
  const abs = resolve(absoluteFilePath);
  const root = resolve(driveRoot);
  const rel = relative(root, abs);
  if (!rel || rel.startsWith("..") || rel === "") return null;
  // Always forward slashes for ingest / Serato
  const normalized = rel.split(sep).join("/");
  const validated = validateDriveRelativePath(normalized);
  return validated.ok ? validated.path : null;
}

export async function inspectDrive(folderPath: string): Promise<DriveInfo> {
  const { driveRoot, isInternal } = resolveDriveRoot(folderPath);
  const volumeUuid = await readVolumeUuid(driveRoot);
  const volumeIdentity = await hashVolumeIdentity(volumeUuid);
  const driveLabel = isInternal
    ? "Internal"
    : basename(driveRoot) || "External Drive";
  return {
    volumeUuid,
    volumeIdentity,
    driveRoot,
    driveLabel,
    isInternal,
  };
}
