/**
 * Serato DJ Pro binary history parser (Sessions/*.session + history.database).
 *
 * Format (community-documented TLV): every chunk is
 *   4-byte tag + 4-byte big-endian length + `length` bytes of payload.
 * Top-level tags are ASCII (`vrsn`, `oent`, `adat`, `oses`, …).
 * Inside `adat`, the "tag" is a 4-byte big-endian field id.
 *
 * Field ids used here (Holzhaus / serato-tools / community parsers):
 *   1  row / session index
 *   2  full file path (UTF-16BE)
 *   6  title (UTF-16BE)
 *   7  artist (UTF-16BE)
 *  28  start time (uint32 seconds since epoch)
 *  29  end time (uint32 seconds since epoch)
 *  31  deck (uint32)
 *  41  session date string (UTF-16BE)
 *  45  playtime duration (uint32 seconds)
 *  50  played flag (uint8/uint32; 0 = loaded but not played)
 *  53  alternate start timestamp (uint32 seconds; some writers)
 *
 * Unknown chunks/fields are skipped. Truncated or corrupt files return
 * whatever was parsed so far and never throw.
 */

export const SERATO_FIELD = {
  INDEX: 1,
  FILE_PATH: 2,
  TITLE: 6,
  ARTIST: 7,
  START_TIME: 28,
  END_TIME: 29,
  DECK: 31,
  SESSION_DATE: 41,
  PLAY_TIME: 45,
  PLAYED: 50,
  START_TIME_ALT: 53,
} as const;

export type SeratoSessionEntry = {
  /** Absolute or volume path as stored by Serato. */
  filePath: string;
  title: string | null;
  artist: string | null;
  /** Epoch ms when the play started, when known. */
  startMs: number | null;
  /** Epoch ms when the play ended, when known. */
  endMs: number | null;
  /** Play duration in seconds (field 45), when present. */
  playtimeSec: number | null;
  deck: number | null;
  /** false when Serato marked the row as not played / skipped. */
  played: boolean;
  /** 0-based index of this `oent` inside the session file. */
  entryIndex: number;
};

export type ParseSeratoSessionResult = {
  version: string | null;
  entries: SeratoSessionEntry[];
  /** Soft errors (truncated chunk, bad length, …) — never fatal. */
  warnings: string[];
};

export type SeratoHistorySessionIndex = {
  /** Numeric session file stem, e.g. 12 → Sessions/12.session */
  sessionIndex: number;
  date: string | null;
};

function tagToAscii(buf: Buffer, offset: number): string {
  return buf.toString("ascii", offset, offset + 4);
}

function fieldIdAt(buf: Buffer, offset: number): number {
  return buf.readUInt32BE(offset);
}

/** Decode Serato UTF-16BE text; strips trailing NULs and odd trailing bytes. */
export function decodeUtf16BE(buf: Buffer, offset = 0, length = buf.length - offset): string {
  if (length <= 0) return "";
  const end = Math.min(buf.length, offset + length);
  const evenLen = (end - offset) & ~1;
  if (evenLen <= 0) return "";
  const swapped = Buffer.alloc(evenLen);
  for (let i = 0; i < evenLen; i += 2) {
    swapped[i] = buf[offset + i + 1]!;
    swapped[i + 1] = buf[offset + i]!;
  }
  return swapped.toString("utf16le").replace(/\0+$/g, "").replace(/\0/g, "");
}

function readUintBE(buf: Buffer, offset: number, length: number): number | null {
  if (offset + length > buf.length) return null;
  if (length === 1) return buf.readUInt8(offset);
  if (length === 2) return buf.readUInt16BE(offset);
  if (length === 4) return buf.readUInt32BE(offset);
  if (length >= 4) return buf.readUInt32BE(offset + length - 4);
  return null;
}

type RawChunk = {
  tagAscii: string;
  fieldId: number;
  dataOffset: number;
  dataLength: number;
  nextOffset: number;
};

/**
 * Read one TLV chunk. Returns null when the header is incomplete or the
 * declared length would run past the buffer (caller should stop).
 */
function readChunk(buf: Buffer, offset: number, end: number): RawChunk | null {
  if (offset + 8 > end || offset + 8 > buf.length) return null;
  const dataLength = buf.readUInt32BE(offset + 4);
  if (dataLength < 0 || offset + 8 + dataLength > end || offset + 8 + dataLength > buf.length) {
    return null;
  }
  return {
    tagAscii: tagToAscii(buf, offset),
    fieldId: fieldIdAt(buf, offset),
    dataOffset: offset + 8,
    dataLength,
    nextOffset: offset + 8 + dataLength,
  };
}

function parseAdatFields(
  buf: Buffer,
  start: number,
  end: number,
  warnings: string[],
): Omit<SeratoSessionEntry, "entryIndex"> {
  let filePath = "";
  let title: string | null = null;
  let artist: string | null = null;
  let startMs: number | null = null;
  let endMs: number | null = null;
  let playtimeSec: number | null = null;
  let deck: number | null = null;
  let played = true; // missing flag → treat as played (older writers)

  let cursor = start;
  while (cursor < end) {
    const chunk = readChunk(buf, cursor, end);
    if (!chunk) {
      if (cursor < end) warnings.push(`adat truncated at offset ${cursor}`);
      break;
    }
    const { fieldId, dataOffset, dataLength } = chunk;
    switch (fieldId) {
      case SERATO_FIELD.FILE_PATH:
        filePath = decodeUtf16BE(buf, dataOffset, dataLength);
        break;
      case SERATO_FIELD.TITLE:
        title = decodeUtf16BE(buf, dataOffset, dataLength) || null;
        break;
      case SERATO_FIELD.ARTIST:
        artist = decodeUtf16BE(buf, dataOffset, dataLength) || null;
        break;
      case SERATO_FIELD.START_TIME:
      case SERATO_FIELD.START_TIME_ALT: {
        const sec = readUintBE(buf, dataOffset, dataLength);
        if (sec != null && sec > 0) startMs = sec * 1000;
        break;
      }
      case SERATO_FIELD.END_TIME: {
        const sec = readUintBE(buf, dataOffset, dataLength);
        if (sec != null && sec > 0) endMs = sec * 1000;
        break;
      }
      case SERATO_FIELD.PLAY_TIME: {
        const sec = readUintBE(buf, dataOffset, dataLength);
        if (sec != null && sec >= 0) playtimeSec = sec;
        break;
      }
      case SERATO_FIELD.DECK: {
        const d = readUintBE(buf, dataOffset, dataLength);
        if (d != null) deck = d;
        break;
      }
      case SERATO_FIELD.PLAYED: {
        const flag = readUintBE(buf, dataOffset, dataLength);
        if (flag != null) played = flag !== 0;
        break;
      }
      default:
        // Unknown field — skip.
        break;
    }
    cursor = chunk.nextOffset;
  }

  return { filePath, title, artist, startMs, endMs, playtimeSec, deck, played };
}

function parseOent(
  buf: Buffer,
  start: number,
  end: number,
  entryIndex: number,
  warnings: string[],
): SeratoSessionEntry | null {
  let cursor = start;
  while (cursor < end) {
    const chunk = readChunk(buf, cursor, end);
    if (!chunk) {
      if (cursor < end) warnings.push(`oent truncated at offset ${cursor}`);
      break;
    }
    if (chunk.tagAscii === "adat") {
      const fields = parseAdatFields(buf, chunk.dataOffset, chunk.nextOffset, warnings);
      return { ...fields, entryIndex };
    }
    cursor = chunk.nextOffset;
  }
  return null;
}

/** Parse a Sessions/*.session buffer into play rows. Never throws. */
export function parseSeratoSessionBuffer(buf: Buffer): ParseSeratoSessionResult {
  const warnings: string[] = [];
  const entries: SeratoSessionEntry[] = [];
  let version: string | null = null;
  let entryIndex = 0;

  if (!buf || buf.length < 8) {
    return { version, entries, warnings: buf?.length ? ["session too small"] : [] };
  }

  let cursor = 0;
  while (cursor < buf.length) {
    const chunk = readChunk(buf, cursor, buf.length);
    if (!chunk) {
      if (cursor < buf.length) warnings.push(`session truncated at offset ${cursor}`);
      break;
    }
    if (chunk.tagAscii === "vrsn") {
      version = decodeUtf16BE(buf, chunk.dataOffset, chunk.dataLength) || null;
    } else if (chunk.tagAscii === "oent") {
      const entry = parseOent(buf, chunk.dataOffset, chunk.nextOffset, entryIndex, warnings);
      entryIndex += 1;
      if (entry) entries.push(entry);
    }
    // Skip unknown top-level chunks (oren, etc.)
    cursor = chunk.nextOffset;
  }

  return { version, entries, warnings };
}

/** Parse history.database for session index → date map. Never throws. */
export function parseSeratoHistoryDatabase(buf: Buffer): {
  sessions: SeratoHistorySessionIndex[];
  warnings: string[];
} {
  const warnings: string[] = [];
  const sessions: SeratoHistorySessionIndex[] = [];
  if (!buf || buf.length < 8) return { sessions, warnings };

  let cursor = 0;
  while (cursor < buf.length) {
    const chunk = readChunk(buf, cursor, buf.length);
    if (!chunk) {
      if (cursor < buf.length) warnings.push(`history.database truncated at offset ${cursor}`);
      break;
    }
    if (chunk.tagAscii === "oses") {
      let inner = chunk.dataOffset;
      while (inner < chunk.nextOffset) {
        const sub = readChunk(buf, inner, chunk.nextOffset);
        if (!sub) break;
        if (sub.tagAscii === "adat") {
          let sessionIndex: number | null = null;
          let date: string | null = null;
          let fieldCursor = sub.dataOffset;
          while (fieldCursor < sub.nextOffset) {
            const field = readChunk(buf, fieldCursor, sub.nextOffset);
            if (!field) break;
            if (field.fieldId === SERATO_FIELD.INDEX) {
              sessionIndex = readUintBE(buf, field.dataOffset, field.dataLength);
            } else if (field.fieldId === SERATO_FIELD.SESSION_DATE) {
              date = decodeUtf16BE(buf, field.dataOffset, field.dataLength) || null;
            }
            fieldCursor = field.nextOffset;
          }
          if (sessionIndex != null && sessionIndex >= 0) {
            sessions.push({ sessionIndex, date });
          }
        }
        inner = sub.nextOffset;
      }
    }
    cursor = chunk.nextOffset;
  }

  return { sessions, warnings };
}

/** Effective play duration in seconds, or null when unknown / not a real play. */
export function entryDurationSec(entry: SeratoSessionEntry): number | null {
  if (!entry.played) return null;
  if (entry.playtimeSec != null && entry.playtimeSec > 0) return entry.playtimeSec;
  if (entry.startMs != null && entry.endMs != null && entry.endMs > entry.startMs) {
    return Math.round((entry.endMs - entry.startMs) / 1000);
  }
  return null;
}

/** Stable client-side dedupe key for a session entry. */
export function seratoEntryDedupeKey(sessionFile: string, entryIndex: number): string {
  const base = sessionFile.replace(/\\/g, "/").split("/").pop() || sessionFile;
  return `serato:${base}:${entryIndex}`;
}

// ─── Test / fixture helpers (byte-accurate writers) ─────────────────────────

function u32be(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0, 0);
  return b;
}

function asciiTag(tag: string): Buffer {
  if (tag.length !== 4) throw new Error(`tag must be 4 chars: ${tag}`);
  return Buffer.from(tag, "ascii");
}

export function encodeUtf16BE(text: string, nullTerminate = true): Buffer {
  const chars = nullTerminate ? text + "\0" : text;
  const out = Buffer.alloc(chars.length * 2);
  for (let i = 0; i < chars.length; i++) out.writeUInt16BE(chars.charCodeAt(i), i * 2);
  return out;
}

export function tlvAscii(tag: string, payload: Buffer): Buffer {
  return Buffer.concat([asciiTag(tag), u32be(payload.length), payload]);
}

export function tlvField(fieldId: number, payload: Buffer): Buffer {
  return Buffer.concat([u32be(fieldId), u32be(payload.length), payload]);
}

export type BuildSessionEntryInput = {
  filePath: string;
  title?: string;
  artist?: string;
  /** Epoch seconds. */
  startSec?: number;
  endSec?: number;
  playtimeSec?: number;
  deck?: number;
  /** Default true. Set false for loaded-but-not-played rows. */
  played?: boolean;
};

export function buildAdatPayload(entry: BuildSessionEntryInput): Buffer {
  const parts: Buffer[] = [];
  parts.push(tlvField(SERATO_FIELD.FILE_PATH, encodeUtf16BE(entry.filePath)));
  if (entry.title != null) parts.push(tlvField(SERATO_FIELD.TITLE, encodeUtf16BE(entry.title)));
  if (entry.artist != null) parts.push(tlvField(SERATO_FIELD.ARTIST, encodeUtf16BE(entry.artist)));
  if (entry.startSec != null) parts.push(tlvField(SERATO_FIELD.START_TIME, u32be(entry.startSec)));
  if (entry.endSec != null) parts.push(tlvField(SERATO_FIELD.END_TIME, u32be(entry.endSec)));
  if (entry.playtimeSec != null) parts.push(tlvField(SERATO_FIELD.PLAY_TIME, u32be(entry.playtimeSec)));
  if (entry.deck != null) parts.push(tlvField(SERATO_FIELD.DECK, u32be(entry.deck)));
  if (entry.played != null) {
    const flag = Buffer.alloc(1);
    flag.writeUInt8(entry.played ? 1 : 0, 0);
    parts.push(tlvField(SERATO_FIELD.PLAYED, flag));
  }
  return Buffer.concat(parts);
}

/** Build a minimal valid .session file from entries (for unit tests). */
export function buildSeratoSessionFile(
  entries: BuildSessionEntryInput[],
  version = "1.0/Serato ScratchLive Interactive/History",
): Buffer {
  const parts: Buffer[] = [tlvAscii("vrsn", encodeUtf16BE(version))];
  for (const entry of entries) {
    const adat = tlvAscii("adat", buildAdatPayload(entry));
    parts.push(tlvAscii("oent", adat));
  }
  return Buffer.concat(parts);
}
