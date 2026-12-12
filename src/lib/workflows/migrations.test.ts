/* PGlite coverage for migrations 00257 (workflows schema + RLS) and 00258 (seed).
   Loads the real SQL against a minimal copy of the tables and access helpers it
   depends on. These migrations are not applied to production by tests. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { resolveWorkflowIdForEvent } from "./matchRules.ts";
import type { WorkflowRuleRow } from "./types.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const m257 = read("supabase/migrations/00257_workflows.sql");
const m258 = read("supabase/migrations/00258_workflows_seed.sql");

const ownerUser = "a0000000-0000-4000-8000-000000000001";
const adminUser = "a0000000-0000-4000-8000-000000000002";
const salesUser = "a0000000-0000-4000-8000-000000000003";
const djUser = "a0000000-0000-4000-8000-000000000004";
const empAdmin = "e0000000-0000-4000-8000-000000000002";
const empSales = "e0000000-0000-4000-8000-000000000003";
const empDj = "e0000000-0000-4000-8000-000000000004";
const eventAssigned = "c0000000-0000-4000-8000-000000000001";
const eventOther = "c0000000-0000-4000-8000-000000000002";
const villaVenue = "b0000000-0000-4000-8000-000000000001";
const weddingType = "b0000000-0000-4000-8000-000000000002";
const corporateType = "b0000000-0000-4000-8000-000000000003";

describe("workflow migrations 00257 + 00258", { timeout: 60_000 }, () => {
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

  async function one<T>(sql: string): Promise<T> {
    const r = await db.query<T>(sql);
    return r.rows[0] as T;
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
      alter default privileges in schema public grant all on tables to authenticated, service_role;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      grant execute on function auth.uid() to anon, authenticated, service_role;

      create table public.company_settings (
        id boolean primary key default true check (id),
        timezone text default 'America/New_York'
      );
      create table public.journey_types (id uuid primary key default gen_random_uuid(), name text not null);
      create table public.booking_helpers (id uuid primary key default gen_random_uuid(), title text not null);
      create table public.venues (id uuid primary key default gen_random_uuid(), name text not null);
      create table public.package_categories (id uuid primary key default gen_random_uuid(), name text not null);
      create table public.event_types (id uuid primary key default gen_random_uuid(), name text not null);
      create table public.packages (id uuid primary key default gen_random_uuid(), name text);
      create table public.inquiry_sources (id uuid primary key default gen_random_uuid(), name text);
      create table public.events (id uuid primary key, name text);
      create table public.accounts (auth_user_id uuid primary key, account_type text not null, employee_id uuid);
      create table public.employees (id uuid primary key, auth_user_id uuid unique, permission_tier text);
      create table public.event_staff (event_id uuid, employee_id uuid);

      -- Access helpers as in 00143 / 00217 / 00256.
      create function public.xos_is_staff() returns boolean language sql stable security definer set search_path = public as $$
        select exists (select 1 from accounts a where a.auth_user_id = auth.uid() and a.account_type = 'staff')
            or exists (select 1 from employees e where e.auth_user_id = auth.uid());
      $$;
      create function public.xos_is_field_staff() returns boolean language sql stable security definer set search_path = public as $$
        select auth.uid() is not null and exists (
          select 1 from employees e
          where (e.auth_user_id = auth.uid()
                 or e.id in (select a.employee_id from accounts a where a.auth_user_id = auth.uid() and a.account_type = 'staff'))
            and (e.permission_tier is null or e.permission_tier in ('employee', 'marketing')));
      $$;
      create function public.xos_sees_all_events() returns boolean language sql stable security definer set search_path = public as $$
        select not public.xos_is_field_staff();
      $$;
      create function public.xos_current_employee_id() returns uuid language sql stable security definer set search_path = public as $$
        select id from employees where auth_user_id = auth.uid() limit 1;
      $$;
      create function public.xos_is_assigned(p_event_id uuid) returns boolean language sql stable security definer set search_path = public as $$
        select exists (select 1 from event_staff es where es.event_id = p_event_id and es.employee_id = public.xos_current_employee_id());
      $$;
      create function public.xos_is_master() returns boolean language sql stable security definer set search_path = public as $$
        with me as (
          select e.permission_tier from employees e
          where e.auth_user_id = auth.uid()
             or e.id in (select a.employee_id from accounts a where a.auth_user_id = auth.uid() and a.account_type = 'staff')
        )
        select auth.uid() is not null and (
          exists (select 1 from me where permission_tier = 'master_admin')
          or (not exists (select 1 from me)
              and exists (select 1 from accounts a where a.auth_user_id = auth.uid() and a.account_type = 'staff')));
      $$;

      insert into public.company_settings (id, timezone) values (true, 'America/New_York');
      insert into public.journey_types (name) values ('Direct (standard)'), ('Villa Toscana');
      insert into public.booking_helpers (title) values
        ('Active Lead'), ('Send Contract'), ('After Sign — Booking Agreement'), ('Send App Demo'),
        ('Employee Event Details & Confirmation'), ('Booked - Villa Toscana'), ('Booked Villa Contact Client');
      insert into public.venues (id, name) values ('${villaVenue}', 'Villa Toscana Miami');
      insert into public.package_categories (name) values ('Villa Toscana Packages');
      insert into public.event_types (id, name) values
        ('${weddingType}', 'Wedding'), ('${corporateType}', 'Corporate'), (gen_random_uuid(), 'Quince'), (gen_random_uuid(), 'Other');
      insert into public.events (id, name) values ('${eventAssigned}', 'Assigned'), ('${eventOther}', 'Other');
      insert into public.accounts (auth_user_id, account_type) values
        ('${ownerUser}', 'staff'), ('${adminUser}', 'staff'), ('${salesUser}', 'staff'), ('${djUser}', 'staff');
      insert into public.employees (id, auth_user_id, permission_tier) values
        ('${empAdmin}', '${adminUser}', 'admin'),
        ('${empSales}', '${salesUser}', 'salesperson'),
        ('${empDj}', '${djUser}', 'employee');
      insert into public.event_staff (event_id, employee_id) values ('${eventAssigned}', '${empDj}');
    `);

    await db.exec(m257);
    await db.exec(m258);
  });

  it("is additive: existing rows keep their values and get safe defaults", async () => {
    const s = await one<{ timezone: string; workflows_enabled: boolean }>(
      `select timezone, workflows_enabled from company_settings`,
    );
    assert.deepEqual(s, { timezone: "America/New_York", workflows_enabled: false });
    const e = await one<{ c: number }>(
      `select count(*)::int as c from events where workflow_id is null and workflow_override = false`,
    );
    assert.equal(e.c, 2);
  });

  it("seeds Standard wedding as the default, linked to the Direct journey", async () => {
    const w = await one<{ is_default: boolean; journey: string; stages: string }>(`
      select w.is_default, j.name as journey,
             (select string_agg(name || ':' || coalesce(entry_days_offset::text, '-'), ',' order by position)
              from workflow_stages where workflow_id = w.id and is_active) as stages
      from workflows w join journey_types j on j.id = w.journey_type_id
      where w.slug = 'standard-wedding'`);
    assert.equal(w.is_default, true);
    assert.equal(w.journey, "Direct (standard)");
    assert.equal(w.stages, "Lead:-,Quoted:-,Booked:-,Planning:-90,Event week:-7,Post-event:1");
    const defaults = await one<{ c: number }>(`select count(*)::int as c from workflows where is_default`);
    assert.equal(defaults.c, 1);
  });

  it("seeds Villa Toscana from 00124: Villa journey, no active Quoted, no payment step", async () => {
    const v = await one<{ journey: string; active: string; inactive: string; steps: string }>(`
      select j.name as journey,
             (select string_agg(name, ',' order by position) from workflow_stages where workflow_id = w.id and is_active) as active,
             (select string_agg(name, ',') from workflow_stages where workflow_id = w.id and not is_active) as inactive,
             (select string_agg(st.auto_check, ',') from workflow_steps st join workflow_stages sg on sg.id = st.stage_id
              where sg.workflow_id = w.id) as steps
      from workflows w join journey_types j on j.id = w.journey_type_id
      where w.slug = 'villa-toscana'`);
    assert.equal(v.journey, "Villa Toscana");
    assert.equal(v.active, "Booked by Villa,Onboarding,Planning,Event week,Post-event");
    assert.equal(v.inactive, "Quoted");
    assert.equal(v.steps.includes("deposit_paid"), false);
  });

  it("every seeded primary/step helper resolved (no NULL where a helper was intended)", async () => {
    const r = await one<{ c: number }>(`
      select count(*)::int as c from workflow_stages s join workflows w on w.id = s.workflow_id
      where w.slug in ('standard-wedding', 'villa-toscana')
        and s.name in ('Lead', 'Quoted', 'Booked', 'Event week', 'Booked by Villa', 'Onboarding')
        and s.primary_helper_id is null`);
    assert.equal(r.c, 0);
  });

  it("seeds rules venue → package category → event types → catch-all, and they route correctly", async () => {
    const rules = (await db.query<WorkflowRuleRow & { slug: string }>(`
      select r.*, w.slug from workflow_rules r join workflows w on w.id = r.workflow_id order by r.priority`)).rows;
    assert.deepEqual(
      rules.map((r) => [r.priority, r.slug]),
      [
        [10, "villa-toscana"],
        [20, "villa-toscana"],
        [30, "corporate"],
        [40, "quince"],
        [50, "other"],
        [1000, "standard-wedding"],
      ],
    );
    const slugOf = new Map(rules.map((r) => [r.workflow_id, r.slug]));
    const route = (input: Partial<Record<"venue_id" | "event_type_id" | "package_category_id", string>>) =>
      slugOf.get(
        resolveWorkflowIdForEvent({
          eventWorkflowId: null,
          workflowOverride: false,
          rules,
          input: { event_type_id: null, venue_id: null, package_id: null, package_category_id: null, inquiry_source_id: null, ...input },
          defaultWorkflowId: null,
        }) ?? "",
      );
    // Villa events use an uncategorized package in prod; the venue rule still catches them.
    assert.equal(route({ venue_id: villaVenue, event_type_id: weddingType }), "villa-toscana");
    assert.equal(route({ venue_id: villaVenue, event_type_id: corporateType }), "villa-toscana");
    assert.equal(route({ event_type_id: corporateType }), "corporate");
    assert.equal(route({ event_type_id: weddingType }), "standard-wedding");
  });

  it("re-running both migrations is a no-op that keeps edits, ticks and rules", async () => {
    const before = await db.query<{ id: string }>(`select id from workflow_stages order by id`);
    const step = await one<{ id: string }>(`select id from workflow_steps order by id limit 1`);
    await db.exec(`
      update workflow_stages set name = 'Renamed by Drew'
        where id = (select id from workflow_stages where name = 'Lead' limit 1);
      insert into event_step_status (event_id, step_id, done_at, source) values ('${eventOther}', '${step.id}', now(), 'manual');
      delete from workflow_rules where priority = 50;
    `);

    await db.exec(m257);
    await db.exec(m258);

    const after = await db.query<{ id: string }>(`select id from workflow_stages order by id`);
    assert.deepEqual(after.rows, before.rows);
    const renamed = await one<{ c: number }>(`select count(*)::int as c from workflow_stages where name = 'Renamed by Drew'`);
    assert.equal(renamed.c, 1);
    const ticks = await one<{ c: number }>(`select count(*)::int as c from event_step_status`);
    assert.equal(ticks.c, 1);
    const rules = await one<{ c: number }>(`select count(*)::int as c from workflow_rules`);
    assert.equal(rules.c, 5);
    const wfs = await one<{ c: number }>(`select count(*)::int as c from workflows`);
    assert.equal(wfs.c, 5);
  });

  it("stage positions are sort keys: one-at-a-time reorder does not collide", async () => {
    await db.exec(`
      update workflow_stages set position = 1
        where workflow_id = (select id from workflows where slug = 'corporate') and name = 'Quoted';
    `);
  });

  it("owner and admin can edit workflow config", async () => {
    for (const user of [ownerUser, adminUser]) {
      const n = await as(user, async () => {
        const r = await db.query(`update workflows set description = 'edited' where slug = 'other' returning id`);
        return r.rows.length;
      });
      assert.equal(n, 1, `user ${user} should edit`);
    }
  });

  it("salesperson and field staff can read config but not change it", async () => {
    for (const user of [salesUser, djUser]) {
      const read = await as(user, () => one<{ c: number }>(`select count(*)::int as c from workflows`));
      assert.equal(read.c, 5);
      const updated = await as(user, async () => {
        const r = await db.query(`update workflow_stages set name = 'x' returning id`);
        return r.rows.length;
      });
      assert.equal(updated, 0);
      const deleted = await as(user, async () => (await db.query(`delete from workflow_rules returning id`)).rows.length);
      assert.equal(deleted, 0);
      await assert.rejects(
        as(user, () => db.query(`insert into workflows (name, slug) values ('Nope', 'nope-${user.slice(-1)}')`)),
        /row-level security/,
      );
    }
  });

  it("event_step_status: office staff see all, field staff only assigned events", async () => {
    const step = await one<{ id: string }>(`select id from workflow_steps order by id offset 1 limit 1`);
    await db.exec(
      `insert into event_step_status (event_id, step_id, done_at, source) values ('${eventAssigned}', '${step.id}', now(), 'manual')`,
    );
    const sales = await as(salesUser, () => one<{ c: number }>(`select count(*)::int as c from event_step_status`));
    assert.equal(sales.c, 2);
    const dj = await as(djUser, () => one<{ c: number }>(`select count(*)::int as c from event_step_status`));
    assert.equal(dj.c, 1);
    await assert.rejects(
      as(djUser, () =>
        db.query(`insert into event_step_status (event_id, step_id, source) values ('${eventOther}', '${step.id}', 'manual')`),
      ),
      /row-level security/,
    );
  });
});
