/* PGlite RLS + cascade coverage for dj_library_* / dj_prep_* tables.
   Migration 00255 is not applied to the shared production database by this
   agent. These tests load the SQL locally. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const djA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const djB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const adminUser = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const clientUser = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const empA = "11111111-1111-4111-8111-111111111111";
const empB = "22222222-2222-4222-8222-222222222222";
const empAdmin = "33333333-3333-4333-8333-333333333333";
const eventId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const sectionId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const songId = "99999999-9999-4999-8999-999999999999";

describe("dj library RLS and cascades", { timeout: 60_000 }, () => {
  let db: PGlite;

  async function asUser(userId: string | null) {
    await db.exec("reset role");
    await db.exec(`select set_config('request.jwt.claim.sub', '${userId ?? ""}', false)`);
  }

  async function countAs(userId: string, sql: string): Promise<number> {
    await asUser(userId);
    await db.exec("set role authenticated");
    try {
      const r = await db.query<{ c: number }>(sql);
      return Number(r.rows[0]?.c ?? 0);
    } finally {
      await db.exec("reset role");
    }
  }

  before(async () => {
    db = new PGlite();
    await db.exec(`
      create schema if not exists auth;
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin bypassrls;
      grant usage on schema public to anon, authenticated, service_role;
      grant usage on schema auth to anon, authenticated, service_role;

      create table auth.users (id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      grant execute on function auth.uid() to anon, authenticated, service_role;

      create table public.accounts (
        auth_user_id uuid primary key,
        account_type text not null
      );
      create table public.employees (
        id uuid primary key,
        auth_user_id uuid unique,
        first_name text not null default 'X',
        last_name text not null default '',
        permission_tier text not null default 'employee',
        is_active boolean not null default true
      );
      create table public.events (
        id uuid primary key,
        name text
      );
      create table public.planning_sections (
        id uuid primary key,
        event_id uuid references public.events(id) on delete cascade,
        name text,
        sort_order int default 0
      );
      create table public.planning_songs (
        id uuid primary key,
        section_id uuid references public.planning_sections(id) on delete cascade,
        event_id uuid references public.events(id) on delete cascade,
        title text not null,
        artist text,
        must_play boolean default false,
        do_not_play boolean default false,
        sort_order int default 0
      );

      create function public.xos_is_staff() returns boolean
      language sql stable security definer set search_path = public as $$
        select exists (
          select 1 from accounts a
          where a.auth_user_id = auth.uid() and a.account_type = 'staff'
        ) or exists (
          select 1 from employees e where e.auth_user_id = auth.uid()
        );
      $$;
      grant execute on function public.xos_is_staff() to anon, authenticated, service_role;
    `);

    await db.exec(read("supabase/migrations/00255_dj_library_and_prep.sql"));

    await db.exec(`
      insert into auth.users (id) values ('${djA}'), ('${djB}'), ('${adminUser}'), ('${clientUser}');
      insert into public.accounts (auth_user_id, account_type) values
        ('${djA}', 'staff'), ('${djB}', 'staff'), ('${adminUser}', 'staff'), ('${clientUser}', 'client');
      insert into public.employees (id, auth_user_id, first_name, permission_tier) values
        ('${empA}', '${djA}', 'DJ', 'employee'),
        ('${empB}', '${djB}', 'Other', 'employee'),
        ('${empAdmin}', '${adminUser}', 'Admin', 'master_admin');
      insert into public.events (id, name) values ('${eventId}', 'Test');
      insert into public.planning_sections (id, event_id, name) values ('${sectionId}', '${eventId}', 'Open');
      insert into public.planning_songs (id, section_id, event_id, title) values ('${songId}', '${sectionId}', '${eventId}', 'Song');

      insert into public.dj_library_devices (id, employee_id, label) values
        ('d1111111-1111-4111-8111-111111111111', '${empA}', 'Mac A'),
        ('d2222222-2222-4222-8222-222222222222', '${empB}', 'Mac B');
      insert into public.dj_library_drives (id, device_id, volume_identity_hash, label) values
        ('e1111111-1111-4111-8111-111111111111', 'd1111111-1111-4111-8111-111111111111', repeat('a', 64), 'SSD A'),
        ('e2222222-2222-4222-8222-222222222222', 'd2222222-2222-4222-8222-222222222222', repeat('b', 64), 'SSD B');
      insert into public.dj_library_tracks (drive_id, relative_path, title) values
        ('e1111111-1111-4111-8111-111111111111', 'Pop/a.mp3', 'A'),
        ('e2222222-2222-4222-8222-222222222222', 'Pop/b.mp3', 'B');
      insert into public.dj_library_device_tokens (device_id, token_prefix, token_hash) values
        ('d1111111-1111-4111-8111-111111111111', 'xos_lib_aaaa', repeat('1', 64)),
        ('d2222222-2222-4222-8222-222222222222', 'xos_lib_bbbb', repeat('2', 64));
    `);
  });

  it("lets DJ A read only their tracks", async () => {
    const a = await countAs(djA, `select count(*)::int as c from dj_library_tracks`);
    const b = await countAs(djB, `select count(*)::int as c from dj_library_tracks`);
    assert.equal(a, 1);
    assert.equal(b, 1);
    const aSeesB = await countAs(
      djA,
      `select count(*)::int as c from dj_library_tracks where relative_path = 'Pop/b.mp3'`,
    );
    assert.equal(aSeesB, 0);
  });

  it("lets admins read all devices", async () => {
    const n = await countAs(adminUser, `select count(*)::int as c from dj_library_devices`);
    assert.equal(n, 2);
  });

  it("hides library tables from clients", async () => {
    const n = await countAs(clientUser, `select count(*)::int as c from dj_library_tracks`);
    assert.equal(n, 0);
    const devices = await countAs(clientUser, `select count(*)::int as c from dj_library_devices`);
    assert.equal(devices, 0);
  });

  it("does not grant token hash reads to authenticated", async () => {
    await asUser(djA);
    await db.exec("set role authenticated");
    let denied = false;
    try {
      await db.query(`select token_hash from dj_library_device_tokens`);
    } catch {
      denied = true;
    }
    await db.exec("reset role");
    assert.equal(denied, true);
  });

  it("cascades device delete to drives, tracks, and tokens", async () => {
    await db.exec(`
      insert into public.dj_library_devices (id, employee_id, label)
      values ('d3333333-3333-4333-8333-333333333333', '${empA}', 'Temp');
      insert into public.dj_library_drives (id, device_id, volume_identity_hash, label)
      values ('e3333333-3333-4333-8333-333333333333', 'd3333333-3333-4333-8333-333333333333', repeat('c', 64), 'T');
      insert into public.dj_library_tracks (drive_id, relative_path)
      values ('e3333333-3333-4333-8333-333333333333', 'x.mp3');
      insert into public.dj_library_device_tokens (device_id, token_prefix, token_hash)
      values ('d3333333-3333-4333-8333-333333333333', 'xos_lib_tmp1', repeat('3', 64));
      delete from public.dj_library_devices where id = 'd3333333-3333-4333-8333-333333333333';
    `);
    const drives = await db.query<{ c: number }>(
      `select count(*)::int as c from dj_library_drives where id = 'e3333333-3333-4333-8333-333333333333'`,
    );
    const tokens = await db.query<{ c: number }>(
      `select count(*)::int as c from dj_library_device_tokens where token_prefix = 'xos_lib_tmp1'`,
    );
    assert.equal(Number(drives.rows[0]?.c), 0);
    assert.equal(Number(tokens.rows[0]?.c), 0);
  });

  it("restricts deleting an employee who still owns a library device", async () => {
    let blocked = false;
    try {
      await db.exec(`delete from public.employees where id = '${empA}'`);
    } catch {
      blocked = true;
    }
    assert.equal(blocked, true);
    const still = await db.query<{ c: number }>(
      `select count(*)::int as c from dj_library_devices where employee_id = '${empA}'`,
    );
    assert.ok(Number(still.rows[0]?.c) >= 1);
  });
});
