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
 * CSV exports remain as a fallback. Missing folders return []; corrupt files are
 * logged and skipped — this never throws.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import {
  type HistoryAdapter,
  type PlayHistoryEvent,
  type SeratoSessionRow,
  parseSeratoSessionBinary,
  seratoRowsToEvents,
} from "../../shared/history";
import { parseSeratoHistoryDatabase } from "../../shared/seratoSession";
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

function listCandidateFiles(root: string): { sessions: string[]; csvs: string[]; database: string | null } {
  const sessions: string[] = [];
  const csvs: string[] = [];
  let database: string | null = null;
  if (!existsSync(root)) return { sessions, csvs, database };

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
      if (lower === "history.database") database = full;
      else if (lower.endsWith(".csv")) csvs.push(full);
      else if (lower.endsWith(".session")) sessions.push(full);
    }
  }
  return { sessions, csvs, database };
}

/**
 * Parse a loose Serato-style CSV.
 * Accepted headers (case-insensitive): file|path|location|filename +
 * start_ms|start|date + end_ms|end|duration|length.
 */
export function parseSeratoHistoryCsv(text: string, sourceFile = "history.csv"): SeratoSessionRow[] {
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
      played: true,
      sessionFile: basename(sourceFile),
      entryIndex: i - 1,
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

/** Re-export shared binary parser under the previous main-process name. */
export { parseSeratoSessionBinary };

/**
 * Prefer Sessions/*.session listed by history.database when present; otherwise
 * every .session under the History tree. Always also reads CSV fallbacks.
 */
export async function readSeratoPlays(opts: {
  driveRoot: string;
  isInternal: boolean;
  homeDir?: string;
}): Promise<PlayHistoryEvent[]> {
  const roots = historyRoots(opts);
  const rows: SeratoSessionRow[] = [];

  for (const root of roots) {
    const { sessions, csvs, database } = listCandidateFiles(root);

    // history.database is optional — used to prefer known session stems + log dates.
    if (database) {
      try {
        const db = parseSeratoHistoryDatabase(readFileSync(database));
        for (const w of db.warnings) console.warn(`[serato-history] ${database}: ${w}`);
        // Index is advisory (session stems + dates); we still scan every .session file.
        void db.sessions;
      } catch (err) {
        console.warn(
          `[serato-history] history.database unreadable`,
          err instanceof Error ? err.message : err,
        );
      }
    }

    for (const file of sessions) {
      try {
        const buf = readFileSync(file);
        const parsed = parseSeratoSessionBinary(buf, basename(file));
        for (const w of parsed.warnings) console.warn(`[serato-history] ${w}`);
        rows.push(...parsed.rows);
      } catch (err) {
        console.warn(
          `[serato-history] skip session ${file}`,
          err instanceof Error ? err.message : err,
        );
      }
    }

    for (const file of csvs) {
      try {
        const text = readFileSync(file, "utf8");
        rows.push(...parseSeratoHistoryCsv(text, basename(file)));
      } catch (err) {
        console.warn(
          `[serato-history] skip csv ${file}`,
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
