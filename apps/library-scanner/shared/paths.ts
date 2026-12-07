/** Drive-relative path rules for library ingest.
 *  Server stores only stable drive identity + relative paths.
 *  Absolute paths, traversal, mount prefixes, and home-dir segments are rejected.
 */

const FORBIDDEN_SEGMENT = /^(users|volumes|home|private|var|tmp|etc|library)$/i;

export type PathValidationResult =
  | { ok: true; path: string }
  | { ok: false; reason: string };

/** Normalize separators and trim a candidate relative path (no validation). */
export function normalizeRelativePath(input: string): string {
  return input.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+/, "").replace(/\/+$/, "").trim();
}

export function isAbsolutePath(input: string): boolean {
  const s = input.trim();
  if (!s) return false;
  if (s.startsWith("/")) return true;
  if (s.startsWith("~")) return true;
  // Windows-style absolute (rejected even though Mac-only for now)
  if (/^[a-zA-Z]:[\\/]/.test(s)) return true;
  if (s.startsWith("\\\\")) return true;
  return false;
}

export function validateDriveRelativePath(input: string): PathValidationResult {
  if (typeof input !== "string" || !input.trim()) {
    return { ok: false, reason: "empty_path" };
  }
  const raw = input.trim();
  if (isAbsolutePath(raw)) {
    return { ok: false, reason: "absolute_path" };
  }
  // Explicit forbidden prefixes even before normalization
  if (/^\/Users\//i.test(raw) || /^\/Volumes\//i.test(raw) || /^~\/?/.test(raw)) {
    return { ok: false, reason: "forbidden_prefix" };
  }
  if (raw.includes("\0")) {
    return { ok: false, reason: "null_byte" };
  }

  const path = normalizeRelativePath(raw);
  if (!path) {
    return { ok: false, reason: "empty_path" };
  }
  if (path.length > 1200) {
    return { ok: false, reason: "too_long" };
  }
  if (path.includes("..")) {
    return { ok: false, reason: "path_traversal" };
  }

  const segments = path.split("/").filter(Boolean);
  for (const seg of segments) {
    if (seg === "." || seg === "..") {
      return { ok: false, reason: "path_traversal" };
    }
    if (FORBIDDEN_SEGMENT.test(seg)) {
      return { ok: false, reason: "home_or_system_segment" };
    }
    // Reject bare username-looking first segments commonly seen under /Users/
    // when someone strips the prefix incorrectly: "drew/Music/..."
    // We only hard-reject known system folder names above; username rejection
    // is covered by forbidding Users/Volumes/home segments and absolute paths.
  }

  // Reject paths that still look like stripped home directories
  if (/^Users\//i.test(path) || /^Volumes\//i.test(path) || /^home\//i.test(path)) {
    return { ok: false, reason: "forbidden_prefix" };
  }

  return { ok: true, path };
}

/** Hash a volume UUID / stable identity for storage (never the mount path). */
export async function hashVolumeIdentity(volumeUuid: string): Promise<string> {
  const data = new TextEncoder().encode(`xos-volume-v1:${volumeUuid.trim().toLowerCase()}`);
  if (typeof globalThis.crypto?.subtle?.digest === "function") {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
    return Buffer.from(digest).toString("hex");
  }
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(Buffer.from(data)).digest("hex");
}
