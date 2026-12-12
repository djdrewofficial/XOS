import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const sql = readFileSync(join(root, "supabase/migrations/00260_event_list_saved_views.sql"), "utf8");

const STAFF = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";
const ADMIN = "33333333-3333-3333-3333-333333333333";
const CLIENT = "44444444-4444-4444-4444-444444444444";

describe("event list saved views migration 00260", { timeout: 30_000 }, () => {
  let db: PGlite;

  async function as<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    await db.exec(`select set_config('request.jwt.claim.sub', '${userId}', false)`);
    await db.exec("set role authenticated");
    try {
      return await fn();
    } finally {
      await db.exec("reset role");
    }
  }

  async function fails(fn: () => Promise<unknown>): Promise<boolean> {
    try {
      await fn();
      return false;
    } catch {
      return true;
    }
  }

  before(async () => {
    db = new PGlite();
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
      insert into auth.users values ('${STAFF}'), ('${OTHER}'), ('${ADMIN}'), ('${CLIENT}');
      create table public.company_settings (
        id boolean primary key default true check (id),
        event_page_v2 boolean not null default false
      );
      insert into public.company_settings (id) values (true);
      create table public.test_staff (user_id uuid primary key, is_admin boolean not null);
      insert into public.test_staff values ('${STAFF}', false), ('${OTHER}', false), ('${ADMIN}', true);
      create function public.xos_is_staff() returns boolean language sql stable security definer as $$
        select exists (select 1 from public.test_staff where user_id = auth.uid())
      $$;
      create function public.xos_can_edit_workflows() returns boolean language sql stable security definer as $$
        select exists (select 1 from public.test_staff where user_id = auth.uid() and is_admin)
      $$;
    `);
    await db.exec(sql);
    await db.exec(sql); // idempotent re-run

    // Seed as the table owner (bypasses RLS): one private view each, one shared admin view.
    await db.exec(`
      insert into public.event_list_saved_views (id, user_id, name, is_shared) values
        ('aaaaaaaa-0000-0000-0000-000000000001', '${STAFF}', 'Mine', false),
        ('aaaaaaaa-0000-0000-0000-000000000002', '${OTHER}', 'Theirs', false),
        ('aaaaaaaa-0000-0000-0000-000000000003', '${ADMIN}', 'Team', true);
    `);
  });

  after(async () => {
    await db.close();
  });

  it("is additive: creates only the new table and leaves the flag column alone", async () => {
    const r = await db.query<{ event_page_v2: boolean }>("select event_page_v2 from public.company_settings");
    assert.equal(r.rows[0]?.event_page_v2, false);
    assert.doesNotMatch(sql, /\bdrop\s+(table|column)\b/i);
    assert.doesNotMatch(sql, /\b(delete\s+from|truncate|update\s+public\.)/i);
  });

  it("staff see their own views plus shared ones, never another user's private view", async () => {
    const names = await as(STAFF, async () =>
      (await db.query<{ name: string }>("select name from public.event_list_saved_views order by name")).rows.map(
        (r) => r.name,
      ),
    );
    assert.deepEqual(names, ["Mine", "Team"]);
  });

  it("non-staff logins see nothing and cannot insert", async () => {
    const n = await as(CLIENT, async () =>
      (await db.query<{ n: number }>("select count(*)::int as n from public.event_list_saved_views")).rows[0]?.n,
    );
    assert.equal(n, 0);
    assert.equal(
      await fails(() =>
        as(CLIENT, () =>
          db.query(`insert into public.event_list_saved_views (user_id, name) values ('${CLIENT}', 'x')`),
        ),
      ),
      true,
    );
  });

  it("only owner/admin can share; nobody can save a view as someone else", async () => {
    assert.equal(
      await fails(() =>
        as(STAFF, () =>
          db.query(`insert into public.event_list_saved_views (user_id, name, is_shared) values ('${STAFF}', 'S', true)`),
        ),
      ),
      true,
    );
    assert.equal(
      await fails(() =>
        as(STAFF, () =>
          db.query(`insert into public.event_list_saved_views (user_id, name) values ('${OTHER}', 'Spoof')`),
        ),
      ),
      true,
    );
    assert.equal(
      await fails(() =>
        as(STAFF, () =>
          db.query(
            `update public.event_list_saved_views set is_shared = true where id = 'aaaaaaaa-0000-0000-0000-000000000001'`,
          ),
        ),
      ),
      true,
    );
    assert.equal(
      await fails(() =>
        as(STAFF, () =>
          db.query(
            `update public.event_list_saved_views set user_id = '${OTHER}' where id = 'aaaaaaaa-0000-0000-0000-000000000001'`,
          ),
        ),
      ),
      true,
    );
    assert.equal(
      await fails(() =>
        as(ADMIN, () =>
          db.query(`insert into public.event_list_saved_views (user_id, name, is_shared) values ('${ADMIN}', 'Ops', true)`),
        ),
      ),
      false,
    );
    assert.equal(
      await fails(() =>
        as(STAFF, () =>
          db.query(`insert into public.event_list_saved_views (user_id, name) values ('${STAFF}', 'Mine 2')`),
        ),
      ),
      false,
    );
  });

  it("nobody can edit or delete another user's view, shared or not", async () => {
    await as(STAFF, async () => {
      await db.query(
        `update public.event_list_saved_views set name = 'hijacked' where id in ('aaaaaaaa-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000003')`,
      );
      await db.query(
        `delete from public.event_list_saved_views where id in ('aaaaaaaa-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000003')`,
      );
    });
    const rows = await db.query<{ name: string }>(
      `select name from public.event_list_saved_views where id in ('aaaaaaaa-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000003') order by name`,
    );
    assert.deepEqual(
      rows.rows.map((r) => r.name),
      ["Team", "Theirs"],
    );
  });

  it("anon gets nothing even with Supabase's default table grants", async () => {
    await db.exec("grant all on public.event_list_saved_views to anon");
    await db.exec("select set_config('request.jwt.claim.sub', '', false)");
    await db.exec("set role anon");
    try {
      const r = await db.query<{ n: number }>("select count(*)::int as n from public.event_list_saved_views");
      assert.equal(r.rows[0]?.n, 0);
      assert.equal(
        await fails(() => db.query(`insert into public.event_list_saved_views (user_id, name) values ('${STAFF}', 'x')`)),
        true,
      );
    } finally {
      await db.exec("reset role");
    }
  });
});
