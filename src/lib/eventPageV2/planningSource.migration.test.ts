import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const sql = readFileSync(join(root, "supabase/migrations/00265_planning_source.sql"), "utf8");

describe("planning_source migration 00265", { timeout: 30_000 }, () => {
  it("is additive and adds a nullable checked column with no backfill", async () => {
    assert.doesNotMatch(sql, /\bdrop\s+(table|column)\b/i);
    assert.doesNotMatch(sql, /\bupdate\s+public\.events\b/i);
    assert.match(sql, /add column if not exists planning_source text/);
    assert.match(sql, /planning_source in \('xos', 'vibo'\)/);

    const db = new PGlite();
    await db.exec(`
      create schema if not exists public;
      create table public.events (
        id uuid primary key default gen_random_uuid(),
        name text
      );
      insert into public.events (id, name) values ('11111111-1111-4111-8111-111111111111', 'Demo');
    `);
    await db.exec(sql);
    await db.exec(sql); // idempotent

    const cols = await db.query<{ column_default: string | null; is_nullable: string }>(`
      select column_default, is_nullable
      from information_schema.columns
      where table_schema = 'public' and table_name = 'events' and column_name = 'planning_source'
    `);
    assert.equal(cols.rows[0]?.is_nullable, "YES");
    assert.equal(cols.rows[0]?.column_default, null);

    const row = await db.query<{ planning_source: string | null }>(
      "select planning_source from events where id = '11111111-1111-4111-8111-111111111111'",
    );
    assert.equal(row.rows[0]?.planning_source, null);

    await db.exec(`update events set planning_source = 'xos' where id = '11111111-1111-4111-8111-111111111111'`);
    let threw = false;
    try {
      await db.exec(`update events set planning_source = 'other' where id = '11111111-1111-4111-8111-111111111111'`);
    } catch {
      threw = true;
    }
    assert.equal(threw, true);
  });
});
