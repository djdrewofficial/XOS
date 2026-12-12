/* Replays migrations through 00264 and checks gear-by-case: seed ids, additive
   columns (no invented gear_type_id), flag-gated sync that keeps manuals,
   same-case/same-date conflict + owner override, availability/shortage math,
   and RLS / security-definer gates. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { asServiceRole, asUser, errorOf, forwardMigrationFiles, replayMigrations } from "../pgReplay.testkit.ts";
import { GEAR_TYPE_IDS, GEAR_TYPE_SEED } from "./ids.ts";
import { isGearCaseOverdue } from "./overdue.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const migrationSql = readFileSync(join(root, "supabase/migrations/00264_gear_by_case.sql"), "utf8");

const PKG = "0b000000-0000-4000-8000-0000000000aa";
const ADDON = "0a000000-0000-4000-8000-0000000000aa";
const SYS_A = "c1000000-0000-4000-8000-000000000001";
const SYS_B = "c1000000-0000-4000-8000-000000000002";
const SYS_REPAIR = "c1000000-0000-4000-8000-000000000003";
const ITEM_OLD = "c2000000-0000-4000-8000-000000000001";
const EV_A = "e7000000-0000-4000-8000-000000000001";
const EV_B = "e7000000-0000-4000-8000-000000000002";
const EV_OTHER = "e7000000-0000-4000-8000-000000000003";
const EVENT_DATE = "2027-09-18";

const couple = "11111111-1111-4111-8111-111111111111";
const field = "22222222-2222-4222-8222-222222222222";
const sales = "33333333-3333-4333-8333-333333333333";
const master = "44444444-4444-4444-8444-444444444444";
const empField = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const empSales = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const empMaster = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const clientId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

type Row = Record<string, unknown>;
const q = async (db: PGlite, sql: string, params: unknown[] = []) => (await db.query<Row>(sql, params)).rows;
const one = async (db: PGlite, sql: string, params: unknown[] = []) => (await q(db, sql, params))[0];
const n = (v: unknown) => Number(v ?? 0);

describe("gear by case SQL (00264)", { timeout: 240_000 }, () => {
  let db: PGlite;

  before(async () => {
    assert.ok(forwardMigrationFiles().some((f) => f.startsWith("00264")));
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

      insert into packages (id, name, default_price) values ('${PKG}', 'Gear Demo Package', 2000)
        on conflict (id) do nothing;
      insert into addons (id, name, default_price) values ('${ADDON}', 'Cold Sparks', 300)
        on conflict (id) do nothing;

      -- Existing catalog rows: migration must leave gear_type_id null.
      insert into equipment_systems (id, name, qr_code, is_active)
        values ('${SYS_A}', 'Uplight Case A', 'XS-GBA001', true),
               ('${SYS_B}', 'Uplight Case B', 'XS-GBA002', true),
               ('${SYS_REPAIR}', 'Uplight Case Repair', 'XS-GBA003', true)
        on conflict (id) do nothing;
      insert into equipment_items (id, name, qr_code, is_active)
        values ('${ITEM_OLD}', 'Loose Cable', 'XI-GBA001', true)
        on conflict (id) do nothing;

      insert into events (id, name, client_id, event_date, package_id)
      values
        ('${EV_A}', 'Gear Event A', '${clientId}', '${EVENT_DATE}', '${PKG}'),
        ('${EV_B}', 'Gear Event B', '${clientId}', '${EVENT_DATE}', '${PKG}'),
        ('${EV_OTHER}', 'Other Day', '${clientId}', '2027-09-19', '${PKG}')
      on conflict (id) do nothing;

      -- Field DJ assigned only to EV_A.
      insert into event_staff (event_id, employee_id, role)
        values ('${EV_A}', '${empField}', 'DJ')
      on conflict do nothing;
    `);
  });

  it("00264 is additive: no DROP table/column in the SQL file", () => {
    assert.doesNotMatch(migrationSql, /\bdrop\s+(table|column)\b/i);
  });

  it("applying 00264 over existing data leaves equipment / event rows untouched", async () => {
    const old = await replayMigrations({ through: "00263" });
    await old.exec(`
      insert into equipment_systems (id, name, qr_code, is_active) values ('${SYS_A}', 'Old Case', 'XS-OLD1', true);
      insert into events (id, name, event_date) values ('${EV_A}', 'Old A', '${EVENT_DATE}'), ('${EV_B}', 'Old B', '${EVENT_DATE}');
      insert into event_equipment (event_id, system_id, quantity) values ('${EV_A}', '${SYS_A}', 1), ('${EV_B}', '${SYS_A}', 1);
    `);
    const snapshot = async () =>
      JSON.stringify([
        await q(old, "select id, name, qr_code, is_active from equipment_systems order by id"),
        await q(old, "select id, event_id, system_id, quantity, packed from event_equipment order by id"),
        await q(old, "select id, name, event_date, package_id from events order by id"),
      ]);
    const before = await snapshot();
    await old.exec(migrationSql);
    assert.equal(await snapshot(), before);
    const sys = await one(old, "select gear_type_id, status, contents_qty from equipment_systems where id = $1", [SYS_A]);
    assert.deepEqual([sys?.gear_type_id, sys?.status, sys?.contents_qty], [null, null, null]);
    // A pre-existing same-day pair is not rewritten, and can still be edited.
    await old.exec("update company_settings set event_page_v2 = true where id = true");
    assert.equal(await errorOf(() => old.exec(`update event_equipment set packed = true where system_id = '${SYS_A}'`)), null);
    await old.close();
  });

  it("seeds 8 gear types by fixed GEAR_TYPE_IDS", async () => {
    const rows = await q(db, "select id, name, unit, sort_order from gear_types order by sort_order");
    assert.equal(rows.length, 8);
    for (let i = 0; i < GEAR_TYPE_SEED.length; i++) {
      assert.equal(rows[i]?.id, GEAR_TYPE_SEED[i]!.id);
      assert.equal(rows[i]?.name, GEAR_TYPE_SEED[i]!.name);
      assert.equal(rows[i]?.unit, GEAR_TYPE_SEED[i]!.unit);
      assert.equal(n(rows[i]?.sort_order), GEAR_TYPE_SEED[i]!.sort_order);
    }
    assert.equal(rows[0]?.id, GEAR_TYPE_IDS.uplights);
    assert.equal(rows[7]?.id, GEAR_TYPE_IDS.photoBoothKit);
  });

  it("migrations are idempotent: 00264 re-applies cleanly", async () => {
    await db.exec(migrationSql);
    const rows = await one(db, "select count(*)::int as n from gear_types");
    assert.equal(n(rows?.n), 8);
  });

  it("does not invent gear_type_id on existing equipment_systems/items", async () => {
    const systems = await q(
      db,
      "select id, gear_type_id, status from equipment_systems where id = any($1)",
      [[SYS_A, SYS_B, SYS_REPAIR]],
    );
    assert.equal(systems.length, 3);
    assert.ok(systems.every((r) => r.gear_type_id === null));
    const item = await one(db, "select gear_type_id from equipment_items where id = $1", [ITEM_OLD]);
    assert.equal(item?.gear_type_id, null);
  });

  it("sync_event_gear_requirements skips when event_page_v2 is false; when true upserts and keeps manuals; second sync is idempotent", async () => {
    await db.exec("update company_settings set event_page_v2 = false where id = true");
    const skipped = await asServiceRole(db, () =>
      one(db, "select sync_event_gear_requirements($1) as j", [EV_A]),
    );
    assert.equal((skipped?.j as { skipped?: boolean })?.skipped, true);
    assert.equal(
      n((await one(db, "select count(*)::int as n from event_gear_requirements where event_id = $1", [EV_A]))?.n),
      0,
    );

    await db.exec(`
      insert into package_equipment_defaults (package_id, gear_type_id, quantity, service_category_id)
      values ('${PKG}', '${GEAR_TYPE_IDS.uplights}', 10, null)
      on conflict do nothing;
      insert into addon_equipment_defaults (addon_id, gear_type_id, quantity)
      values ('${ADDON}', '${GEAR_TYPE_IDS.coldSpark}', 1)
      on conflict do nothing;
      insert into event_addons (event_id, addon_id, quantity)
      values ('${EV_A}', '${ADDON}', 2)
      on conflict do nothing;
      update company_settings set event_page_v2 = true where id = true;
    `);

    const first = await asServiceRole(db, () =>
      one(db, "select sync_event_gear_requirements($1) as j", [EV_A]),
    );
    assert.equal((first?.j as { skipped?: boolean })?.skipped, false);
    assert.equal(n((first?.j as { upserted?: number })?.upserted), 2);

    await asUser(db, sales, async () => {
      await db.exec(`
        insert into event_gear_requirements (event_id, gear_type_id, quantity, source)
        values ('${EV_A}', '${GEAR_TYPE_IDS.speaker}', 2, 'manual')
      `);
    });

    // Change package qty and re-sync: manuals must survive; package row updates.
    await db.exec(`
      update package_equipment_defaults set quantity = 12
      where package_id = '${PKG}' and gear_type_id = '${GEAR_TYPE_IDS.uplights}'
    `);
    const second = await asServiceRole(db, () =>
      one(db, "select sync_event_gear_requirements($1) as j", [EV_A]),
    );
    assert.equal(n((second?.j as { manual_kept?: number })?.manual_kept), 1);
    // Only the package row changed (10 → 12); the addon row is left as is.
    assert.equal(n((second?.j as { upserted?: number })?.upserted), 1);

    const rows = await q(
      db,
      `select gear_type_id, quantity, source from event_gear_requirements
       where event_id = $1 order by source, gear_type_id`,
      [EV_A],
    );
    assert.equal(rows.length, 3);
    const pkg = rows.find((r) => r.source === "package");
    const addon = rows.find((r) => r.source === "addon");
    const manual = rows.find((r) => r.source === "manual");
    assert.equal(pkg?.gear_type_id, GEAR_TYPE_IDS.uplights);
    assert.equal(n(pkg?.quantity), 12);
    assert.equal(addon?.gear_type_id, GEAR_TYPE_IDS.coldSpark);
    assert.equal(n(addon?.quantity), 2); // 1 * event addon qty 2
    assert.equal(manual?.gear_type_id, GEAR_TYPE_IDS.speaker);
    assert.equal(n(manual?.quantity), 2);

    const snap = await q(
      db,
      `select id, gear_type_id, quantity, source, venue_provides
       from event_gear_requirements where event_id = $1 order by id`,
      [EV_A],
    );
    const third = await asServiceRole(db, () =>
      one(db, "select sync_event_gear_requirements($1) as j", [EV_A]),
    );
    assert.equal(n((third?.j as { manual_kept?: number })?.manual_kept), 1);
    const snap2 = await q(
      db,
      `select id, gear_type_id, quantity, source, venue_provides
       from event_gear_requirements where event_id = $1 order by id`,
      [EV_A],
    );
    // Idempotent: identical rows, ids included (auto rows are upserted, not recreated).
    assert.equal(n((third?.j as { upserted?: number })?.upserted), 0);
    assert.deepEqual(
      snap2.map((r) => [r.id, r.gear_type_id, n(r.quantity), r.source, r.venue_provides]),
      snap.map((r) => [r.id, r.gear_type_id, n(r.quantity), r.source, r.venue_provides]),
    );
  });

  it("same system_id on two events same date is blocked; owner override works; salesperson override fails", async () => {
    await db.exec(`
      update equipment_systems
      set gear_type_id = '${GEAR_TYPE_IDS.uplights}', contents_qty = 10, status = 'active'
      where id in ('${SYS_A}', '${SYS_B}');
      update equipment_systems
      set gear_type_id = '${GEAR_TYPE_IDS.uplights}', contents_qty = 10, status = 'in_repair'
      where id = '${SYS_REPAIR}';
    `);

    await asUser(db, master, async () => {
      await db.exec(`
        insert into event_equipment (event_id, system_id, quantity)
        values ('${EV_A}', '${SYS_A}', 1)
      `);
    });

    const blocked = await errorOf(() =>
      asUser(db, master, async () => {
        await db.exec(`
          insert into event_equipment (event_id, system_id, quantity)
          values ('${EV_B}', '${SYS_A}', 1)
        `);
      }),
    );
    assert.match(blocked ?? "", /Case already assigned|23514/i);

    const salesOverride = await errorOf(() =>
      asUser(db, sales, async () => {
        await db.exec(`
          insert into event_equipment (event_id, system_id, quantity, double_book_override_reason)
          values ('${EV_B}', '${SYS_A}', 1, 'Sales says ok')
        `);
      }),
    );
    assert.match(salesOverride ?? "", /owner\/admin|42501|permission/i);

    const ok = await errorOf(() =>
      asUser(db, master, async () => {
        await db.exec(`
          insert into event_equipment (event_id, system_id, quantity, double_book_override_reason)
          values ('${EV_B}', '${SYS_A}', 1, 'Both rooms need the same rack')
        `);
      }),
    );
    assert.equal(ok, null);

    const log = await one(
      db,
      `select action from event_logs
       where event_id = $1 and action ilike '%double-book%'
       order by created_at desc limit 1`,
      [EV_B],
    );
    assert.match(String(log?.action ?? ""), /Both rooms need the same rack/);
  });

  it("gear_availability / gear_shortages math from active case contents_qty vs demand", async () => {
    // Capacity: SYS_A + SYS_B = 20; SYS_REPAIR excluded. Assigned: SYS_A on EV_A and EV_B
    // (same case counted once per assignment row → 10+10=20 assigned for the day).
    const avail = await asUser(db, sales, () =>
      q(
        db,
        `select gear_type_id, capacity, assigned, free
         from gear_availability($1::date)
         where gear_type_id = $2`,
        [EVENT_DATE, GEAR_TYPE_IDS.uplights],
      ),
    );
    assert.equal(avail.length, 1);
    assert.equal(n(avail[0]?.capacity), 20);
    assert.equal(n(avail[0]?.assigned), 20);
    assert.equal(n(avail[0]?.free), 0);

    // Demand: EV_A needs 12 uplights (venue_provides false). Only one event has requirements.
    const short = await asUser(db, sales, () =>
      q(
        db,
        `select gear_type_id, needed, capacity, short_by
         from gear_shortages($1::date)
         where gear_type_id = $2`,
        [EVENT_DATE, GEAR_TYPE_IDS.uplights],
      ),
    );
    // 12 needed vs 20 capacity → no shortage for uplights from EV_A alone.
    assert.equal(short.length, 0);

    // Push demand above capacity via a second event's requirements.
    await asUser(db, sales, async () => {
      await db.exec(`
        insert into event_gear_requirements (event_id, gear_type_id, quantity, source)
        values ('${EV_B}', '${GEAR_TYPE_IDS.uplights}', 15, 'manual')
      `);
    });
    const short2 = await asUser(db, master, () =>
      q(
        db,
        `select needed, capacity, short_by from gear_shortages($1::date)
         where gear_type_id = $2`,
        [EVENT_DATE, GEAR_TYPE_IDS.uplights],
      ),
    );
    assert.equal(short2.length, 1);
    assert.equal(n(short2[0]?.needed), 27); // 12 + 15
    assert.equal(n(short2[0]?.capacity), 20);
    assert.equal(n(short2[0]?.short_by), 7);

    // venue_provides does not count toward needed.
    await asUser(db, sales, async () => {
      await db.exec(`
        update event_gear_requirements set venue_provides = true
        where event_id = '${EV_B}' and gear_type_id = '${GEAR_TYPE_IDS.uplights}'
      `);
    });
    const short3 = await asUser(db, sales, () =>
      q(
        db,
        `select needed, short_by from gear_shortages($1::date) where gear_type_id = $2`,
        [EVENT_DATE, GEAR_TYPE_IDS.uplights],
      ),
    );
    assert.equal(short3.length, 0);
  });

  it("RLS: anon denied; office read/write; field reads assigned events only; couples get nothing", async () => {
    const anonTypes = await errorOf(() => asUser(db, null, () => q(db, "select id from gear_types limit 1")));
    assert.match(anonTypes ?? "", /permission|denied/i);
    const anonReq = await errorOf(() =>
      asUser(db, null, () => q(db, "select id from event_gear_requirements limit 1")),
    );
    assert.match(anonReq ?? "", /permission|denied/i);

    const officeTypes = await asUser(db, sales, () => q(db, "select id from gear_types"));
    assert.equal(officeTypes.length, 8);
    const officeWrite = await errorOf(() =>
      asUser(db, sales, async () => {
        await db.exec(`
          insert into event_gear_requirements (event_id, gear_type_id, quantity, source)
          values ('${EV_OTHER}', '${GEAR_TYPE_IDS.djRack}', 1, 'manual')
        `);
      }),
    );
    assert.equal(officeWrite, null);

    const fieldAssigned = await asUser(db, field, () =>
      q(db, "select event_id from event_gear_requirements where event_id = $1", [EV_A]),
    );
    assert.ok(fieldAssigned.length >= 1);
    const fieldOther = await asUser(db, field, () =>
      q(db, "select event_id from event_gear_requirements where event_id = $1", [EV_OTHER]),
    );
    assert.equal(fieldOther.length, 0);
    const fieldTypes = await asUser(db, field, () => q(db, "select id from gear_types"));
    assert.equal(fieldTypes.length, 0);
    const fieldWrite = await errorOf(() =>
      asUser(db, field, async () => {
        await db.exec(`
          insert into event_gear_requirements (event_id, gear_type_id, quantity, source)
          values ('${EV_A}', '${GEAR_TYPE_IDS.movingHead}', 1, 'manual')
        `);
      }),
    );
    assert.match(fieldWrite ?? "", /policy|permission|denied/i);

    const coupleTypes = await asUser(db, couple, () => q(db, "select id from gear_types"));
    const coupleReq = await asUser(db, couple, () => q(db, "select id from event_gear_requirements"));
    assert.equal(coupleTypes.length + coupleReq.length, 0);
  });

  it("security definer gear_availability rejects non-office when auth.uid() is set (field); salesperson (office) may call", async () => {
    const fieldErr = await errorOf(() =>
      asUser(db, field, () => q(db, "select * from gear_availability($1::date)", [EVENT_DATE])),
    );
    assert.match(fieldErr ?? "", /office staff only|42501|permission/i);

    const salesOk = await errorOf(() =>
      asUser(db, sales, () => q(db, "select * from gear_availability($1::date) limit 1", [EVENT_DATE])),
    );
    assert.equal(salesOk, null);

    const fieldShort = await errorOf(() =>
      asUser(db, field, () => q(db, "select * from gear_shortages($1::date)", [EVENT_DATE])),
    );
    assert.match(fieldShort ?? "", /office staff only|42501|permission/i);

    const syncField = await errorOf(() =>
      asUser(db, field, () => one(db, "select sync_event_gear_requirements($1) as j", [EV_A])),
    );
    assert.match(syncField ?? "", /office staff only|42501|permission/i);

    const coupleAvail = await errorOf(() =>
      asUser(db, couple, () => q(db, "select * from gear_availability($1::date)", [EVENT_DATE])),
    );
    assert.match(coupleAvail ?? "", /office staff only|42501|permission/i);
    const coupleSync = await errorOf(() =>
      asUser(db, couple, () => one(db, "select sync_event_gear_requirements($1) as j", [EV_A])),
    );
    assert.match(coupleSync ?? "", /office staff only|42501|permission/i);

    // Internal helpers are not callable from the API at all.
    const peek = await errorOf(() =>
      asUser(db, sales, () =>
        q(db, "select * from xos_case_on_other_event($1, $2, $3::date)", [SYS_A, EV_B, EVENT_DATE]),
      ),
    );
    assert.match(peek ?? "", /permission denied/i);
    const internal = await errorOf(() =>
      asUser(db, master, () => one(db, "select xos_sync_event_gear_requirements($1) as j", [EV_A])),
    );
    assert.match(internal ?? "", /permission denied/i);
  });

  it("gear_case_is_overdue matches the JS rule at noon-next-day New York, across DST", async () => {
    const cases: Array<[string, string, boolean]> = [
      ["2027-03-13", "2027-03-14T15:59:00Z", false],
      ["2027-03-13", "2027-03-14T16:00:00Z", true],
      ["2027-11-06", "2027-11-07T16:59:00Z", false],
      ["2027-11-06", "2027-11-07T17:00:00Z", true],
      ["2026-06-01", "2026-06-02T16:00:00Z", true],
    ];
    for (const [date, now, want] of cases) {
      const row = await one(
        db,
        "select gear_case_is_overdue($1::date, '2027-01-01T00:00:00Z'::timestamptz, null, $2::timestamptz) as o",
        [date, now],
      );
      assert.equal(row?.o, want, `${date} @ ${now}`);
      assert.equal(isGearCaseOverdue({ eventDate: date, checkedOutAt: "2027-01-01T00:00:00Z", checkedInAt: null, now }), want);
    }
  });

  it("resync keeps requirement links + venue_provides; add-on and package triggers drop only their auto rows", async () => {
    const pkgReq = await one(
      db,
      "select id from event_gear_requirements where event_id = $1 and source = 'package'",
      [EV_A],
    );
    await db.exec(`
      update event_equipment set requirement_id = '${pkgReq?.id}'
      where event_id = '${EV_A}' and system_id = '${SYS_A}';
      update event_gear_requirements set venue_provides = true
      where event_id = '${EV_A}' and source = 'addon';
    `);
    await asUser(db, sales, () => one(db, "select sync_event_gear_requirements($1) as j", [EV_A]));
    const link = await one(
      db,
      "select requirement_id from event_equipment where event_id = $1 and system_id = $2",
      [EV_A, SYS_A],
    );
    assert.equal(link?.requirement_id, pkgReq?.id);

    // Add-on quantity edit (any write path) re-syncs via trigger, keeping venue_provides.
    await asUser(db, master, () => db.exec(`update event_addons set quantity = 3 where event_id = '${EV_A}'`));
    const addonRow = await one(
      db,
      "select quantity, venue_provides from event_gear_requirements where event_id = $1 and source = 'addon'",
      [EV_A],
    );
    assert.equal(n(addonRow?.quantity), 3);
    assert.equal(addonRow?.venue_provides, true);

    // Add-on removal drops the addon row only.
    await asUser(db, master, () => db.exec(`delete from event_addons where event_id = '${EV_A}'`));
    const afterAddon = await q(
      db,
      "select source from event_gear_requirements where event_id = $1 order by source",
      [EV_A],
    );
    assert.deepEqual(afterAddon.map((r) => r.source), ["manual", "package"]);

    // Package cleared → package row removed, case link nulled, manual kept.
    await asUser(db, master, () => db.exec(`update events set package_id = null where id = '${EV_A}'`));
    const afterPkg = await q(db, "select source from event_gear_requirements where event_id = $1", [EV_A]);
    assert.deepEqual(afterPkg.map((r) => r.source), ["manual"]);
    const unlinked = await one(
      db,
      "select requirement_id from event_equipment where event_id = $1 and system_id = $2",
      [EV_A, SYS_A],
    );
    assert.equal(unlinked?.requirement_id, null);

    await asUser(db, master, () => db.exec(`update events set package_id = '${PKG}' where id = '${EV_A}'`));
    const back = await one(
      db,
      "select quantity from event_gear_requirements where event_id = $1 and source = 'package'",
      [EV_A],
    );
    assert.equal(n(back?.quantity), 12);
  });

  it("deleting an event with gear add-ons cascades cleanly while the flag is on", async () => {
    const EV_DEL = "e7000000-0000-4000-8000-0000000000de";
    await db.exec(`
      insert into events (id, name, client_id, event_date, package_id)
      values ('${EV_DEL}', 'Doomed', '${clientId}', '2027-11-01', '${PKG}');
      insert into event_addons (event_id, addon_id, quantity) values ('${EV_DEL}', '${ADDON}', 1);
    `);
    const before = await one(db, "select count(*)::int as n from event_gear_requirements where event_id = $1", [EV_DEL]);
    assert.equal(n(before?.n), 2);
    assert.equal(await errorOf(() => db.exec(`delete from events where id = '${EV_DEL}'`)), null);
    const after = await one(db, "select count(*)::int as n from event_gear_requirements where event_id = $1", [EV_DEL]);
    assert.equal(n(after?.n), 0);
  });

  it("service-role override is allowed and logged as 'system' (event_logs.actor is not null)", async () => {
    const EV_SVC = "e7000000-0000-4000-8000-0000000000c5";
    await db.exec(`
      insert into events (id, name, client_id, event_date) values ('${EV_SVC}', 'Svc', '${clientId}', '${EVENT_DATE}');
    `);
    const err = await errorOf(() =>
      asServiceRole(db, () =>
        db.exec(`
          insert into event_equipment (event_id, system_id, quantity, double_book_override_reason)
          values ('${EV_SVC}', '${SYS_A}', 1, 'svc override')
        `),
      ),
    );
    assert.equal(err, null);
    const log = await one(db, "select actor from event_logs where event_id = $1 and action ilike '%svc override%'", [EV_SVC]);
    assert.equal(log?.actor, "system");
  });

  it("leads / cancelled events neither block a case nor count toward shortages", async () => {
    const D = "2027-10-02";
    const EV_LEAD = "e7000000-0000-4000-8000-00000000001e";
    const EV_BOOKED = "e7000000-0000-4000-8000-0000000000b0";
    const st = await one(
      db,
      "insert into event_statuses (name, counts_availability) values ('Gear Lead Test', false) returning id",
    );
    await db.exec(`
      insert into events (id, name, client_id, event_date, status_id)
      values ('${EV_LEAD}', 'Lead', '${clientId}', '${D}', '${st?.id}'),
             ('${EV_BOOKED}', 'Booked', '${clientId}', '${D}', null);
      insert into event_equipment (event_id, system_id, quantity) values ('${EV_LEAD}', '${SYS_B}', 1);
      insert into event_gear_requirements (event_id, gear_type_id, quantity, source)
      values ('${EV_LEAD}', '${GEAR_TYPE_IDS.uplights}', 100, 'manual');
    `);
    const err = await errorOf(() =>
      asUser(db, sales, () =>
        db.exec(`insert into event_equipment (event_id, system_id, quantity) values ('${EV_BOOKED}', '${SYS_B}', 1)`),
      ),
    );
    assert.equal(err, null);
    const short = await asUser(db, sales, () => q(db, "select * from gear_shortages($1::date)", [D]));
    assert.equal(short.length, 0);
    const avail = await asUser(db, sales, () =>
      q(db, "select assigned from gear_availability($1::date) where gear_type_id = $2", [D, GEAR_TYPE_IDS.uplights]),
    );
    assert.equal(n(avail[0]?.assigned), 10); // only the booked event's case
  });

  it("flag off: add-on / package triggers and the double-book guard are no-ops", async () => {
    const D = "2027-12-05";
    const EV_X = "e7000000-0000-4000-8000-0000000000f1";
    const EV_Y = "e7000000-0000-4000-8000-0000000000f2";
    await db.exec("update company_settings set event_page_v2 = false where id = true");
    try {
      await db.exec(`
        insert into events (id, name, client_id, event_date, package_id)
        values ('${EV_X}', 'Off X', '${clientId}', '${D}', '${PKG}'),
               ('${EV_Y}', 'Off Y', '${clientId}', '${D}', null);
        insert into event_addons (event_id, addon_id, quantity) values ('${EV_X}', '${ADDON}', 1);
      `);
      const reqs = await one(db, "select count(*)::int as n from event_gear_requirements where event_id = $1", [EV_X]);
      assert.equal(n(reqs?.n), 0);

      const dup = await errorOf(() =>
        asUser(db, sales, () =>
          db.exec(`
            insert into event_equipment (event_id, system_id, quantity) values ('${EV_X}', '${SYS_A}', 1);
            insert into event_equipment (event_id, system_id, quantity) values ('${EV_Y}', '${SYS_A}', 1);
          `),
        ),
      );
      assert.equal(dup, null);

      // RPC answers "skipped" before any role check, so classic callers never error.
      const skipped = await asUser(db, field, () => one(db, "select sync_event_gear_requirements($1) as j", [EV_X]));
      assert.equal((skipped?.j as { skipped?: boolean })?.skipped, true);
    } finally {
      await db.exec("update company_settings set event_page_v2 = true where id = true");
    }
  });
});
