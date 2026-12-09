/* Test-only helper: replays every file in supabase/migrations (in filename
   order) into PGlite — a real Postgres compiled to WASM, running in-process —
   on top of supabase/tests/pglite_supabase_stub.sql. RLS tests then switch to
   the `authenticated` role with a chosen auth.uid() to exercise policies the
   way PostgREST does.

   Not imported by the app. Kept out of the `*.test.ts` glob on purpose. */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const migrationsDir = join(root, "supabase/migrations");

/** Down/rollback scripts live in the folder but are never part of the forward chain. */
export function forwardMigrationFiles(): string[] {
  return readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql") && !/_down\.sql$/.test(f))
    .sort();
}

/** pg_cron / pg_net are not available in PGlite; the stub provides their schemas. */
function stripUnavailableExtensions(sql: string): string {
  return sql.replace(/create\s+extension[^;]*\b(pg_cron|pg_net)\b[^;]*;/gi, "");
}

export type ReplayOptions = {
  /** Stop after this file (inclusive), e.g. "00255" to replay the schema as it was before 00256. */
  through?: string;
};

export async function replayMigrations(opts: ReplayOptions = {}): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(readFileSync(join(root, "supabase/tests/pglite_supabase_stub.sql"), "utf8"));
  for (const file of forwardMigrationFiles()) {
    if (opts.through && file.slice(0, opts.through.length) > opts.through) break;
    const sql = stripUnavailableExtensions(readFileSync(join(migrationsDir, file), "utf8"));
    try {
      await db.exec(sql);
    } catch (first) {
      // A few data migrations (00087, 00093) reference prod-seeded rows; replay
      // them with FK triggers off, the same way a restore would.
      try {
        await db.exec("set session_replication_role = replica;");
        await db.exec(sql);
      } catch (second) {
        throw new Error(`replay failed at ${file}: ${(second as Error).message} (first: ${(first as Error).message})`);
      } finally {
        await db.exec("set session_replication_role = origin;");
      }
    }
  }
  return db;
}

/** Run `fn` as a PostgREST-style `authenticated` caller with auth.uid() = userId.
    Pass null for userId to act as `anon`. */
export async function asUser<T>(db: PGlite, userId: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec("reset role;");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId ?? ""]);
  await db.exec(userId ? "set role authenticated;" : "set role anon;");
  try {
    return await fn();
  } finally {
    await db.exec("reset role;");
    await db.query("select set_config('request.jwt.claim.sub', '', false)");
  }
}

export async function asServiceRole<T>(db: PGlite, fn: () => Promise<T>): Promise<T> {
  await db.exec("reset role;");
  await db.exec("set role service_role;");
  try {
    return await fn();
  } finally {
    await db.exec("reset role;");
  }
}

/** Resolve to the error message when `run` throws, or null when it succeeds. */
export async function errorOf(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}
