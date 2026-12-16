/**
 * Serato play-history adapter.
 *
 * Path assumptions (macOS):
 *   Internal drive:
 *     ~/Music/_Serato_/History/Sessions/*.session
 *     ~/Music/_Serato_/History/*.session
 *     ~/Music/_Serato_/History/history.database (optional index)
 *     Optional CSV export drop: ~/Music/_Serato_/History/*.csv
 *   External drive mounted at /Volumes/<Label>:
 *     /Volumes/<Label>/_Serato_/History/...
 *
 * Binary `.session` files use the community TLV format (see shared/seratoSession.ts).
 * CSV exports remain a fallback. Missing folders / corrupt files return [] (never throw).
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import {
  type HistoryAdapter,
  type PlayHistoryEvent,
  type SeratoSessionRow,
  seratoRowsToEvents,
} from "../../shared/history";
import {
  parseSeratoHistoryDatabase,
  parseSeratoSessionBuffer,
} from "../../shared/seratoSession";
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

function listCandidateFiles(root: string): { sessions: string[]; csvs: string[]; historyDb: string | null } {
  const sessions: string[] = [];
  const csvs: string[] = [];
  let historyDb: string | null = null;
  if (!existsSync(root)) return { sessions, csvs, historyDb };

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
        if (/^sessions$/i.test(name) || name === "History") stack.push(full);
        continue;
      }
      const lower = name.toLowerCase();
      if (lower === "history.database") {
        historyDb = full;
        continue;
      }
      if (lower.endsWith(".csv")) csvs.push(full);
      else if (lower.endsWith(".session")) sessions.push(full);
    }
  }
  return { sessions, csvs, historyDb };
}

/**
 * Parse a loose Serato-style CSV.
 * Accepted headers (case-insensitive): file|path|location|filename +
 * start_ms|start|date + end_ms|end|duration|length.
 */
export function parseSeratoHistoryCsv(
  text: string,
  sessionFile = "export.csv",
): SeratoSessionRow[] {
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
    rows.push({
      filePath,
      startMs,
      endMs,
      sessionFile,
      entryIndex: i - 1,
      played: true,
    });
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

/**
 * Decode a Serato binary `.session` file into session rows.
 * Unplayed / skipped entries (played=0) are kept with played:false so the
 * caller can drop them; corrupt buffers yield [] + console warning.
 */
export function parseSeratoSessionBinary(
  buf: Buffer,
  sessionFile = "unknown.session",
): SeratoSessionRow[] {
  const parsed = parseSeratoSessionBuffer(buf);
  if (parsed.warnings.length) {
    console.warn(
      `[serato-history] ${sessionFile}: ${parsed.warnings.slice(0, 5).join("; ")}` +
        (parsed.warnings.length > 5 ? ` (+${parsed.warnings.length - 5} more)` : ""),
    );
  }
  const rows: SeratoSessionRow[] = [];
  for (const e of parsed.entries) {
    if (!e.filePath) continue;
    let startMs: number | null = e.startSec != null ? e.startSec * 1000 : null;
    let endMs: number | null = e.endSec != null ? e.endSec * 1000 : null;
    const playtime = e.playtimeSec;

    if (startMs == null && endMs != null && playtime != null && playtime > 0) {
      startMs = endMs - playtime * 1000;
    }
    if (endMs == null && startMs != null && playtime != null && playtime > 0) {
      endMs = startMs + playtime * 1000;
    }
    if (startMs == null || endMs == null || endMs <= startMs) continue;

    rows.push({
      filePath: e.filePath,
      startMs,
      endMs,
      sessionFile,
      entryIndex: e.entryIndex,
      played: e.played,
    });
  }
  return rows;
}

export async function readSeratoPlays(opts: {
  driveRoot: string;
  isInternal: boolean;
  homeDir?: string;
}): Promise<PlayHistoryEvent[]> {
  const roots = historyRoots(opts);
  const rows: SeratoSessionRow[] = [];

  for (const root of roots) {
    const { sessions, csvs, historyDb } = listCandidateFiles(root);

    // Optional: read history.database so we log how many sessions Serato knows about.
    if (historyDb) {
      try {
        const db = parseSeratoHistoryDatabase(readFileSync(historyDb));
        if (db.warnings.length) {
          console.warn(`[serato-history] history.database: ${db.warnings.join("; ")}`);
        }
        // Discovery only — we still parse every .session on disk (covers orphans).
        void db.sessions;
      } catch (err) {
        console.warn(
          "[serato-history] history.database unreadable",
          err instanceof Error ? err.message : err,
        );
      }
    }

    for (const file of sessions) {
      try {
        const buf = readFileSync(file);
        rows.push(...parseSeratoSessionBinary(buf, basename(file)));
      } catch (err) {
        console.warn(
          `[serato-history] skip ${basename(file)}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }

    // CSV fallback (manual exports)
    for (const file of csvs) {
      try {
        const text = readFileSync(file, "utf8");
        rows.push(...parseSeratoHistoryCsv(text, basename(file)));
      } catch (err) {
        console.warn(
          `[serato-history] skip csv ${basename(file)}:`,
          err instanceof Error ? err.message : err,
        );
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
