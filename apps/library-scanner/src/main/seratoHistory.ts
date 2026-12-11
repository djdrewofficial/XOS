/**
 * Serato play-history adapter (real parser stub).
 *
 * Path assumptions (macOS):
 *   Internal drive:
 *     ~/Music/_Serato_/History/*.session
 *     ~/Music/_Serato_/History/Sessions/*.session
 *     Optional CSV export drop: ~/Music/_Serato_/History/*.csv
 *   External drive mounted at /Volumes/<Label>:
 *     /Volumes/<Label>/_Serato_/History/...
 *
 * Serato `.session` files are a proprietary binary format. This stub:
 *   1. Locates the History folders above.
 *   2. Parses any UTF-8 CSV exports that look like Serato history
 *      (columns: file / path / location + start/end or date + duration).
 *   3. Returns [] when nothing usable is found (never throws).
 *
 * Rows are converted via shared seratoRowsToEvents → filterLongPlays.
 * Other DJ apps use the stub adapters already exported from shared/history.ts.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type HistoryAdapter,
  type PlayHistoryEvent,
  type SeratoSessionRow,
  seratoRowsToEvents,
} from "../../shared/history";
import { toDriveRelativePath } from "./drive";

function historyRoots(opts: {
  driveRoot: string;
  isInternal: boolean;
  homeDir?: string;
}): string[] {
  const home = opts.homeDir ?? homedir();
  if (opts.isInternal) {
    return [join(home, "Music", "_Serato_", "History")];
  }
  return [join(opts.driveRoot, "_Serato_", "History")];
}

function listCandidateFiles(root: string): string[] {
  if (!existsSync(root)) return [];
  const out: string[] = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (name.startsWith("._") || name.startsWith(".")) continue;
      const full = join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        // Only descend one known subfolder pattern
        if (/^sessions$/i.test(name) || name === "History") stack.push(full);
        continue;
      }
      const lower = name.toLowerCase();
      if (lower.endsWith(".csv") || lower.endsWith(".session")) out.push(full);
    }
  }
  return out;
}

/**
 * Parse a loose Serato-style CSV.
 * Accepted headers (case-insensitive): file|path|location|filename +
 * start_ms|start|date + end_ms|end|duration|length.
 */
export function parseSeratoHistoryCsv(text: string): SeratoSessionRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const header = lines[0].split(",").map((h) => h.trim().replace(/^"|"$/g, "").toLowerCase());
  const idx = (names: string[]) => header.findIndex((h) => names.includes(h));
  const pathIdx = idx(["file", "path", "location", "filename", "track path"]);
  const startIdx = idx(["start_ms", "start", "date", "started", "play start"]);
  const endIdx = idx(["end_ms", "end", "ended", "play end"]);
  const durIdx = idx(["duration", "duration_sec", "length", "playtime"]);
  if (pathIdx < 0 || startIdx < 0) return [];

  const rows: SeratoSessionRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    const filePath = (cols[pathIdx] ?? "").trim();
    if (!filePath) continue;
    const startMs = parseTimeToMs(cols[startIdx] ?? "");
    if (startMs == null) continue;
    let endMs: number | null = null;
    if (endIdx >= 0) endMs = parseTimeToMs(cols[endIdx] ?? "");
    if (endMs == null && durIdx >= 0) {
      const durSec = Number(cols[durIdx]);
      if (Number.isFinite(durSec) && durSec > 0) endMs = startMs + Math.round(durSec * 1000);
    }
    if (endMs == null || endMs <= startMs) continue;
    rows.push({ filePath, startMs, endMs });
  }
  return rows;
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === "," && !inQuotes) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim().replace(/^"|"$/g, ""));
}

function parseTimeToMs(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    // Heuristic: 13+ digits → ms, 10 digits → sec
    if (n > 1e12) return n;
    if (n > 1e9) return n * 1000;
    return n;
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

/** Binary .session files are not fully decoded yet — reserved for a later pass. */
export function parseSeratoSessionBinary(buf: Buffer): SeratoSessionRow[] {
  void buf;
  return [];
}

export async function readSeratoPlays(opts: {
  driveRoot: string;
  isInternal: boolean;
  homeDir?: string;
}): Promise<PlayHistoryEvent[]> {
  const roots = historyRoots(opts);
  const rows: SeratoSessionRow[] = [];
  for (const root of roots) {
    for (const file of listCandidateFiles(root)) {
      try {
        if (file.toLowerCase().endsWith(".csv")) {
          const text = readFileSync(file, "utf8");
          rows.push(...parseSeratoHistoryCsv(text));
        } else if (file.toLowerCase().endsWith(".session")) {
          const buf = readFileSync(file);
          rows.push(...parseSeratoSessionBinary(buf));
        }
      } catch {
        /* skip unreadable */
      }
    }
  }

  const toRel = (absoluteOrDrivePath: string): string | null =>
    toDriveRelativePath(absoluteOrDrivePath, opts.driveRoot);

  return seratoRowsToEvents(rows, toRel);
}

export const SERATO_ADAPTER: HistoryAdapter = {
  id: "serato",
  label: "Serato DJ",
  readPlays: readSeratoPlays,
};
