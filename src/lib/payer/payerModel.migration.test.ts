/* Replays the full migration chain (through 00262) in PGlite and exercises the
   Who-pays SQL end to end: flag-off no-ops, payer resolution in the triggers
   (Villa category, the uncategorized Toscana Xpress Package, add-ons, fees),
   balances that add up to the classic total, RLS / grants, server-side override
   audit, a read-only dry run, and an idempotent backfill. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { asServiceRole, asUser, errorOf, forwardMigrationFiles, replayMigrations } from "../pgReplay.testkit.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const seedSql = readFileSync(join(root, "supabase/migrations/00262_payer_model_seed.sql"), "utf8");
const migrationSql = readFileSync(join(root, "supabase/migrations/00261_payer_model.sql"), "utf8");
const backfillSql = readFileSync(join(root, "supabase/backfills/payer_model_tag_lines.sql"), "utf8");

const VENUE = "ed69948b-54d6-4371-a36a-f20e5f496a0a";
const OTHER_VENUE = "0e000000-0000-4000-8000-000000000001";
const CAT = "f70e6042-f9e0-4146-a0be-2bb882cd8f49";
const UNCAT_PKG = "06788a47-21e8-4c45-95e4-cb4bc3d4a5b1";
const XPERIENCE = "006a8d46-0000-4000-8000-000000000001";
const STD_PKG = "0b000000-0000-4000-8000-000000000001";
const ADDON = "0a000000-0000-4000-8000-000000000001";

const couple = "11111111-1111-4111-8111-111111111111";
const field = "22222222-2222-4222-8222-222222222222";
const sales = "33333333-3333-4333-8333-333333333333";
const master = "44444444-4444-4444-8444-444444444444";
const empField = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const empSales = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const empMaster = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const clientId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

// Events created before the flag is on (legacy, untagged).
const EV_LEGACY = "e0000000-0000-4000-8000-000000000001"; // Villa, uncategorized pkg, hidden
const EV_LEGACY_ODD = "e0000000-0000-4000-8000-000000000002"; // other venue, hidden
// Events created after the flag is on.
const EV_UNCAT = "e0000000-0000-4000-8000-000000000011";
const EV_CAT = "e0000000-0000-4000-8000-000000000012";
const EV_NORMAL = "e0000000-0000-4000-8000-000000000013";

type Row = Record<string, unknown>;
const q = async (db: PGlite, sql: string, params: unknown[] = []) => (await db.query<Row>(sql, params)).rows;
const one = async (db: PGlite, sql: string, params: unknown[] = []) => (await q(db, sql, params))[0];
const n = (v: unknown) => Number(v ?? 0);

describe("payer model SQL (00261 / 00262 / backfill)", { timeout: 240_000 }, () => {
  let db: PGlite;

  before(async () => {
    db = await replayMigrations();
    await db.exec(`
      insert into auth.users (id, email) values
        ('${couple}', 'couple@example.com'), ('${field}', 'dj@example.com'),
        ('${sales}', 'sales@example.com'), ('${master}', 'master@example.com')
      on conflict (id) do nothing;
      insert into clients (id, first_name, last_name, email)
        values ('${clientId}', 'Test', 'Couple', 'couple@example.com') on conflict do nothing;
      insert into employees (id, first_name, last_name, email, permission_tier, auth_user_id, is_active) values
        ('${empField}', 'Field', 'DJ', 'dj@example.com', 'employee', '${field}', true),
        ('${empSales}', 'Sales', 'Rep', 'sales@example.com', 'salesperson', '${sales}', true),
        ('${empMaster}', 'Drew', 'Owner', 'master@example.com', 'master_admin', '${master}', true)
      on conflict (id) do update set auth_user_id = excluded.auth_user_id, permission_tier = excluded.permission_tier;
      insert into accounts (auth_user_id, account_type, client_id, employee_id) values
        ('${couple}', 'client', '${clientId}', null),
        ('${field}', 'staff', null, '${empField}'),
        ('${sales}', 'staff', null, '${empSales}'),
        ('${master}', 'staff', null, '${empMaster}')
      on conflict (auth_user_id) do update set account_type = excluded.account_type,
        client_id = excluded.client_id, employee_id = excluded.employee_id;

      insert into venues (id, name) values ('${VENUE}', 'Villa Toscana Miami'), ('${OTHER_VENUE}', 'Genesis Events');
      insert into package_categories (id, name) values ('${CAT}', 'Villa Toscana Packages (replay)');
      insert into packages (id, name, default_price, category_id, hide_financials) values
        ('${UNCAT_PKG}', 'Toscana Xpress Package', 1400, null, true),
        ('${XPERIENCE}', 'Toscana Xperience', 2450, '${CAT}', true),
        ('${STD_PKG}', 'The Xperience Package', 2450, null, false);
      insert into addons (id, name, default_price) values ('${ADDON}', 'Dancing on the Clouds', 450);

      insert into events (id, name, client_id, event_date, venue_id, package_id, travel_fee, overtime_fee,
                          discount1_amount, discount2_amount)
      values
        ('${EV_LEGACY}', 'Legacy Villa', '${clientId}', current_date - 10, '${VENUE}', '${UNCAT_PKG}', 0, 0, 0, 0),
        ('${EV_LEGACY_ODD}', 'Legacy Odd', '${clientId}', current_date + 40, '${OTHER_VENUE}', '${UNCAT_PKG}', 0, 0, 0, 0);
      insert into event_addons (event_id, addon_id, quantity) values ('${EV_LEGACY}', '${ADDON}', 1);
      insert into payments (event_id, amount, method, status) values
        ('${EV_LEGACY}', 1400, 'Check', 'approved'),
        ('${EV_LEGACY}', 450, 'Zelle - Xpess Acct', 'approved'),
        ('${EV_LEGACY}', 50, 'Cash', 'approved'),
        ('${EV_LEGACY_ODD}', 1400, 'Check', 'approved');
    `);
  });

  it("00261 is additive: no table/column drops, flag defaults off, event_financials_hidden untouched", async () => {
    assert.doesNotMatch(migrationSql, /\bdrop\s+(table|column)\b/i);
    assert.doesNotMatch(migrationSql, /function\s+public\.event_financials_hidden\s*\(/i);
    const s = await one(db, "select payer_model_enabled from company_settings where id = true");
    assert.equal(s?.payer_model_enabled, false);
  });

  it("migrations are idempotent: 00261 and 00262 re-apply cleanly", async () => {
    await db.exec(migrationSql);
    await db.exec(seedSql);
  });

  it("flag off: triggers do not tag anything", async () => {
    const ev = await one(db, "select package_payer, fees_payer from events where id = $1", [EV_LEGACY]);
    assert.equal(ev?.package_payer, null);
    assert.equal(ev?.fees_payer, null);
    const ea = await one(db, "select payer from event_addons where event_id = $1", [EV_LEGACY]);
    assert.equal(ea?.payer, null);
  });

  it("seed (00262) creates one partner and four rules, idempotently, by id", async () => {
    await db.exec(seedSql);
    await db.exec(seedSql);
    const partners = await q(db, "select id from billing_partners where venue_id = $1", [VENUE]);
    assert.equal(partners.length, 1);
    const rules = await q(db, "select notes, payer, priority from billing_payer_rules order by priority");
    assert.deepEqual(
      rules.map((r) => [r.notes, r.payer, r.priority]),
      [
        ["seed:villa-category-packages", "venue", 10],
        ["seed:villa-uncategorized-toscana-xpress", "venue", 15],
        ["seed:villa-addons-client", "client", 50],
        ["seed:villa-fees-client", "client", 60],
      ],
    );
  });

  it("untagged legacy rows resolve by rule at read time", async () => {
    const r = await asServiceRole(db, () =>
      one(db, "select payer, billing_partner_id from resolve_line_payer($1, 'package', $2)", [EV_LEGACY, UNCAT_PKG]),
    );
    assert.equal(r?.payer, "venue");
    assert.ok(r?.billing_partner_id);
    const a = await asServiceRole(db, () =>
      one(db, "select effective_line_payer(null, null, $1, 'addon', $2) as p", [EV_LEGACY, ADDON]),
    );
    assert.equal(a?.p, "client");
  });

  it("flag on: Villa category → venue, uncategorized Toscana Xpress → venue, add-on/fees → client, elsewhere → client", async () => {
    await db.exec("update company_settings set payer_model_enabled = true where id = true");
    await db.exec(`
      insert into events (id, name, client_id, event_date, venue_id, package_id, travel_fee, overtime_fee, discount1_amount, discount2_amount)
      values
        ('${EV_UNCAT}', 'New Villa Uncat', '${clientId}', current_date + 60, '${VENUE}', '${UNCAT_PKG}', 100, 0, 0, 0),
        ('${EV_CAT}', 'New Villa Cat', '${clientId}', current_date + 60, '${VENUE}', '${XPERIENCE}', 0, 0, 0, 0),
        ('${EV_NORMAL}', 'Normal', '${clientId}', current_date + 60, '${OTHER_VENUE}', '${STD_PKG}', 0, 0, 0, 0);
      insert into event_addons (event_id, addon_id, quantity) values
        ('${EV_UNCAT}', '${ADDON}', 1), ('${EV_CAT}', '${ADDON}', 2);
    `);
    const evs = await q(db, "select id, package_payer, package_billing_partner_id, fees_payer, package_payer_source from events where id = any($1)", [
      [EV_UNCAT, EV_CAT, EV_NORMAL],
    ]);
    const by = Object.fromEntries(evs.map((e) => [e.id, e]));
    assert.equal(by[EV_UNCAT].package_payer, "venue");
    assert.ok(by[EV_UNCAT].package_billing_partner_id);
    assert.equal(by[EV_UNCAT].fees_payer, "client");
    assert.equal(by[EV_CAT].package_payer, "venue");
    assert.equal(by[EV_NORMAL].package_payer, "client");
    assert.equal(by[EV_NORMAL].package_billing_partner_id, null);
    const addons = await q(db, "select payer, payer_source from event_addons where event_id = any($1)", [[EV_UNCAT, EV_CAT]]);
    assert.ok(addons.every((a) => a.payer === "client" && a.payer_source === "rule"));
  });

  it("trigger uses the row being written: switching package / clearing it re-resolves", async () => {
    await db.exec(`update events set package_id = '${STD_PKG}' where id = '${EV_CAT}'`);
    assert.equal((await one(db, "select package_payer from events where id = $1", [EV_CAT]))?.package_payer, "client");
    await db.exec(`update events set package_id = '${XPERIENCE}' where id = '${EV_CAT}'`);
    assert.equal((await one(db, "select package_payer from events where id = $1", [EV_CAT]))?.package_payer, "venue");
    await db.exec(`update events set package_id = null where id = '${EV_NORMAL}'`);
    const cleared = await one(db, "select package_payer, package_payer_source from events where id = $1", [EV_NORMAL]);
    assert.equal(cleared?.package_payer, null);
    assert.equal(cleared?.package_payer_source, null);
    await db.exec(`update events set package_id = '${STD_PKG}' where id = '${EV_NORMAL}'`);
  });

  it("an add-on override survives later edits and the audit stamp comes from the session, not the request", async () => {
    const id = (await one(db, "select id from event_addons where event_id = $1", [EV_UNCAT]))?.id as string;
    await asUser(db, master, () =>
      db.query(
        "update event_addons set payer = 'venue', payer_source = 'override', override_reason = 'Villa pays clouds', overridden_by = 'spoofed' where id = $1",
        [id],
      ),
    );
    let row = await one(db, "select payer, overridden_by, overridden_at from event_addons where id = $1", [id]);
    assert.equal(row?.payer, "venue");
    assert.equal(row?.overridden_by, "Drew Owner");
    assert.ok(row?.overridden_at);
    await db.exec(`update event_addons set quantity = 2 where id = '${id}'`);
    await db.exec(`update event_addons set addon_id = '${ADDON}' where id = '${id}'`);
    row = await one(db, "select payer, payer_source from event_addons where id = $1", [id]);
    assert.equal(row?.payer, "venue");
    assert.equal(row?.payer_source, "override");
    // Service-role writers (MCP) keep their own actor label.
    await asServiceRole(db, () =>
      db.query("update event_addons set payer = 'client', overridden_by = 'mcp:Claude' where id = $1", [id]),
    );
    row = await one(db, "select overridden_by from event_addons where id = $1", [id]);
    assert.equal(row?.overridden_by, "mcp:Claude");
    await asServiceRole(db, () =>
      db.query("update event_addons set quantity = 1, payer = 'client', payer_source = 'rule', overridden_by = null, override_reason = null, overridden_at = null where id = $1", [id]),
    );
  });

  it("balances: client + venue = classic total, discounts spill to venue only past client charges, untagged check → venue", async () => {
    await db.exec(`
      insert into payments (event_id, amount, method, status) values
        ('${EV_UNCAT}', 1000, 'Check', 'approved'),
        ('${EV_UNCAT}', 200, 'Zelle', 'approved'),
        ('${EV_UNCAT}', 300, 'PayPal', 'pending');
    `);
    const bal = async (eventId: string) =>
      asServiceRole(db, () => q(db, "select payer, billing_partner_id, charges, paid, balance from event_balances_by_payer($1)", [eventId]));
    const sum = (rows: Row[], payer: string, k: string) => rows.filter((r) => r.payer === payer).reduce((s, r) => s + n(r[k]), 0);

    // Package 1400 venue; travel 100 + add-on 450 client. Total 1950; paid 1200 (pending ignored).
    let rows = await bal(EV_UNCAT);
    assert.equal(sum(rows, "venue", "charges"), 1400);
    assert.equal(sum(rows, "client", "charges"), 550);
    assert.equal(sum(rows, "venue", "paid"), 1000);
    assert.equal(sum(rows, "client", "paid"), 200);
    assert.equal(sum(rows, "client", "balance") + sum(rows, "venue", "balance"), 1950 - 1200);
    assert.ok(rows.find((r) => r.payer === "venue")?.billing_partner_id);

    await db.exec(`update events set discount1_amount = 700 where id = '${EV_UNCAT}'`);
    rows = await bal(EV_UNCAT);
    assert.equal(sum(rows, "client", "charges"), 0);
    assert.equal(sum(rows, "venue", "charges"), 1250);
    await db.exec(`update events set discount1_amount = 0.33 where id = '${EV_UNCAT}'`);
    rows = await bal(EV_UNCAT);
    assert.equal(sum(rows, "client", "charges") + sum(rows, "venue", "charges"), 1949.67);
    await db.exec(`update events set discount1_amount = 0 where id = '${EV_UNCAT}'`);

    // A check on a normal event stays the client's.
    await db.exec(`insert into payments (event_id, amount, method, status) values ('${EV_NORMAL}', 500, 'Check', 'approved')`);
    rows = await bal(EV_NORMAL);
    assert.equal(sum(rows, "venue", "charges"), 0);
    assert.equal(sum(rows, "client", "paid"), 500);
    assert.equal(sum(rows, "client", "balance"), 1950);
  });

  it("venue_receivables lists the open Villa balance with partner + aging", async () => {
    const rows = await asUser(db, sales, () => q(db, "select event_id, open_balance, age_bucket from venue_receivables"));
    const r = rows.find((x) => x.event_id === EV_UNCAT);
    assert.ok(r, "expected EV_UNCAT receivable");
    assert.equal(n(r.open_balance), 400);
    assert.equal(r.age_bucket, "not_due");
  });

  it("RLS / grants: couples and field staff see no billing data or venue money", async () => {
    for (const who of [couple, field]) {
      const partners = await asUser(db, who, () => q(db, "select id from billing_partners"));
      const rules = await asUser(db, who, () => q(db, "select id from billing_payer_rules"));
      const orders = await asUser(db, who, () => q(db, "select id from billing_orders"));
      const recv = await asUser(db, who, () => q(db, "select event_id from venue_receivables"));
      assert.equal(partners.length + rules.length + orders.length + recv.length, 0, who);
      const balErr = await asUser(db, who, () => errorOf(() => db.query("select * from event_balances_by_payer($1)", [EV_UNCAT])));
      assert.ok(balErr && /not allowed|permission/i.test(balErr), balErr ?? "expected deny");
      const dryErr = await asUser(db, who, () => errorOf(() => db.query("select * from payer_model_dry_run()")));
      assert.ok(dryErr && /owner or admin|permission/i.test(dryErr), dryErr ?? "expected deny");
    }
    for (const fn of ["resolve_line_payer(uuid, text, uuid)", "resolve_line_payer_for(uuid, uuid, date, uuid, text, text, uuid)", "effective_line_payer(text, text, uuid, text, uuid)", "xos_session_actor()"]) {
      const r = await one(db, `select has_function_privilege('authenticated', 'public.${fn}', 'execute') as ok`);
      assert.equal(r?.ok, false, fn);
    }
    const anon = await one(db, "select has_table_privilege('anon', 'public.billing_partners', 'select') as ok");
    assert.equal(anon?.ok, false);
  });

  it("only owner/admin edit partners and rules; office staff can read them and manage POs", async () => {
    const salesRead = await asUser(db, sales, () => q(db, "select id from billing_partners"));
    assert.equal(salesRead.length, 1);
    const salesWrite = await asUser(db, sales, () =>
      errorOf(() => db.query("insert into billing_partners (kind, name) values ('planner', 'Nope')")),
    );
    assert.ok(salesWrite && /row-level security|permission/i.test(salesWrite), salesWrite ?? "expected deny");
    const salesUpdate = await asUser(db, sales, () => q(db, "update billing_payer_rules set priority = 1 returning id"));
    assert.equal(salesUpdate.length, 0);
    const masterWrite = await asUser(db, master, () =>
      q(db, "insert into billing_partners (kind, name, is_active) values ('planner', 'Planner Co', false) returning id"),
    );
    assert.equal(masterWrite.length, 1);
    const partner = (await one(db, "select id from billing_partners where venue_id = $1", [VENUE]))?.id;
    const po = await asUser(db, sales, () =>
      q(db, "insert into billing_orders (event_id, billing_partner_id, po_number) values ($1, $2, 'PO-1') returning id", [EV_UNCAT, partner]),
    );
    assert.equal(po.length, 1);
    const dup = await asUser(db, sales, () =>
      errorOf(() => db.query("insert into billing_orders (event_id, billing_partner_id, po_number) values ($1, $2, 'PO-1')", [EV_UNCAT, partner])),
    );
    assert.ok(dup && /duplicate|unique/i.test(dup), dup ?? "expected unique violation");
  });

  it("dry run is STABLE, owner/admin only, and writes nothing", async () => {
    const fn = await one(db, "select provolatile from pg_proc where proname = 'payer_model_dry_run'");
    assert.equal(fn?.provolatile, "s");
    const before = await one(db, `select
      (select count(*) from events where package_payer is not null) e,
      (select count(*) from event_addons where payer is not null) a,
      (select count(*) from payments where payer is not null) p`);
    const salesErr = await asUser(db, sales, () => errorOf(() => db.query("select * from payer_model_dry_run()")));
    assert.ok(salesErr, "salesperson must not run the dry run");
    const rows = await asUser(db, master, () => q(db, "select section, event_id, proposed_payer from payer_model_dry_run()"));
    const at = (section: string, ev: string) => rows.filter((r) => r.section === section && r.event_id === ev);
    assert.equal(at("venue_paid_package", EV_LEGACY).length, 1);
    assert.equal(at("venue_paid_addon_client", EV_LEGACY).length, 1);
    assert.equal(at("check_payment_venue", EV_LEGACY).length, 1);
    assert.equal(at("electronic_payment_client", EV_LEGACY).length, 1);
    assert.equal(at("cash_review", EV_LEGACY).length, 1);
    assert.equal(at("odd_venue_review", EV_LEGACY_ODD).length, 1);
    assert.equal(at("check_review_no_partner", EV_LEGACY_ODD).length, 1);
    assert.equal(at("venue_paid_package", EV_LEGACY_ODD).length, 0);
    const after = await one(db, `select
      (select count(*) from events where package_payer is not null) e,
      (select count(*) from event_addons where payer is not null) a,
      (select count(*) from payments where payer is not null) p`);
    assert.deepEqual(after, before);
    // STABLE functions cannot write: a write inside one is rejected by Postgres.
    const ro = await errorOf(() => db.exec("begin read only; select count(*) from payer_model_dry_run(); commit;"));
    await db.exec("rollback").catch(() => {});
    assert.equal(ro, null);
  });

  it("backfill lives outside migrations, runs in one transaction, tags what the dry run listed, and is idempotent", async () => {
    assert.ok(!forwardMigrationFiles().some((f) => /backfill|tag_lines/i.test(f)));
    assert.match(backfillSql, /^\s*begin;/m);
    assert.match(backfillSql, /^\s*commit;/m);

    await db.exec(backfillSql);
    const ev = await one(db, "select package_payer, package_payer_source, package_billing_partner_id, fees_payer from events where id = $1", [EV_LEGACY]);
    assert.equal(ev?.package_payer, "venue");
    assert.equal(ev?.package_payer_source, "backfill");
    assert.ok(ev?.package_billing_partner_id);
    assert.equal(ev?.fees_payer, "client");
    const odd = await one(db, "select package_payer from events where id = $1", [EV_LEGACY_ODD]);
    assert.equal(odd?.package_payer, null, "odd venue left for review");
    const pays = await q(db, "select method, payer from payments where event_id = $1 order by amount desc", [EV_LEGACY]);
    assert.deepEqual(pays.map((p) => [p.method, p.payer]), [
      ["Check", "venue"],
      ["Zelle - Xpess Acct", "client"],
      ["Cash", null],
    ]);
    const oddCheck = await one(db, "select payer from payments where event_id = $1", [EV_LEGACY_ODD]);
    assert.equal(oddCheck?.payer, null);
    const addon = await one(db, "select payer, payer_source from event_addons where event_id = $1", [EV_LEGACY]);
    assert.equal(addon?.payer, "client");
    assert.equal(addon?.payer_source, "backfill");

    const snapshot = async () =>
      q(db, "select id, payer, payer_source, overridden_at from payments union all select id, payer, payer_source, overridden_at from event_addons order by 1");
    const first = await snapshot();
    await db.exec(backfillSql);
    assert.deepEqual(await snapshot(), first, "second run changes nothing");

    // Balances after backfill still add up for the legacy event: 1400 + 450 total, 1900 approved.
    const rows = await asServiceRole(db, () => q(db, "select payer, balance from event_balances_by_payer($1)", [EV_LEGACY]));
    const total = rows.reduce((s, r) => s + n(r.balance), 0);
    assert.equal(Math.round(total * 100) / 100, 1850 - 1900);
  });

  it("backfill refuses to run without an active venue partner and rolls back", async () => {
    await db.exec("update billing_partners set is_active = false where venue_id is not null");
    const err = await errorOf(() => db.exec(backfillSql));
    await db.exec("rollback").catch(() => {});
    assert.ok(err && /no active venue billing partner/.test(err), err ?? "expected guard");
    await db.exec("update billing_partners set is_active = true where venue_id is not null");
  });
});
