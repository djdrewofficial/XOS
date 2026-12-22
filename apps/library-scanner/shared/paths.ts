/** Drive-relative path rules for library ingest.
 *  Server stores only stable drive identity + relative paths.
 *  Absolute paths, traversal, mount prefixes, and home-dir segments are rejected.
 */

/** A first segment like this means an absolute path had its leading "/" stripped
    (e.g. "Users/drew/…", "private/var/…"). Deeper "Home" / "Library" folders are
    ordinary album or crate names and stay allowed. */
const FORBIDDEN_FIRST_SEGMENT = /^(users|volumes|home|private|var|tmp|etc|library)$/i;
/** A "Users" or "Volumes" folder at any depth (e.g. a copied home folder,
    "Backup/Users/drew/…") would put a computer username or mount name on the server. */
const FORBIDDEN_FOLDER_SEGMENT = /^(users|volumes)$/i;

export type PathValidationResult =
  | { ok: true; path: string }
  | { ok: false; reason: string };

/**
 * Unicode NFC for drive-relative paths. macOS/exFAT readdir is often NFD;
 * Serato portable_ids are often NFC (or the reverse) — always store/match NFC.
 */
export function normalizePathUnicode(input: string): string {
  return input.normalize("NFC");
}

/** Normalize separators, trim, and NFC a candidate relative path (no validation). */
export function normalizeRelativePath(input: string): string {
  return normalizePathUnicode(
    input.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+/, "").replace(/\/+$/, "").trim(),
  );
}

/** Escape `\`, `%`, and `_` for SQLite LIKE … ESCAPE '\'. */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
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
  const segments = path.split("/");
  for (const seg of segments) {
    if (seg === "." || seg === "..") {
      return { ok: false, reason: "path_traversal" };
    }
  }
  if (segments.slice(0, -1).some((seg) => FORBIDDEN_FOLDER_SEGMENT.test(seg))) {
    return { ok: false, reason: "home_or_system_segment" };
  }
  if (FORBIDDEN_FIRST_SEGMENT.test(segments[0] ?? "")) {
    return { ok: false, reason: "home_or_system_segment" };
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
