/* Applies the full migration chain through 00256 in PGlite, then asserts the
   review fixes: couples cannot read time punches / schedule sends; outbox claim
   RPCs are service_role-only; office staff cannot self-promote to master_admin;
   push-token takeover works; event_couple_view hides money when financials are
   hidden. */

import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { asUser, asServiceRole, errorOf, replayMigrations } from "./pgReplay.testkit.ts";
import type { PGlite } from "@electric-sql/pglite";

const couple = "11111111-1111-4111-8111-111111111111";
const field = "22222222-2222-4222-8222-222222222222";
const sales = "33333333-3333-4333-8333-333333333333";
const master = "44444444-4444-4444-8444-444444444444";
const empField = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const empSales = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const empMaster = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const clientId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const eventId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const tokenA = "ExponentPushToken[aaaaaaaaaaaaaaaaaaaa]";

describe("00256 security review fixes", { timeout: 120_000 }, () => {
  let db: PGlite;

  before(async () => {
    db = await replayMigrations();
    await db.exec(`
      insert into auth.users (id, email) values
        ('${couple}', 'couple@example.com'),
        ('${field}', 'dj@example.com'),
        ('${sales}', 'sales@example.com'),
        ('${master}', 'master@example.com')
      on conflict (id) do nothing;
      insert into clients (id, first_name, last_name, email)
        values ('${clientId}', 'Test', 'Couple', 'couple@example.com')
        on conflict do nothing;
      insert into employees (id, first_name, last_name, email, permission_tier, auth_user_id, is_active)
        values
          ('${empField}', 'Field', 'DJ', 'dj@example.com', 'employee', '${field}', true),
          ('${empSales}', 'Sales', 'Rep', 'sales@example.com', 'salesperson', '${sales}', true),
          ('${empMaster}', 'Master', 'Admin', 'master@example.com', 'master_admin', '${master}', true)
        on conflict (id) do update set auth_user_id = excluded.auth_user_id, permission_tier = excluded.permission_tier;
      insert into accounts (auth_user_id, account_type, client_id, employee_id)
        values
          ('${couple}', 'client', '${clientId}', null),
          ('${field}', 'staff', null, '${empField}'),
          ('${sales}', 'staff', null, '${empSales}'),
          ('${master}', 'staff', null, '${empMaster}')
        on conflict (auth_user_id) do update set account_type = excluded.account_type,
          client_id = excluded.client_id, employee_id = excluded.employee_id;
      insert into events (id, name, client_id, event_date, package_price_locked, travel_fee, overtime_fee,
                          discount1_amount, discount2_amount, hide_financials, internal_notes, pay_token,
                          autopay_vault_id, autopay_consent_ip)
        values ('${eventId}', 'Test Wedding', '${clientId}', current_date + 30, 2450, 100, 0, 0, 0, true,
                'SECRET NOTE', 'ffffffff-ffff-4fff-8fff-ffffffffffff', 'vault_secret', '1.2.3.4')
        on conflict (id) do nothing;
    `);
  });

  it("C1: couple cannot select time_punches", async () => {
    const rows = await asUser(db, couple, async () => {
      const r = await db.query("select id from time_punches");
      return r.rows;
    });
    assert.equal(rows.length, 0);
  });

  it("H1: couple cannot select staff_schedule_sends or package_audit_log", async () => {
    const a = await asUser(db, couple, async () => (await db.query("select id from staff_schedule_sends")).rows);
    const b = await asUser(db, couple, async () => (await db.query("select id from package_audit_log")).rows);
    assert.equal(a.length, 0);
    assert.equal(b.length, 0);
  });

  it("C2: authenticated cannot execute claim_email_outbox", async () => {
    const err = await asUser(db, couple, () =>
      errorOf(() => db.exec("select * from claim_email_outbox(1)")),
    );
    assert.ok(err && /permission denied|must be owner/i.test(err), err ?? "expected deny");
  });

  it("H3: salesperson cannot promote self to master_admin", async () => {
    const err = await asUser(db, sales, () =>
      errorOf(() =>
        db.exec(`update employees set permission_tier = 'master_admin' where id = '${empSales}'`),
      ),
    );
    assert.ok(err, "expected privilege error");
  });

  it("H3: master can still change salesperson tier", async () => {
    const err = await asUser(db, master, () =>
      errorOf(() =>
        db.exec(`update employees set permission_tier = 'admin' where id = '${empSales}'`),
      ),
    );
    assert.equal(err, null);
    await asUser(db, master, async () => {
      await db.exec(`update employees set permission_tier = 'salesperson' where id = '${empSales}'`);
    });
  });

  it("H4: field staff cannot insert employee_permissions", async () => {
    const err = await asUser(db, field, () =>
      errorOf(() =>
        db.exec(
          `insert into employee_permissions (employee_id, module, access) values ('${empField}', 'payments', 'edit')`,
        ),
      ),
    );
    assert.ok(err, "expected deny");
  });

  it("H6: second account can take over a staff push token via RPC", async () => {
    await asUser(db, field, async () => {
      await db.query(`select xos_register_staff_push_token($1, 'ios', 'phone')`, [tokenA]);
    });
    await asUser(db, sales, async () => {
      await db.query(`select xos_register_staff_push_token($1, 'ios', 'phone')`, [tokenA]);
    });
    const owners = await asServiceRole(db, async () => {
      const r = await db.query(`select auth_user_id from device_tokens where expo_push_token = $1`, [tokenA]);
      return r.rows as { auth_user_id: string }[];
    });
    assert.equal(owners.length, 1);
    assert.equal(owners[0].auth_user_id, sales);
  });

  it("couple view hides prices and secrets when financials are hidden", async () => {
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
    assert.equal(rows[0].travel_fee, null);
    // View must not expose internal_notes / pay_token / vault columns at all.
    const cols = await db.query(`
      select column_name from information_schema.columns
      where table_schema='public' and table_name='event_couple_view'
        and column_name in ('internal_notes','pay_token','autopay_vault_id','autopay_consent_ip')`);
    assert.equal(cols.rows.length, 0);
  });

  it("H8: claim_app_notification_outbox is service_role only", async () => {
    const err = await asUser(db, couple, () =>
      errorOf(() => db.exec("select * from claim_app_notification_outbox(1)")),
    );
    assert.ok(err);
  });

  it("M8: couple cannot insert into sms-media storage", async () => {
    const err = await asUser(db, couple, () =>
      errorOf(() =>
        db.exec(
          `insert into storage.objects (bucket_id, name) values ('sms-media', 'x/evil.jpg')`,
        ),
      ),
    );
    assert.ok(err);
  });

  describe("legitimate access survives", () => {
    const djB = "66666666-6666-4666-8666-666666666666";
    const empDjB = "abababab-abab-4bab-8bab-abababababab";
    const esField = "f1f1f1f1-f1f1-4f1f-8f1f-f1f1f1f1f1f1";
    const esDjB = "f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2";
    const coupleToken = "ExponentPushToken[couplecouplecouplecc]";

    before(async () => {
      // DJ B is linked through accounts.employee_id only (employees.auth_user_id unset).
      await db.exec(`
        insert into auth.users (id, email) values
          ('${djB}', 'djb@example.com')
        on conflict (id) do nothing;
        insert into employees (id, first_name, last_name, permission_tier, is_active, hourly_rate)
          values ('${empDjB}', 'DJ', 'B', 'employee', true, 40)
          on conflict (id) do nothing;
        insert into accounts (auth_user_id, account_type, client_id, employee_id) values
          ('${djB}', 'staff', null, '${empDjB}')
        on conflict (auth_user_id) do nothing;
        insert into event_staff (id, event_id, employee_id) values
          ('${esField}', '${eventId}', '${empField}'),
          ('${esDjB}', '${eventId}', '${empDjB}')
        on conflict (id) do nothing;
      `);
    });

    it("staff device rows take the employee's tier, not the caller's claim", async () => {
      await asUser(db, field, async () => {
        await db.query(
          `insert into device_tokens (auth_user_id, expo_push_token, employee_id, effective_tier)
           values ($1, 'ExponentPushToken[fieldfieldfieldfield]', $2, 'master_admin')`,
          [field, empSales],
        );
      });
      const rows = await asServiceRole(db, async () =>
        (await db.query(`select employee_id, effective_tier from device_tokens where expo_push_token = 'ExponentPushToken[fieldfieldfieldfield]'`)).rows,
      );
      assert.deepEqual(rows, [{ employee_id: empField, effective_tier: "employee" }]);
    });

    it("couple registers an app push token through the RPC", async () => {
      const err = await asUser(db, couple, () =>
        errorOf(() => db.query(`select xos_register_app_push_token($1, 'ios', 'phone')`, [coupleToken])),
      );
      assert.equal(err, null);
    });

    it("couple can still select safe columns on their own event (00269)", async () => {
      // After 00269, authenticated only has SELECT on safe columns — not *.
      const rows = await asUser(db, couple, async () =>
        (await db.query(`select id, name, package_id, hide_financials from events where id = $1`, [eventId])).rows,
      );
      assert.equal(rows.length, 1);
      const denied = await asUser(db, couple, () =>
        errorOf(() => db.query(`select internal_notes from events where id = $1`, [eventId])),
      );
      assert.ok(denied && /permission denied/i.test(denied), denied ?? "expected deny");
    });

    it("DJ linked only through accounts.employee_id sees their own pay, not a colleague's", async () => {
      const [own, other] = await asUser(db, djB, async () => {
        const a = await db.query(`select xos_time_pay_visible($1) as v`, [esDjB]);
        const b = await db.query(`select xos_time_pay_visible($1) as v`, [esField]);
        return [(a.rows[0] as { v: boolean }).v, (b.rows[0] as { v: boolean }).v];
      });
      assert.equal(own, true);
      assert.equal(other, false);
      const rate = await asUser(db, djB, async () =>
        (await db.query(`select xos_effective_hourly_rate($1) as r`, [esDjB])).rows[0] as { r: string | null },
      );
      assert.equal(Number(rate.r), 40);
    });

    it("office staff can record a punch and edit time clock settings", async () => {
      const err = await asUser(db, sales, () =>
        errorOf(async () => {
          await db.query(
            `insert into time_punches (event_staff_id, employee_id, event_id, punch_type, punched_at, source)
             values ($1, $2, $3, 'in', now(), 'admin')`,
            [esField, empField, eventId],
          );
          await db.exec(`update time_clock_settings set geofence_radius_m = 600`);
        }),
      );
      assert.equal(err, null);
    });

    it("field staff read time clock settings but cannot change them", async () => {
      const rows = await asUser(db, field, async () => (await db.query(`select enabled from time_clock_settings`)).rows);
      assert.equal(rows.length, 1);
      const updated = await asUser(db, field, async () =>
        (await db.query(`update time_clock_settings set geofence_radius_m = 1 returning id`)).rows,
      );
      assert.equal(updated.length, 0);
    });

    it("office staff can still edit a DJ's contact details", async () => {
      const err = await asUser(db, sales, () =>
        errorOf(() => db.exec(`update employees set phone = '555-0100' where id = '${empField}'`)),
      );
      assert.equal(err, null);
    });

    it("master writes role permissions; salesperson cannot", async () => {
      const m = await asUser(db, master, async () =>
        (await db.query(`update role_permissions set access = access where role = 'employee' returning role`)).rows.length,
      );
      assert.ok(m > 0);
      const n = await asUser(db, sales, async () =>
        (await db.query(`update role_permissions set access = access where role = 'employee' returning role`)).rows.length,
      );
      assert.equal(n, 0);
    });
  });
});
