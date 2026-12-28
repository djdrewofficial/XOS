/* PGlite replay through 00269: inactive staff lose xos_is_staff; hosts cannot
   read secrets on base events; staff full rows remain via xos_staff_events;
   couple safe columns and the couple view still work. */

import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { asUser, asServiceRole, errorOf, replayMigrations } from "./pgReplay.testkit.ts";
import type { PGlite } from "@electric-sql/pglite";

const couple = "11111111-1111-4111-8111-111111111111";
const activeStaff = "22222222-2222-4222-8222-222222222222";
const inactiveStaff = "33333333-3333-4333-8333-333333333333";
const empActive = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const empInactive = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const clientId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const eventId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

describe("00269 audit A1–A4 access fixes", { timeout: 180_000 }, () => {
  let db: PGlite;

  before(async () => {
    db = await replayMigrations();
    await db.exec(`
      insert into auth.users (id, email) values
        ('${couple}', 'couple@example.com'),
        ('${activeStaff}', 'active@example.com'),
        ('${inactiveStaff}', 'inactive@example.com')
      on conflict (id) do nothing;
      insert into clients (id, first_name, last_name, email)
        values ('${clientId}', 'Test', 'Couple', 'couple@example.com')
        on conflict do nothing;
      insert into employees (id, first_name, last_name, email, permission_tier, auth_user_id, is_active)
        values
          ('${empActive}', 'Active', 'Admin', 'active@example.com', 'admin', '${activeStaff}', true),
          ('${empInactive}', 'Former', 'DJ', 'inactive@example.com', 'admin', '${inactiveStaff}', false)
        on conflict (id) do update
          set auth_user_id = excluded.auth_user_id,
              permission_tier = excluded.permission_tier,
              is_active = excluded.is_active;
      insert into accounts (auth_user_id, account_type, client_id, employee_id)
        values
          ('${couple}', 'client', '${clientId}', null),
          ('${activeStaff}', 'staff', null, '${empActive}'),
          ('${inactiveStaff}', 'staff', null, '${empInactive}')
        on conflict (auth_user_id) do update set
          account_type = excluded.account_type,
          client_id = excluded.client_id,
          employee_id = excluded.employee_id;
      insert into events (id, name, client_id, event_date, package_price_locked, travel_fee,
                          hide_financials, internal_notes, pay_token, autopay_vault_id)
        values ('${eventId}', 'Test Wedding', '${clientId}', current_date + 30, 2450, 100,
                true, 'SECRET NOTE', 'ffffffff-ffff-4fff-8fff-ffffffffffff', 'vault_secret')
        on conflict (id) do nothing;
    `);
  });

  it("A1: inactive employee is not staff; active admin is", async () => {
    const inactive = await asUser(db, inactiveStaff, async () => {
      const r = await db.query(`select public.xos_is_staff() as v`);
      return (r.rows[0] as { v: boolean }).v;
    });
    const active = await asUser(db, activeStaff, async () => {
      const r = await db.query(`select public.xos_is_staff() as v`);
      return (r.rows[0] as { v: boolean }).v;
    });
    assert.equal(inactive, false);
    assert.equal(active, true);
  });

  it("A1: xos_current_tier is null for inactive staff (no master_admin invent)", async () => {
    const tier = await asUser(db, inactiveStaff, async () => {
      const r = await db.query(`select public.xos_current_tier() as t`);
      return (r.rows[0] as { t: string | null }).t;
    });
    assert.equal(tier, null);
  });

  it("A2: host can read safe columns but not secrets on base events", async () => {
    const safe = await asUser(db, couple, async () => {
      const r = await db.query(
        `select id, name, package_id, hide_financials from events where id = $1`,
        [eventId],
      );
      return r.rows;
    });
    assert.equal(safe.length, 1);

    const secretErr = await asUser(db, couple, () =>
      errorOf(() => db.query(`select internal_notes, pay_token, autopay_vault_id from events where id = $1`, [eventId])),
    );
    assert.ok(secretErr && /permission denied|column/i.test(secretErr), secretErr ?? "expected deny");
  });

  it("A2: couple view still hides prices when financials are hidden", async () => {
    const rows = await asUser(db, couple, async () => {
      const r = await db.query(
        `select package_price_locked, travel_fee, financials_hidden from event_couple_view where id = $1`,
        [eventId],
      );
      return r.rows as { package_price_locked: number | null; travel_fee: number | null; financials_hidden: boolean }[];
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].financials_hidden, true);
    assert.equal(rows[0].package_price_locked, null);
  });

  it("A2: active staff reads secrets via xos_staff_events; inactive cannot", async () => {
    const staffRows = await asUser(db, activeStaff, async () => {
      const r = await db.query(
        `select internal_notes, pay_token from xos_staff_events where id = $1`,
        [eventId],
      );
      return r.rows as { internal_notes: string | null; pay_token: string | null }[];
    });
    assert.equal(staffRows.length, 1);
    assert.equal(staffRows[0].internal_notes, "SECRET NOTE");

    const inactiveRows = await asUser(db, inactiveStaff, async () => {
      const r = await db.query(`select id from xos_staff_events where id = $1`, [eventId]);
      return r.rows;
    });
    assert.equal(inactiveRows.length, 0);
  });

  it("A2: service role still reads base events secrets", async () => {
    const rows = await asServiceRole(db, async () => {
      const r = await db.query(`select internal_notes from events where id = $1`, [eventId]);
      return r.rows as { internal_notes: string }[];
    });
    assert.equal(rows[0]?.internal_notes, "SECRET NOTE");
  });

  it("A2: staff select * / update returning / payments embed still work; hosts denied on secrets", async () => {
    // Seed a payment so we can exercise event:events(...) style joins.
    await asServiceRole(db, async () => {
      await db.exec(`
        insert into payments (id, event_id, amount, method, status, paid_at)
        values ('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', '${eventId}', 100, 'cash', 'approved', now())
        on conflict (id) do nothing;
      `);
    });

    const staffStar = await asUser(db, activeStaff, async () => {
      const r = await db.query(`select * from xos_staff_events where id = $1`, [eventId]);
      return r.rows as { internal_notes: string | null; pay_token: string | null }[];
    });
    assert.equal(staffStar.length, 1);
    assert.equal(staffStar[0].internal_notes, "SECRET NOTE");
    assert.ok(staffStar[0].pay_token);

    // UPDATE … RETURNING safe cols on base events (staff write policy).
    const returned = await asUser(db, activeStaff, async () => {
      const r = await db.query(
        `update events set name = name where id = $1 returning id, name`,
        [eventId],
      );
      return r.rows as { id: string; name: string }[];
    });
    assert.equal(returned.length, 1);
    assert.equal(returned[0].id, eventId);

    // Returning a revoked column from base events fails for authenticated staff.
    const retSecretErr = await asUser(db, activeStaff, () =>
      errorOf(() =>
        db.query(`update events set name = name where id = $1 returning internal_notes`, [eventId]),
      ),
    );
    assert.ok(retSecretErr && /permission denied|column/i.test(retSecretErr), retSecretErr ?? "expected deny");

    // Embed-style join from payments → events (safe cols) works for staff.
    const embed = await asUser(db, activeStaff, async () => {
      const r = await db.query(
        `select p.id, e.name, e.event_date
           from payments p
           join events e on e.id = p.event_id
          where p.id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'`,
      );
      return r.rows;
    });
    assert.equal(embed.length, 1);

    // Host denied on secrets (and select * which includes them).
    const hostStarErr = await asUser(db, couple, () =>
      errorOf(() => db.query(`select * from events where id = $1`, [eventId])),
    );
    assert.ok(hostStarErr && /permission denied|column/i.test(hostStarErr), hostStarErr ?? "expected deny");

    const hostSecretErr = await asUser(db, couple, () =>
      errorOf(() => db.query(`select internal_notes, pay_token from events where id = $1`, [eventId])),
    );
    assert.ok(hostSecretErr && /permission denied|column/i.test(hostSecretErr), hostSecretErr ?? "expected deny");
  });
});
