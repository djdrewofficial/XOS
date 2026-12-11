/** Serato Scratch Live / Serato DJ .crate binary encoder.
 *
 * Format (big-endian lengths):
 *   'vrsn' + u32be(byteLength) + UTF-16BE version string
 *   repeated:
 *     'otrk' + u32be(innerLength) +
 *       'ptrk' + u32be(pathBytes) + UTF-16BE path (drive-relative)
 *
 * Paths are relative to the drive root (no leading slash). The desktop app
 * writes the file under `_Serato_/Subcrates` on that drive.
 */

export const SERATO_CRATE_VERSION = "1.0/Serato ScratchLive Crate";

function encodeUtf16Be(text: string): Buffer {
  const buf = Buffer.alloc(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    buf.writeUInt16BE(text.charCodeAt(i), i * 2);
  }
  return buf;
}

function chunk(tag: string, payload: Buffer): Buffer {
  if (tag.length !== 4) throw new Error(`crate tag must be 4 chars: ${tag}`);
  const header = Buffer.alloc(8);
  header.write(tag, 0, 4, "ascii");
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

/** Normalize a drive-relative path for Serato (forward slashes, no leading /). */
export function cratePath(relativePath: string): string {
  return relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
}

export function encodeSeratoCrate(relativePaths: string[]): Buffer {
  const parts: Buffer[] = [];
  parts.push(chunk("vrsn", encodeUtf16Be(SERATO_CRATE_VERSION)));
  for (const raw of relativePaths) {
    const path = cratePath(raw);
    if (!path) continue;
    const ptrk = chunk("ptrk", encodeUtf16Be(path));
    parts.push(chunk("otrk", ptrk));
  }
  return Buffer.concat(parts);
}

export type DecodedCrate = {
  version: string;
  paths: string[];
};

function readChunk(
  buf: Buffer,
  offset: number,
): { tag: string; payload: Buffer; next: number } | null {
  if (offset + 8 > buf.length) return null;
  const tag = buf.toString("ascii", offset, offset + 4);
  const len = buf.readUInt32BE(offset + 4);
  const start = offset + 8;
  const end = start + len;
  if (end > buf.length) throw new Error("truncated crate chunk");
  return { tag, payload: buf.subarray(start, end), next: end };
}

function decodeUtf16Be(buf: Buffer): string {
  let out = "";
  for (let i = 0; i + 1 < buf.length; i += 2) {
    out += String.fromCharCode(buf.readUInt16BE(i));
  }
  return out;
}

export function decodeSeratoCrate(buf: Buffer): DecodedCrate {
  let offset = 0;
  let version = "";
  const paths: string[] = [];
  while (offset < buf.length) {
    const outer = readChunk(buf, offset);
    if (!outer) break;
    offset = outer.next;
    if (outer.tag === "vrsn") {
      version = decodeUtf16Be(outer.payload);
      continue;
    }
    if (outer.tag === "otrk") {
      let inner = 0;
      while (inner < outer.payload.length) {
        const sub = readChunk(outer.payload, inner);
        if (!sub) break;
        inner = sub.next;
        if (sub.tag === "ptrk") paths.push(decodeUtf16Be(sub.payload));
      }
    }
  }
  return { version, paths };
}

/** Where to write a crate for a given drive. */
export function seratoSubcratesDir(opts: {
  isInternal: boolean;
  driveRoot: string;
  homeDir?: string;
}): string {
  if (opts.isInternal) {
    const home = opts.homeDir ?? "";
    return `${home.replace(/\/$/, "")}/Music/_Serato_/Subcrates`;
  }
  return `${opts.driveRoot.replace(/\/$/, "")}/_Serato_/Subcrates`;
}
