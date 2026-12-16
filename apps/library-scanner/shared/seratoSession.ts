/**
 * Serato DJ Pro binary history (.session / history.database) parser.
 *
 * Format (community-documented TLV / chunk structure):
 *   [4-byte ASCII or numeric tag][u32be length][payload]
 *
 * Session files (`History/Sessions/<n>.session`):
 *   vrsn → UTF-16BE version string
 *   oent → adat → field chunks (numeric tag IDs)
 *
 * history.database:
 *   vrsn, ocol…, oses → adat → session index + date
 *
 * Field IDs (robyeates/seratoparser, Holzhaus/serato-tags community docs):
 *   1  row / session id     2  full path (UTF-16BE)
 *   6  title                7  artist
 *   28 start (unix sec)     29 end (unix sec)
 *   31 deck                 41 date string
 *   45 playtime (sec)       50 played flag (0 = skipped)
 *
 * Unknown chunks are skipped. Truncated / corrupt files return whatever
 * was parsed so far and never throw. Strings are UTF-16BE.
 */

export const SERATO_FIELD = {
  ROW: 1,
  FILE_PATH: 2,
  TITLE: 6,
  ARTIST: 7,
  START_SEC: 28,
  END_SEC: 29,
  DECK: 31,
  DATE: 41,
  PLAYTIME_SEC: 45,
  SESSION_ID: 48,
  PLAYED: 50,
} as const;

const CONTAINER_TAGS = new Set(["oent", "adat", "oses", "otrk", "ocol"]);

export type SeratoSessionEntry = {
  /** Absolute path as stored by Serato (may be empty). */
  filePath: string;
  title: string | null;
  artist: string | null;
  /** Unix epoch seconds when playback started, when known. */
  startSec: number | null;
  endSec: number | null;
  /** Seconds the track was actually playing. */
  playtimeSec: number | null;
  deck: number | null;
  /** false = loaded but never played / skipped. null = flag absent. */
  played: boolean | null;
  /** 0-based index of this oent inside the file. */
  entryIndex: number;
};

export type ParseSeratoSessionResult = {
  version: string | null;
  entries: SeratoSessionEntry[];
  /** Human-readable warnings (truncated file, skipped chunks, …). */
  warnings: string[];
};

export type SeratoHistoryDatabaseSession = {
  /** Session file index (e.g. 12 → Sessions/12.session). */
  index: number;
  date: string | null;
};

function decodeUtf16Be(buf: Buffer): string {
  let out = "";
  const even = buf.length - (buf.length % 2);
  for (let i = 0; i + 1 < even; i += 2) {
    const code = buf.readUInt16BE(i);
    if (code === 0) continue;
    out += String.fromCharCode(code);
  }
  return out;
}

function tagToAscii(buf: Buffer, offset: number): string {
  return buf.toString("ascii", offset, offset + 4);
}

/** Interpret a 4-byte tag as a big-endian field id when it looks numeric. */
function tagToFieldId(buf: Buffer, offset: number): number | null {
  const b0 = buf[offset];
  const b1 = buf[offset + 1];
  const b2 = buf[offset + 2];
  // Printable ASCII fourcc (e.g. 'oent') — not a field id.
  if (b0 >= 0x20 && b0 < 0x7f && b1 >= 0x20 && b1 < 0x7f) return null;
  return buf.readUInt32BE(offset);
}

function readUIntPayload(payload: Buffer): number | null {
  if (payload.length >= 4) return payload.readUInt32BE(payload.length === 4 ? 0 : payload.length - 4);
  if (payload.length === 1) return payload.readUInt8(0);
  if (payload.length === 2) return payload.readUInt16BE(0);
  return null;
}

type RawChunk = {
  tag: string;
  fieldId: number | null;
  payload: Buffer;
};

/**
 * Walk TLV chunks from `start` to `end` (exclusive). Stops early on truncation
 * without throwing; pushes a warning when the trailing bytes are incomplete.
 */
function readChunks(
  buf: Buffer,
  start: number,
  end: number,
  warnings: string[],
  depth: number,
): RawChunk[] {
  const out: RawChunk[] = [];
  if (depth > 8) {
    warnings.push("max_nesting_depth");
    return out;
  }
  let offset = start;
  while (offset + 8 <= end) {
    const tag = tagToAscii(buf, offset);
    const len = buf.readUInt32BE(offset + 4);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + len;
    if (payloadEnd > end || payloadEnd > buf.length) {
      warnings.push(`truncated_chunk_at_${offset}`);
      break;
    }
    out.push({
      tag,
      fieldId: tagToFieldId(buf, offset),
      payload: buf.subarray(payloadStart, payloadEnd),
    });
    offset = payloadEnd;
  }
  if (offset < end && offset + 8 > end && end - offset > 0) {
    warnings.push(`trailing_bytes_${end - offset}`);
  }
  return out;
}

function parseAdatFields(adatPayload: Buffer, warnings: string[]): Omit<SeratoSessionEntry, "entryIndex"> {
  const fields = readChunks(adatPayload, 0, adatPayload.length, warnings, 2);
  let filePath = "";
  let title: string | null = null;
  let artist: string | null = null;
  let startSec: number | null = null;
  let endSec: number | null = null;
  let playtimeSec: number | null = null;
  let deck: number | null = null;
  let played: boolean | null = null;

  for (const f of fields) {
    const id = f.fieldId;
    if (id == null) continue;
    switch (id) {
      case SERATO_FIELD.FILE_PATH:
        filePath = decodeUtf16Be(f.payload);
        break;
      case SERATO_FIELD.TITLE:
        title = decodeUtf16Be(f.payload) || null;
        break;
      case SERATO_FIELD.ARTIST:
        artist = decodeUtf16Be(f.payload) || null;
        break;
      case SERATO_FIELD.START_SEC: {
        const n = readUIntPayload(f.payload);
        if (n != null && n > 0) startSec = n;
        break;
      }
      case SERATO_FIELD.END_SEC: {
        const n = readUIntPayload(f.payload);
        if (n != null && n > 0) endSec = n;
        break;
      }
      case SERATO_FIELD.PLAYTIME_SEC: {
        const n = readUIntPayload(f.payload);
        if (n != null && n >= 0) playtimeSec = n;
        break;
      }
      case SERATO_FIELD.DECK: {
        const n = readUIntPayload(f.payload);
        if (n != null) deck = n;
        break;
      }
      case SERATO_FIELD.PLAYED: {
        const n = readUIntPayload(f.payload);
        if (n != null) played = n !== 0;
        break;
      }
      default:
        // Unknown field id — ignore payload.
        break;
    }
  }

  return { filePath, title, artist, startSec, endSec, playtimeSec, deck, played };
}

function extractAdatPayload(oentPayload: Buffer, warnings: string[]): Buffer | null {
  const kids = readChunks(oentPayload, 0, oentPayload.length, warnings, 1);
  for (const k of kids) {
    if (k.tag === "adat") return k.payload;
  }
  // Some files nest adat as the sole payload without re-wrapping; treat whole as adat.
  if (kids.length === 0 && oentPayload.length >= 8) return oentPayload;
  return null;
}

/**
 * Parse a Serato `*.session` buffer into track entries.
 * Never throws — corrupt input yields entries so far + warnings.
 */
export function parseSeratoSessionBuffer(buf: Buffer): ParseSeratoSessionResult {
  const warnings: string[] = [];
  const entries: SeratoSessionEntry[] = [];
  let version: string | null = null;

  if (!buf || buf.length < 8) {
    if (buf?.length) warnings.push("file_too_small");
    return { version, entries, warnings };
  }

  try {
    const top = readChunks(buf, 0, buf.length, warnings, 0);
    let entryIndex = 0;
    for (const chunk of top) {
      if (chunk.tag === "vrsn") {
        version = decodeUtf16Be(chunk.payload) || null;
        continue;
      }
      if (chunk.tag !== "oent") {
        // ocol / unknown top-level — skip
        continue;
      }
      const adat = extractAdatPayload(chunk.payload, warnings);
      if (!adat) continue;
      const fields = parseAdatFields(adat, warnings);
      entries.push({ ...fields, entryIndex });
      entryIndex += 1;
    }
  } catch (err) {
    warnings.push(`parse_error:${err instanceof Error ? err.message : String(err)}`);
  }

  return { version, entries, warnings };
}

/**
 * Parse `history.database` for session index → date mapping.
 * Useful for discovery; callers can still glob `Sessions/*.session`.
 */
export function parseSeratoHistoryDatabase(buf: Buffer): {
  sessions: SeratoHistoryDatabaseSession[];
  warnings: string[];
} {
  const warnings: string[] = [];
  const sessions: SeratoHistoryDatabaseSession[] = [];
  if (!buf || buf.length < 8) return { sessions, warnings };

  try {
    const top = readChunks(buf, 0, buf.length, warnings, 0);
    for (const chunk of top) {
      if (chunk.tag !== "oses") continue;
      const kids = readChunks(chunk.payload, 0, chunk.payload.length, warnings, 1);
      for (const k of kids) {
        if (k.tag !== "adat") continue;
        const fields = readChunks(k.payload, 0, k.payload.length, warnings, 2);
        let index: number | null = null;
        let date: string | null = null;
        for (const f of fields) {
          if (f.fieldId === SERATO_FIELD.ROW) {
            const n = readUIntPayload(f.payload);
            if (n != null) index = n;
          } else if (f.fieldId === 41 || f.tag === "\0\0\0)") {
            // 41 = 0x29 = ')'
            date = decodeUtf16Be(f.payload) || null;
          }
        }
        if (index != null) sessions.push({ index, date });
      }
    }
  } catch (err) {
    warnings.push(`parse_error:${err instanceof Error ? err.message : String(err)}`);
  }
  return { sessions, warnings };
}

/** Build a synthetic TLV chunk (for tests / fixtures). */
export function encodeSeratoChunk(tag: string | number, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  if (typeof tag === "number") {
    header.writeUInt32BE(tag >>> 0, 0);
  } else {
    if (tag.length !== 4) throw new Error(`tag must be 4 chars: ${tag}`);
    header.write(tag, 0, 4, "ascii");
  }
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

export function encodeUtf16Be(text: string): Buffer {
  const buf = Buffer.alloc(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    buf.writeUInt16BE(text.charCodeAt(i), i * 2);
  }
  return buf;
}

export function encodeU32Be(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0, 0);
  return b;
}

/** Minimal helper to build one oent/adat entry for fixtures. */
export function encodeSeratoSessionEntry(fields: {
  filePath?: string;
  title?: string;
  artist?: string;
  startSec?: number;
  endSec?: number;
  playtimeSec?: number;
  deck?: number;
  played?: boolean;
}): Buffer {
  const parts: Buffer[] = [];
  if (fields.filePath != null) {
    parts.push(encodeSeratoChunk(SERATO_FIELD.FILE_PATH, encodeUtf16Be(fields.filePath)));
  }
  if (fields.title != null) {
    parts.push(encodeSeratoChunk(SERATO_FIELD.TITLE, encodeUtf16Be(fields.title)));
  }
  if (fields.artist != null) {
    parts.push(encodeSeratoChunk(SERATO_FIELD.ARTIST, encodeUtf16Be(fields.artist)));
  }
  if (fields.startSec != null) {
    parts.push(encodeSeratoChunk(SERATO_FIELD.START_SEC, encodeU32Be(fields.startSec)));
  }
  if (fields.endSec != null) {
    parts.push(encodeSeratoChunk(SERATO_FIELD.END_SEC, encodeU32Be(fields.endSec)));
  }
  if (fields.playtimeSec != null) {
    parts.push(encodeSeratoChunk(SERATO_FIELD.PLAYTIME_SEC, encodeU32Be(fields.playtimeSec)));
  }
  if (fields.deck != null) {
    parts.push(encodeSeratoChunk(SERATO_FIELD.DECK, encodeU32Be(fields.deck)));
  }
  if (fields.played != null) {
    parts.push(encodeSeratoChunk(SERATO_FIELD.PLAYED, encodeU32Be(fields.played ? 1 : 0)));
  }
  const adat = encodeSeratoChunk("adat", Buffer.concat(parts));
  return encodeSeratoChunk("oent", adat);
}

export function encodeSeratoSessionFile(
  entries: Parameters<typeof encodeSeratoSessionEntry>[0][],
  version = "1.0/Serato ScratchLive Pro Session",
): Buffer {
  const parts: Buffer[] = [encodeSeratoChunk("vrsn", encodeUtf16Be(version))];
  for (const e of entries) parts.push(encodeSeratoSessionEntry(e));
  return Buffer.concat(parts);
}
