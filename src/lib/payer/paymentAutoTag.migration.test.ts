/* Replays migrations through 00268 and exercises:
   - payments Check auto-tag (payer_source=auto) when venue-charged
   - never overwrite override / backfill
   - run_payment_reminders skips past event_date
   - flag-off no-op */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { asServiceRole, replayMigrations } from "../pgReplay.testkit.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const mig268 = readFileSync(join(root, "supabase/migrations/00268_payment_auto_tag_past_events.sql"), "utf8");
const seedSql = readFileSync(join(root, "supabase/migrations/00262_payer_model_seed.sql"), "utf8");

const VENUE = "ed69948b-54d6-4371-a36a-f20e5f496a0a";
const UNCAT_PKG = "06788a47-21e8-4c45-95e4-cb4bc3d4a5b1";
const STD_PKG = "0b000000-0000-4000-8000-000000000001";
const clientId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const EV_VENUE = "e0000000-0000-4000-8000-000000000021";
const EV_CLIENT = "e0000000-0000-4000-8000-000000000022";
const EV_PAST = "e0000000-0000-4000-8000-000000000023";

type Row = Record<string, unknown>;
const q = async (db: PGlite, sql: string, params: unknown[] = []) => (await db.query<Row>(sql, params)).rows;
const one = async (db: PGlite, sql: string, params: unknown[] = []) => (await q(db, sql, params))[0];

describe("00268 payment auto-tag + past-event reminders", { timeout: 240_000 }, () => {
  let db: PGlite;

  before(async () => {
    db = await replayMigrations();
    // Venue + package must exist before 00262 seed (it skips quietly when missing).
    await db.exec(`
      insert into clients (id, first_name, last_name, email, cell_phone)
        values ('${clientId}', 'Test', 'Couple', 'couple@example.com', '9545550100')
        on conflict (id) do update set email = excluded.email, cell_phone = excluded.cell_phone;
      insert into venues (id, name) values ('${VENUE}', 'Villa Toscana Miami')
        on conflict (id) do nothing;
      insert into packages (id, name, default_price, hide_financials) values
        ('${UNCAT_PKG}', 'Toscana Xpress Package', 1400, true),
        ('${STD_PKG}', 'The Xperience Package', 2450, false)
        on conflict (id) do update set default_price = excluded.default_price, hide_financials = excluded.hide_financials;
    `);
    await db.exec(seedSql);
    await db.exec(`
      update company_settings set payer_model_enabled = true, timezone = 'America/New_York' where id = true;

      insert into events (id, name, client_id, event_date, venue_id, package_id, travel_fee, overtime_fee,
                          discount1_amount, discount2_amount, pay_token)
      values
        ('${EV_VENUE}', 'Upcoming Villa', '${clientId}', current_date + 40, '${VENUE}', '${UNCAT_PKG}', 0, 0, 0, 0, gen_random_uuid()),
        ('${EV_CLIENT}', 'Upcoming Client', '${clientId}', current_date + 40, '${VENUE}', '${STD_PKG}', 0, 0, 0, 0, gen_random_uuid()),
        -- Client-paid package so event_financials_hidden is false; past-date guard is what we test.
        ('${EV_PAST}', 'Past Client-paid', '${clientId}', current_date - 10, '${VENUE}', '${STD_PKG}', 0, 0, 0, 0, gen_random_uuid())
      on conflict (id) do nothing;
    `);
  });

  it("00268 is additive and idempotent", async () => {
    assert.doesNotMatch(mig268, /\bdrop\s+table\b/i);
    await db.exec(mig268);
  });

  it("auto-tags Check on venue-charged events as venue/auto", async () => {
    await asServiceRole(db, async () => {
      await db.query(
        `insert into payments (event_id, amount, method, status)
         values ($1, 1400, 'Check', 'approved')`,
        [EV_VENUE],
      );
    });
    const row = await one(
      db,
      `select payer, payer_source, billing_partner_id from payments
       where event_id = $1 and method = 'Check' order by created_at desc limit 1`,
      [EV_VENUE],
    );
    assert.equal(row?.payer, "venue");
    assert.equal(row?.payer_source, "auto");
    assert.ok(row?.billing_partner_id);
  });

  it("does not auto-tag Check on client-paid packages", async () => {
    await asServiceRole(db, async () => {
      await db.query(
        `insert into payments (event_id, amount, method, status)
         values ($1, 500, 'Check', 'approved')`,
        [EV_CLIENT],
      );
    });
    const row = await one(
      db,
      `select payer, payer_source from payments
       where event_id = $1 and method = 'Check' order by created_at desc limit 1`,
      [EV_CLIENT],
    );
    assert.equal(row?.payer ?? null, null);
    assert.equal(row?.payer_source ?? null, null);
  });

  it("never overwrites override or backfill rows", async () => {
    await asServiceRole(db, async () => {
      await db.query(
        `insert into payments (event_id, amount, method, status, payer, payer_source)
         values ($1, 200, 'Check', 'approved', 'client', 'override')`,
        [EV_VENUE],
      );
      await db.query(
        `insert into payments (event_id, amount, method, status, payer, payer_source)
         values ($1, 200, 'Check', 'approved', 'client', 'backfill')`,
        [EV_VENUE],
      );
    });
    const rows = await q(
      db,
      `select payer, payer_source from payments
       where event_id = $1 and amount = 200 order by payer_source`,
      [EV_VENUE],
    );
    assert.deepEqual(
      rows.map((r) => [r.payer, r.payer_source]),
      [
        ["client", "backfill"],
        ["client", "override"],
      ],
    );
  });

  it("flag off: trigger does not tag", async () => {
    await db.exec(`update company_settings set payer_model_enabled = false where id = true`);
    await asServiceRole(db, async () => {
      await db.query(
        `insert into payments (event_id, amount, method, status)
         values ($1, 99, 'Check', 'approved')`,
        [EV_VENUE],
      );
    });
    const row = await one(
      db,
      `select payer, payer_source from payments where event_id = $1 and amount = 99`,
      [EV_VENUE],
    );
    assert.equal(row?.payer ?? null, null);
    await db.exec(`update company_settings set payer_model_enabled = true where id = true`);
  });

  it("run_payment_reminders skips past event_date", async () => {
    await db.exec(`
      insert into scheduled_payments (event_id, seq, amount, due_date, label, payer)
      values ('${EV_PAST}', 1, 500, (public.xos_company_today()), 'Balance', 'client');
      insert into payment_reminder_rules (label, offset_days, is_active, send_email, send_sms)
      select 'Past-event test', 0, true, false, false
      where not exists (select 1 from payment_reminder_rules where label = 'Past-event test');
      update payment_reminder_rules set offset_days = 0, is_active = true, send_email = false, send_sms = false
      where label = 'Past-event test';
    `);
    const before = await one(db, `select count(*)::int as n from payment_reminder_sends`);
    const result = await asServiceRole(db, async () => {
      const r = await db.query<Row>(`select public.run_payment_reminders() as j`);
      return r.rows[0]?.j as { emails?: number; texts?: number };
    });
    const after = await one(db, `select count(*)::int as n from payment_reminder_sends`);
    // Past event must not claim a send for its installment due today.
    const pastClaims = await one(
      db,
      `select count(*)::int as n
       from payment_reminder_sends s
       join scheduled_payments sp on sp.id = s.scheduled_payment_id
       where sp.event_id = $1`,
      [EV_PAST],
    );
    assert.equal(pastClaims?.n, 0, `past event should not get reminder sends; result=${JSON.stringify(result)}`);
    assert.ok(typeof before?.n === "number" && typeof after?.n === "number");
  });
});
