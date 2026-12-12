import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const sql = readFileSync(join(root, "supabase/migrations/00259_event_page_v2.sql"), "utf8");

describe("event_page_v2 migration 00259", { timeout: 30_000 }, () => {
  it("adds event_page_v2 defaulting to false and is idempotent", async () => {
    const db = new PGlite();
    await db.exec(`
      create table public.company_settings (
        id boolean primary key default true check (id),
        timezone text default 'America/New_York'
      );
      insert into public.company_settings (id) values (true);
    `);
    await db.exec(sql);
    await db.exec(sql); // IF NOT EXISTS
    const row = await db.query<{ event_page_v2: boolean }>(
      "select event_page_v2 from company_settings where id = true",
    );
    assert.equal(row.rows[0]?.event_page_v2, false);
  });

  it("documents the flag for defensive readers", () => {
    assert.match(sql, /event_page_v2 boolean not null default false/);
    assert.match(sql, /add column if not exists/);
  });
});
