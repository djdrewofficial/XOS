/* In-memory stand-in for the subset of the supabase-js query builder the
   library server code uses. Test-only: lets node:test drive the real ingest /
   pairing / prep functions against stateful tables with unique constraints and
   PostgREST's max-rows cap, instead of asserting on mocked call shapes. */

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;
type Result = { data: unknown; error: { message: string; code?: string } | null; count?: number | null };

export type MemoryDb = {
  tables: Record<string, Row[]>;
  unique: Record<string, string[][]>;
  maxRows: number;
  log: { table: string; op: string }[];
};

function likeToRegExp(pattern: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "\\" && i + 1 < pattern.length) {
      out += pattern[i + 1]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      i++;
    } else if (ch === "%") out += ".*";
    else if (ch === "_") out += ".";
    else out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`, "s");
}

class Query implements PromiseLike<Result> {
  private op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  private filters: Filter[] = [];
  private orders: { col: string; asc: boolean }[] = [];
  private rangeFrom: number | null = null;
  private rangeTo: number | null = null;
  private limitN: number | null = null;
  private payload: Row[] = [];
  private patch: Row = {};
  private upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {};
  private returning = false;
  private mode: "many" | "single" | "maybe" = "many";
  private db: MemoryDb;
  private table: string;

  constructor(db: MemoryDb, table: string) {
    this.db = db;
    this.table = table;
  }

  select(_cols?: string) {
    if (this.op === "select") return this;
    this.returning = true;
    return this;
  }
  insert(rows: Row | Row[]) {
    this.op = "insert";
    this.payload = Array.isArray(rows) ? rows : [rows];
    return this;
  }
  upsert(rows: Row | Row[], opts: { onConflict?: string; ignoreDuplicates?: boolean } = {}) {
    this.op = "upsert";
    this.payload = Array.isArray(rows) ? rows : [rows];
    this.upsertOpts = opts;
    return this;
  }
  update(patch: Row) {
    this.op = "update";
    this.patch = patch;
    return this;
  }
  delete() {
    this.op = "delete";
    return this;
  }
  eq(col: string, v: unknown) {
    this.filters.push((r) => r[col] === v);
    return this;
  }
  neq(col: string, v: unknown) {
    this.filters.push((r) => r[col] !== v);
    return this;
  }
  in(col: string, vals: unknown[]) {
    const set = new Set(vals);
    this.filters.push((r) => set.has(r[col]));
    return this;
  }
  is(col: string, v: null | boolean) {
    this.filters.push((r) => (v === null ? r[col] == null : r[col] === v));
    return this;
  }
  gt(col: string, v: string | number) {
    this.filters.push((r) => r[col] != null && (r[col] as string | number) > v);
    return this;
  }
  lt(col: string, v: string | number) {
    this.filters.push((r) => r[col] != null && (r[col] as string | number) < v);
    return this;
  }
  like(col: string, pattern: string) {
    const re = likeToRegExp(pattern);
    this.filters.push((r) => typeof r[col] === "string" && re.test(r[col] as string));
    return this;
  }
  order(col: string, opts: { ascending?: boolean } = {}) {
    this.orders.push({ col, asc: opts.ascending !== false });
    return this;
  }
  range(from: number, to: number) {
    this.rangeFrom = from;
    this.rangeTo = to;
    return this;
  }
  limit(n: number) {
    this.limitN = n;
    return this;
  }
  single() {
    this.mode = "single";
    return this;
  }
  maybeSingle() {
    this.mode = "maybe";
    return this;
  }

  then<T1 = Result, T2 = never>(
    onfulfilled?: ((value: Result) => T1 | PromiseLike<T1>) | null,
    onrejected?: ((reason: unknown) => T2 | PromiseLike<T2>) | null,
  ): PromiseLike<T1 | T2> {
    // Yield first so concurrent callers interleave like real network requests.
    return Promise.resolve()
      .then(() => this.execute())
      .then(onfulfilled, onrejected);
  }

  private rows(): Row[] {
    return (this.db.tables[this.table] ??= []);
  }

  private matches(row: Row): boolean {
    return this.filters.every((f) => f(row));
  }

  private conflictFor(row: Row, cols: string[][], except?: Row): Row | undefined {
    for (const key of cols) {
      const hit = this.rows().find(
        (r) => r !== except && key.every((c) => r[c] != null && r[c] === row[c]),
      );
      if (hit) return hit;
    }
    return undefined;
  }

  private shape(rows: Row[]): Result {
    const copies = rows.map((r) => ({ ...r }));
    if (this.mode === "single") {
      if (copies.length !== 1) return { data: null, error: { message: `expected 1 row, got ${copies.length}` } };
      return { data: copies[0], error: null };
    }
    if (this.mode === "maybe") {
      if (copies.length > 1) return { data: null, error: { message: "multiple rows" } };
      return { data: copies[0] ?? null, error: null };
    }
    return { data: copies, error: null };
  }

  private execute(): Result {
    this.db.log.push({ table: this.table, op: this.op });
    const uniques = [["id"], ...(this.db.unique[this.table] ?? [])];
    const now = new Date().toISOString();

    if (this.op === "select") {
      let out = this.rows().filter((r) => this.matches(r));
      for (const o of [...this.orders].reverse()) {
        out = [...out].sort((a, b) => {
          const av = a[o.col] as string | number;
          const bv = b[o.col] as string | number;
          if (av === bv) return 0;
          if (av == null) return 1;
          if (bv == null) return -1;
          return (av < bv ? -1 : 1) * (o.asc ? 1 : -1);
        });
      }
      if (this.rangeFrom != null) out = out.slice(this.rangeFrom, (this.rangeTo ?? out.length) + 1);
      if (this.limitN != null) out = out.slice(0, this.limitN);
      out = out.slice(0, this.db.maxRows);
      return this.shape(out);
    }

    if (this.op === "insert") {
      const added: Row[] = [];
      for (const raw of this.payload) {
        const row: Row = { id: randomUUID(), created_at: now, ...raw };
        if (this.conflictFor(row, uniques) || added.some((a) => uniques.some((k) => k.every((c) => a[c] === row[c])))) {
          return { data: null, error: { message: "duplicate key value violates unique constraint", code: "23505" } };
        }
        added.push(row);
      }
      this.rows().push(...added);
      return this.returning ? this.shape(added) : { data: null, error: null };
    }

    if (this.op === "upsert") {
      const keyCols = this.upsertOpts.onConflict?.split(",").map((s) => s.trim()) ?? ["id"];
      const touched: Row[] = [];
      for (const raw of this.payload) {
        const existing = this.rows().find((r) => keyCols.every((c) => r[c] === raw[c]));
        if (existing) {
          if (this.upsertOpts.ignoreDuplicates) continue;
          Object.assign(existing, raw);
          touched.push(existing);
        } else {
          const row: Row = { id: randomUUID(), created_at: now, ...raw };
          if (this.conflictFor(row, uniques)) {
            return { data: null, error: { message: "duplicate key value violates unique constraint", code: "23505" } };
          }
          this.rows().push(row);
          touched.push(row);
        }
      }
      return this.returning ? this.shape(touched) : { data: null, error: null };
    }

    if (this.op === "update") {
      const hit = this.rows().filter((r) => this.matches(r));
      for (const r of hit) Object.assign(r, this.patch);
      return this.returning ? this.shape(hit) : { data: null, error: null };
    }

    const keep = this.rows().filter((r) => !this.matches(r));
    const removed = this.rows().filter((r) => this.matches(r));
    this.db.tables[this.table] = keep;
    return this.returning ? this.shape(removed) : { data: null, error: null };
  }
}

export const LIBRARY_UNIQUE_KEYS: Record<string, string[][]> = {
  dj_library_device_tokens: [["token_hash"]],
  dj_library_pairing_codes: [["code_hash"]],
  dj_library_drives: [["device_id", "volume_identity_hash"]],
  dj_library_folders: [["drive_id", "relative_path"]],
  dj_library_tracks: [["drive_id", "relative_path"]],
  dj_library_play_history: [["track_id", "source_app", "played_at"]],
  dj_library_ingest_batches: [["device_id", "idempotency_key"]],
  dj_prep_runs: [["event_id", "employee_id", "device_id"]],
  dj_prep_matches: [["prep_run_id", "planning_song_id", "track_id"]],
  dj_prep_selections: [["prep_run_id", "planning_song_id"]],
};

export function createMemorySupabase(
  tables: Record<string, Row[]> = {},
  opts: { maxRows?: number; unique?: Record<string, string[][]> } = {},
): { client: SupabaseClient; db: MemoryDb } {
  const db: MemoryDb = {
    tables: Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.map((r) => ({ ...r }))])),
    unique: opts.unique ?? LIBRARY_UNIQUE_KEYS,
    maxRows: opts.maxRows ?? 1000,
    log: [],
  };
  const client = { from: (table: string) => new Query(db, table) } as unknown as SupabaseClient;
  return { client, db };
}
