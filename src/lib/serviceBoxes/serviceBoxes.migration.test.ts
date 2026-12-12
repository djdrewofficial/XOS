/* Replays migrations through 00263 and checks service boxes: seed, addon
   category mapping, package_items RLS, dry-run RPCs, and empty-only backfill
   idempotency. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { asServiceRole, asUser, errorOf, forwardMigrationFiles, replayMigrations } from "../pgReplay.testkit.ts";
import { SERVICE_CATEGORY_IDS } from "./ids.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const migrationSql = readFileSync(join(root, "supabase/migrations/00263_service_boxes.sql"), "utf8");
const itemsBackfill = readFileSync(join(root, "supabase/backfills/package_items_villa_toscana.sql"), "utf8");
const dupBackfill = readFileSync(join(root, "supabase/backfills/duplicate_toscana_xpress_cleanup.sql"), "utf8");

const VENUE = "ed69948b-54d6-4371-a36a-f20e5f496a0a";
const CAT = "f70e6042-f9e0-4146-a0be-2bb882cd8f49";
const UNCAT_PKG = "06788a47-21e8-4c45-95e4-cb4bc3d4a5b1";
const ARCHIVE_PKG = "1bcdc372-8504-46a0-ba5b-d746d69e403e";
const XPERIENCE = "006a8d46-9e3d-4b6f-9252-581ebb7eba1d";
const PLUS = "98991e22-9cb1-4c4f-b88a-577a12b49d0f";
const ADDON_SPARKS = "0a000000-0000-4000-8000-0000000000aa";
const ADDON_LIGHT = "0a000000-0000-4000-8000-0000000000bb";
const EV_KEEP = "e6000000-0000-4000-8000-000000000001";
const EV_ARCHIVE = "e6000000-0000-4000-8000-000000000002";

const sales = "33333333-3333-4333-8333-333333333333";
const master = "44444444-4444-4444-8444-444444444444";
const empSales = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const empMaster = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

type Row = Record<string, unknown>;
const q = async (db: PGlite, sql: string, params: unknown[] = []) => (await db.query<Row>(sql, params)).rows;
const one = async (db: PGlite, sql: string, params: unknown[] = []) => (await q(db, sql, params))[0];
const n = (v: unknown) => Number(v ?? 0);

describe("service boxes SQL (00263 / backfills)", { timeout: 240_000 }, () => {
  let db: PGlite;

  before(async () => {
    assert.ok(forwardMigrationFiles().some((f) => f.startsWith("00263")));
    db = await replayMigrations();
    await db.exec(`
      insert into auth.users (id, email) values
        ('${sales}', 'sales@example.com'), ('${master}', 'master@example.com')
      on conflict (id) do nothing;
      insert into employees (id, first_name, last_name, email, permission_tier, auth_user_id, is_active) values
        ('${empSales}', 'Sales', 'Rep', 'sales@example.com', 'salesperson', '${sales}', true),
        ('${empMaster}', 'Drew', 'Owner', 'master@example.com', 'master_admin', '${master}', true)
      on conflict (id) do update set auth_user_id = excluded.auth_user_id, permission_tier = excluded.permission_tier;
      insert into accounts (auth_user_id, account_type, client_id, employee_id) values
        ('${sales}', 'staff', null, '${empSales}'),
        ('${master}', 'staff', null, '${empMaster}')
      on conflict (auth_user_id) do update set account_type = excluded.account_type, employee_id = excluded.employee_id;

      insert into venues (id, name) values ('${VENUE}', 'Villa Toscana Miami')
        on conflict (id) do nothing;
      insert into package_categories (id, name) values ('${CAT}', 'Villa Toscana Packages (phase6)')
        on conflict (id) do update set name = excluded.name;
      insert into packages (id, name, default_price, category_id, description, is_active) values
        ('${UNCAT_PKG}', 'Toscana Xpress Package', 1400, null,
         'Ceremony (1 hour)\nProfessional DJ/MC\n2 cold spark machines', true),
        ('${ARCHIVE_PKG}', 'Toscana Xpress Package (archive)', 1400, '${CAT}',
         'Professional DJ/MC 5.5 Hours\nSimple Dance Floor Lighting\n2 Cold Spark Machines', true),
        ('${XPERIENCE}', 'Toscana Xperience Package', 2450, '${CAT}',
         'Ceremony\nDJ/MC\nDigital photo booth\nDancing on the Clouds', true),
        ('${PLUS}', 'Toscana Xperience Plus Package', 3450, '${CAT}',
         'Ceremony\nClub Style Lighting\nLux photo booth', true)
      on conflict (id) do update set
        description = excluded.description,
        category_id = excluded.category_id,
        is_active = true,
        name = excluded.name;

      -- Production category names; 00263 is re-applied below to map them.
      insert into addon_categories (name, sort_order, is_active) values
        ('Effects', 0, true), ('Special FX Add-ons', 0, true), ('Lighting Add-ons', 0, true),
        ('Photo-Booth''s', 0, true), ('Karaoke', 0, true), ('Rentals', 0, true),
        ('Discontinued', 0, true), ('Event Customization Add-ons', 0, true)
      on conflict (name) do update set service_category_id = null;

      insert into addons (id, name, default_price) values
        ('${ADDON_SPARKS}', 'Cold Sparks', 0),
        ('${ADDON_LIGHT}', 'Basic Dance Floor Lighting', 0)
      on conflict (id) do nothing;
      insert into package_addon_defaults (package_id, addon_id, quantity) values
        ('${ARCHIVE_PKG}', '${ADDON_SPARKS}', 2),
        ('${ARCHIVE_PKG}', '${ADDON_LIGHT}', 1);
    `);
  });

  it("00263 is additive and seeds five service categories by fixed id", async () => {
    assert.doesNotMatch(migrationSql, /\bdrop\s+(table|column)\b/i);
    const rows = await q(db, "select id, name, slug, sort_order from service_categories order by sort_order");
    assert.equal(rows.length, 5);
    assert.equal(rows[0]?.id, SERVICE_CATEGORY_IDS.djMc);
    assert.equal(rows[0]?.name, "DJ & MC");
    assert.equal(rows[4]?.id, SERVICE_CATEGORY_IDS.fees);
  });

  it("migrations are idempotent: 00263 re-applies cleanly", async () => {
    await db.exec(migrationSql);
    const rows = await q(db, "select count(*)::int as n from service_categories");
    assert.equal(n(rows[0]?.n), 5);
  });

  it("maps unambiguous addon_categories by name and leaves the rest null", async () => {
    await db.exec(migrationSql);
    const rows = await q(db, "select name, service_category_id from addon_categories");
    const cat = (name: string) => rows.find((r) => r.name === name)?.service_category_id ?? null;
    assert.equal(cat("Effects"), SERVICE_CATEGORY_IDS.specialEffects);
    assert.equal(cat("Special FX Add-ons"), SERVICE_CATEGORY_IDS.specialEffects);
    assert.equal(cat("Lighting Add-ons"), SERVICE_CATEGORY_IDS.lighting);
    assert.equal(cat("Photo-Booth's"), SERVICE_CATEGORY_IDS.photoBooth);
    assert.equal(cat("Karaoke"), SERVICE_CATEGORY_IDS.djMc);
    assert.equal(cat("Rentals"), null);
    assert.equal(cat("Discontinued"), null);
    assert.equal(cat("Event Customization Add-ons"), null);
  });

  it("re-applying 00263 keeps an owner's mapping and box edits", async () => {
    await db.exec(`
      update addon_categories set service_category_id = '${SERVICE_CATEGORY_IDS.fees}' where name = 'Rentals';
      update addon_categories set service_category_id = '${SERVICE_CATEGORY_IDS.djMc}' where name = 'Effects';
      update service_categories set name = 'DJ, MC & Ceremony', sort_order = 5 where id = '${SERVICE_CATEGORY_IDS.djMc}';
    `);
    await db.exec(migrationSql);
    const rentals = await one(db, "select service_category_id from addon_categories where name = 'Rentals'");
    const effects = await one(db, "select service_category_id from addon_categories where name = 'Effects'");
    const dj = await one(db, "select name, sort_order from service_categories where id = $1", [SERVICE_CATEGORY_IDS.djMc]);
    assert.equal(rentals?.service_category_id, SERVICE_CATEGORY_IDS.fees);
    assert.equal(effects?.service_category_id, SERVICE_CATEGORY_IDS.djMc);
    assert.equal(dj?.name, "DJ, MC & Ceremony");
    assert.equal(n(dj?.sort_order), 5);
    await db.exec(`
      update addon_categories set service_category_id = null where name = 'Rentals';
      update addon_categories set service_category_id = '${SERVICE_CATEGORY_IDS.specialEffects}' where name = 'Effects';
      update service_categories set name = 'DJ & MC', sort_order = 10 where id = '${SERVICE_CATEGORY_IDS.djMc}';
    `);
  });

  it("anon has no access to service boxes tables or dry-runs", async () => {
    const anonRead = await errorOf(() => asUser(db, null, async () => q(db, "select id from package_items limit 1")));
    assert.match(anonRead ?? "", /permission|denied/i);
    const anonDry = await errorOf(() => asUser(db, null, async () => q(db, "select package_items_villa_dry_run()")));
    assert.match(anonDry ?? "", /permission|denied/i);
  });

  it("RLS: office staff can read package_items; only owner/admin can write", async () => {
    await asUser(db, master, async () => {
      await db.exec(`
        insert into package_items (package_id, service_category_id, name, quantity, sort_order)
        values ('${UNCAT_PKG}', '${SERVICE_CATEGORY_IDS.djMc}', 'DJ/MC', 1, 10)
      `);
    });

    const salesRead = await asUser(db, sales, async () =>
      q(db, "select name from package_items where package_id = $1", [UNCAT_PKG]),
    );
    assert.equal(salesRead.length, 1);

    const salesWrite = await errorOf(() =>
      asUser(db, sales, async () => {
        await db.exec(`
          insert into package_items (package_id, service_category_id, name, quantity, sort_order)
          values ('${UNCAT_PKG}', '${SERVICE_CATEGORY_IDS.fees}', 'Nope', 1, 99)
        `);
      }),
    );
    assert.match(salesWrite ?? "", /policy|permission|denied/i);

    await asUser(db, master, async () => {
      await db.exec(`delete from package_items where package_id = '${UNCAT_PKG}'`);
    });
  });

  it("dry-run RPCs are owner/admin only and read-only shaped", async () => {
    const denied = await errorOf(() =>
      asUser(db, sales, async () => {
        await db.query("select package_items_villa_dry_run()");
      }),
    );
    assert.match(denied ?? "", /owner\/admin|exception|policy|permission/i);

    const dry = await asUser(db, master, async () => {
      const r = await one(db, "select package_items_villa_dry_run() as j");
      return r?.j as Record<string, unknown>;
    });
    assert.ok(dry && typeof dry === "object");
    assert.ok(Array.isArray(dry.packages));

    const dup = await asUser(db, master, async () => {
      const r = await one(db, "select duplicate_toscana_xpress_dry_run() as j");
      return r?.j as Record<string, unknown>;
    });
    assert.equal((dup.keep as { id: string }).id, UNCAT_PKG);
    assert.equal((dup.archive as { id: string }).id, ARCHIVE_PKG);

    const viaServiceRole = await asServiceRole(db, async () => one(db, "select package_items_villa_dry_run() as j"));
    assert.ok(Array.isArray((viaServiceRole?.j as { packages?: unknown }).packages));
    const viaSqlEditor = await one(db, "select duplicate_toscana_xpress_dry_run() as j");
    assert.equal(((viaSqlEditor?.j as { keep: { id: string } }).keep).id, UNCAT_PKG);
  });

  it("package_items backfill only fills empty packages and is idempotent", async () => {
    await asServiceRole(db, async () => {
      await db.exec(itemsBackfill);
      await db.exec(itemsBackfill);
    });
    const counts = await q(
      db,
      `select package_id, count(*)::int as n from package_items
       where package_id in ($1,$2,$3) group by package_id order by package_id`,
      [UNCAT_PKG, XPERIENCE, PLUS],
    );
    assert.ok(counts.every((r) => n(r.n) > 0));
    const total = await one(db, "select count(*)::int as n from package_items");
    await asServiceRole(db, async () => {
      await db.exec(itemsBackfill);
    });
    const total2 = await one(db, "select count(*)::int as n from package_items");
    assert.equal(n(total2?.n), n(total?.n));
  });

  it("duplicate package cleanup categorizes keep, moves defaults, deactivates archive", async () => {
    // Seed the Phase 5 Villa rules against the fixture rows (00262 skips when they are missing).
    await db.exec(readFileSync(join(root, "supabase/migrations/00262_payer_model_seed.sql"), "utf8"));
    await db.exec(`insert into events (id, event_date, venue_id, package_id) values
      ('${EV_KEEP}', '2027-03-06', '${VENUE}', '${UNCAT_PKG}') on conflict (id) do nothing`);
    const resolveKeep = () =>
      asServiceRole(db, () =>
        one(
          db,
          "select payer, rule_notes from resolve_line_payer_for($1, null, '2027-03-06', $2, 'auto', 'package')",
          [VENUE, UNCAT_PKG],
        ),
      );
    const before = await resolveKeep();
    assert.equal(before?.payer, "venue");
    assert.equal(before?.rule_notes, "seed:villa-uncategorized-toscana-xpress");
    const eventsBefore = await one(db, "select count(*)::int as n from events where package_id = $1", [UNCAT_PKG]);

    await asServiceRole(db, async () => {
      await db.exec(dupBackfill);
      await db.exec(dupBackfill);
    });
    const keep = await one(db, "select category_id, is_active from packages where id = $1", [UNCAT_PKG]);
    const arch = await one(db, "select is_active from packages where id = $1", [ARCHIVE_PKG]);
    assert.equal(keep?.category_id, CAT);
    assert.equal(keep?.is_active, true);
    assert.equal(arch?.is_active, false);

    const defaults = await q(
      db,
      "select addon_id, quantity from package_addon_defaults where package_id = $1 order by addon_id",
      [UNCAT_PKG],
    );
    assert.equal(defaults.length, 2);
    const leftOnArchive = await one(
      db,
      "select count(*)::int as n from package_addon_defaults where package_id = $1",
      [ARCHIVE_PKG],
    );
    assert.equal(n(leftOnArchive?.n), 0);

    // Phase 5 payer still resolves to the venue — now through the category rule.
    const after = await resolveKeep();
    assert.equal(after?.payer, "venue");
    assert.equal(after?.rule_notes, "seed:villa-category-packages");
    // Events are never repointed.
    const eventsAfter = await one(db, "select count(*)::int as n from events where package_id = $1", [UNCAT_PKG]);
    assert.equal(n(eventsAfter?.n), n(eventsBefore?.n));
    const onArchive = await one(db, "select count(*)::int as n from events where package_id = $1", [ARCHIVE_PKG]);
    assert.equal(n(onArchive?.n), 0);
  });

  it("duplicate cleanup aborts without changes when the archive package has events", async () => {
    await db.exec(`
      update packages set is_active = true where id = '${ARCHIVE_PKG}';
      insert into events (id, event_date, venue_id, package_id) values
        ('${EV_ARCHIVE}', '2027-04-10', '${VENUE}', '${ARCHIVE_PKG}');
    `);
    const err = await errorOf(() => db.exec(dupBackfill));
    await db.exec("rollback");
    assert.match(err ?? "", /still has 1 events/);
    const arch = await one(db, "select is_active from packages where id = $1", [ARCHIVE_PKG]);
    assert.equal(arch?.is_active, true);
    await db.exec(`delete from events where id = '${EV_ARCHIVE}'; update packages set is_active = false where id = '${ARCHIVE_PKG}';`);
  });
});
