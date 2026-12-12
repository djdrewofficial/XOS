import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const sql = readFileSync(join(root, "supabase/migrations/00260_event_list_saved_views.sql"), "utf8");

describe("event list saved views migration 00260", { timeout: 30_000 }, () => {
  it("creates event_list_saved_views with RLS and is idempotent", async () => {
    const db = new PGlite();
    await db.exec(`
      create schema if not exists auth;
      create role authenticated nologin;
      create role service_role nologin bypassrls;
      create role anon nologin;
      grant usage on schema public to authenticated, service_role, anon;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      create table auth.users (id uuid primary key);
      create table public.company_settings (
        id boolean primary key default true check (id),
        event_page_v2 boolean not null default false
      );
      insert into public.company_settings (id) values (true);
      create function public.xos_is_staff() returns boolean language sql stable as $$ select true $$;
      create function public.xos_can_edit_workflows() returns boolean language sql stable as $$ select true $$;
    `);

    await db.exec(sql);
    await db.exec(sql); // idempotent

    const tables = await db.query<{ exists: boolean }>(
      `select exists (
         select 1 from information_schema.tables
         where table_schema = 'public' and table_name = 'event_list_saved_views'
       ) as exists`,
    );
    assert.equal(tables.rows[0]?.exists, true);

    const cols = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns
       where table_name = 'event_list_saved_views'
       order by column_name`,
    );
    const names = cols.rows.map((r) => r.column_name);
    assert.ok(names.includes("user_id"));
    assert.ok(names.includes("filters"));
    assert.ok(names.includes("is_shared"));
  });

  it("documents share-by-owner/admin and updates the v2 flag comment", () => {
    assert.match(sql, /event_list_saved_views/);
    assert.match(sql, /xos_can_edit_workflows/);
    assert.match(sql, /is_shared/);
    assert.match(sql, /Event redesign \(v2\)|new Events list|event redesign \(v2\)/i);
  });
});
