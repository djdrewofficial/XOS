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
const EV_TODAY = "e0000000-0000-4000-8000-000000000024";
const EV_DISCOUNTED = "e0000000-0000-4000-8000-000000000025";
const EV_NO_PARTNER = "e0000000-0000-4000-8000-000000000026";
const EV_PAYLINK = "e0000000-0000-4000-8000-000000000027";
const VENUE_NO_PARTNER = "ed69948b-54d6-4371-a36a-f20e5f496a0b";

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
        ('${EV_PAST}', 'Past Client-paid', '${clientId}', current_date - 10, '${VENUE}', '${STD_PKG}', 0, 0, 0, 0, gen_random_uuid()),
        -- Venue package fully discounted: the balance resolver says not venue-charged.
        ('${EV_DISCOUNTED}', 'Comped Villa', '${clientId}', current_date + 40, '${VENUE}', '${UNCAT_PKG}', 0, 0, 1400, 0, gen_random_uuid())
      on conflict (id) do nothing;
      insert into venues (id, name) values ('${VENUE_NO_PARTNER}', 'Partnerless Hall') on conflict (id) do nothing;
      insert into events (id, name, client_id, event_date, venue_id, package_id, travel_fee, overtime_fee,
                          discount1_amount, discount2_amount, pay_token, payer_mode)
      values ('${EV_NO_PARTNER}', 'Venue-all, no partner', '${clientId}', current_date + 40, '${VENUE_NO_PARTNER}',
              '${STD_PKG}', 0, 0, 0, 0, gen_random_uuid(), 'venue_all')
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

  const insertPayment = async (eventId: string | null, amount: number, method: string) =>
    asServiceRole(db, async () => {
      const r = await db.query<Row>(
        `insert into payments (event_id, amount, method, status) values ($1, $2, $3, 'approved')
         returning id, payer, payer_source, billing_partner_id`,
        [eventId, amount, method],
      );
      return r.rows[0]!;
    });

  it("treats Check spellings the way xos_payment_method_kind does", async () => {
    for (const method of ["check", "CHECK", "  Check #1042", "Check - Venue"]) {
      const row = await insertPayment(EV_VENUE, 11, method);
      assert.equal(row.payer, "venue", method);
      assert.equal(row.payer_source, "auto", method);
    }
    for (const method of ["Cash", "Zelle - Xpess Acct", "cashiers check", "other"]) {
      const row = await insertPayment(EV_VENUE, 12, method);
      assert.equal(row.payer ?? null, null, method);
    }
  });

  it("leaves payments with no event untagged", async () => {
    const row = await insertPayment(null, 13, "Check");
    assert.equal(row.payer ?? null, null);
    assert.equal(row.payer_source ?? null, null);
  });

  it("matches the balance resolver: a fully discounted venue package is not venue-charged", async () => {
    const charged = await one(db, `select public.event_has_venue_charges($1) as v`, [EV_DISCOUNTED]);
    assert.equal(charged?.v, false);
    const venueRows = await asServiceRole(db, async () =>
      (await db.query<Row>(
        `select charges from public.event_balances_by_payer($1) where payer = 'venue'`,
        [EV_DISCOUNTED],
      )).rows,
    );
    assert.ok(venueRows.every((r) => Number(r.charges) <= 0.009));
    const row = await insertPayment(EV_DISCOUNTED, 14, "Check");
    assert.equal(row.payer ?? null, null);
  });

  it("tags venue with no partner when the event venue has no billing partner", async () => {
    const row = await insertPayment(EV_NO_PARTNER, 15, "Check");
    assert.equal(row.payer, "venue");
    assert.equal(row.payer_source, "auto");
    assert.equal(row.billing_partner_id ?? null, null);
  });

  it("drops a stale auto tag when the method is corrected off Check", async () => {
    const row = await insertPayment(EV_VENUE, 16, "Check");
    assert.equal(row.payer_source, "auto");
    const after = await asServiceRole(db, async () =>
      (await db.query<Row>(
        `update payments set method = 'Zelle' where id = $1 returning payer, payer_source, billing_partner_id`,
        [row.id],
      )).rows[0],
    );
    assert.deepEqual([after?.payer, after?.payer_source, after?.billing_partner_id ?? null], ["client", "rule", null]);
    const back = await asServiceRole(db, async () =>
      (await db.query<Row>(`update payments set method = 'Check' where id = $1 returning payer, payer_source`, [row.id])).rows[0],
    );
    assert.deepEqual([back?.payer, back?.payer_source], ["venue", "auto"]);
  });

  it("re-evaluates an auto tag when the payment moves to another event", async () => {
    const row = await insertPayment(EV_VENUE, 17, "Check");
    const moved = await asServiceRole(db, async () =>
      (await db.query<Row>(
        `update payments set event_id = $2 where id = $1 returning payer, payer_source, billing_partner_id`,
        [row.id, EV_CLIENT],
      )).rows[0],
    );
    assert.deepEqual([moved?.payer, moved?.payer_source, moved?.billing_partner_id ?? null], ["client", "rule", null]);
  });

  it("keeps override rows on update (no fight with the override audit trigger)", async () => {
    const id = await asServiceRole(db, async () =>
      (await db.query<Row>(
        `insert into payments (event_id, amount, method, status, payer, payer_source)
         values ($1, 18, 'Check', 'approved', 'client', 'override') returning id`,
        [EV_VENUE],
      )).rows[0]!.id,
    );
    const after = await asServiceRole(db, async () =>
      (await db.query<Row>(
        `update payments set method = 'check', amount = 19 where id = $1 returning payer, payer_source, overridden_at`,
        [id],
      )).rows[0],
    );
    assert.equal(after?.payer, "client");
    assert.equal(after?.payer_source, "override");
    assert.ok(after?.overridden_at);
  });

  it("render_merge_tags blanks pay links for past events only (today stays payable)", async () => {
    await db.exec(`
      insert into events (id, name, client_id, event_date, venue_id, package_id, travel_fee, overtime_fee,
                          discount1_amount, discount2_amount, pay_token)
      values ('${EV_TODAY}', 'Today Client-paid', '${clientId}', public.xos_company_today(), '${VENUE}', '${STD_PKG}',
              0, 0, 0, 0, gen_random_uuid())
      on conflict (id) do update set event_date = excluded.event_date;
    `);
    const tpl = "A<pay_link>B<payment_link>C<payment_button>D";
    const render = (eventId: string) =>
      asServiceRole(db, async () =>
        (await db.query<Row>(`select public.render_merge_tags($1, $2) as t`, [eventId, tpl])).rows[0]?.t as string,
      );
    assert.equal(await render(EV_PAST), "ABCD");
    // payment_link / payment_button survive for send-time fill; <pay_link> is not in
    // supported_merge_tags() here, so the unknown-tag stripper removes it either way.
    assert.equal(await render(EV_TODAY), "AB<payment_link>C<payment_button>D");
  });

  it("run_scheduled_emails carries the past-event skip exactly once, inside the payment filter", async () => {
    const def = (await one(db, `select pg_get_functiondef('public.run_scheduled_emails()'::regprocedure) as d`))?.d as string;
    const marker = "if e.event_date is not null and e.event_date < v_today then continue; end if;";
    assert.equal(def.split(marker).length - 1, 1);
    assert.ok(def.indexOf("if t.sched_payments <> 'any' then") < def.indexOf(marker));
    assert.ok(def.indexOf(marker) < def.indexOf("if t.sched_payments = 'none'"));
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

  it("run_payment_reminders keeps <pay_link> URL in SMS (substitute before render_merge_tags)", async () => {
    const smsTpl = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
    const ruleLabel = "Pay-link SMS render test";
    // Isolate: deactivate every other reminder rule so only this probe fires.
    await db.exec(`
      update payment_reminder_rules set is_active = false where label <> '${ruleLabel}';

      insert into email_templates (id, name, group_name, subject, body_html, is_active, is_sms)
      values ('${smsTpl}', 'Pay link SMS probe', 'Payment Reminders', 'SMS',
              'pay here: <pay_link>', true, true)
      on conflict (id) do update set body_html = excluded.body_html, is_active = true, is_sms = true;

      insert into events (id, name, client_id, event_date, venue_id, package_id, travel_fee, overtime_fee,
                          discount1_amount, discount2_amount, pay_token)
      values ('${EV_PAYLINK}', 'Pay-link probe', '${clientId}', public.xos_company_today() + 14, '${VENUE}', '${STD_PKG}',
              0, 0, 0, 0, gen_random_uuid())
      on conflict (id) do update set event_date = excluded.event_date, client_id = excluded.client_id;

      delete from payment_reminder_sends where rule_id in (
        select id from payment_reminder_rules where label = '${ruleLabel}');
      delete from scheduled_payments where event_id = '${EV_PAYLINK}';
      delete from sms_log where event_id = '${EV_PAYLINK}';

      insert into scheduled_payments (event_id, seq, amount, due_date, label, payer)
      values ('${EV_PAYLINK}', 1, 250, (public.xos_company_today()), 'Balance', 'client');

      insert into payment_reminder_rules (label, offset_days, is_active, send_email, send_sms, sms_template_id)
      select '${ruleLabel}', 0, true, false, true, '${smsTpl}'::uuid
      where not exists (select 1 from payment_reminder_rules where label = '${ruleLabel}');
      update payment_reminder_rules
        set offset_days = 0, is_active = true, send_email = false, send_sms = true,
            sms_template_id = '${smsTpl}'::uuid
      where label = '${ruleLabel}';
    `);
    const payToken = (await one(db, `select pay_token::text as t from events where id = $1`, [EV_PAYLINK]))?.t as string;
    await asServiceRole(db, async () => {
      await db.query(`select public.run_payment_reminders()`);
    });
    const sms = await one(
      db,
      `select body from sms_log where event_id = $1 order by created_at desc limit 1`,
      [EV_PAYLINK],
    );
    assert.ok(sms?.body, "expected an SMS row");
    assert.match(String(sms?.body), /pay here: https:\/\/xos\.xpressdjs\.com\/pay\//);
    assert.ok(String(sms?.body).includes(payToken), `SMS should include pay_token ${payToken}; body=${sms?.body}`);
    assert.doesNotMatch(String(sms?.body), /<pay_link>/);
    // Seeded rules ship inactive; leave them that way for later tests.
    await db.exec(`update payment_reminder_rules set is_active = false where label = '${ruleLabel}'`);
  });

  it("run_payment_reminders fills editor-escaped and href-encoded <pay_link> in email and SMS", async () => {
    const tpl = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
    const ruleLabel = "Pay-link escaped forms test";
    await db.exec(`
      update payment_reminder_rules set is_active = false where label <> '${ruleLabel}';
      insert into email_templates (id, name, group_name, subject, body_html, is_active, is_sms)
      values ('${tpl}', 'Pay link escaped probe', 'Payment Reminders', 'Reminder',
              '<p>esc: &lt;pay_link&gt; | <a href="%3Cpay_link%3E">Pay</a> | lower: %3cpay_link%3e</p>', true, true)
      on conflict (id) do update set body_html = excluded.body_html, is_active = true;
      delete from payment_reminder_sends where scheduled_payment_id in (
        select id from scheduled_payments where event_id = '${EV_PAYLINK}');
      delete from scheduled_payments where event_id = '${EV_PAYLINK}';
      delete from sms_log where event_id = '${EV_PAYLINK}';
      delete from email_log where event_id = '${EV_PAYLINK}';
      insert into scheduled_payments (event_id, seq, amount, due_date, label, payer)
      values ('${EV_PAYLINK}', 1, 250, (public.xos_company_today()), 'Balance', 'client');
      insert into payment_reminder_rules (label, offset_days, is_active, send_email, send_sms, sms_template_id, email_template_id)
      select '${ruleLabel}', 0, true, true, true, '${tpl}'::uuid, '${tpl}'::uuid
      where not exists (select 1 from payment_reminder_rules where label = '${ruleLabel}');
      update payment_reminder_rules set is_active = true where label = '${ruleLabel}';
    `);
    const payToken = (await one(db, `select pay_token::text as t from events where id = $1`, [EV_PAYLINK]))?.t as string;
    const url = `https://xos.xpressdjs.com/pay/${payToken}`;
    await asServiceRole(db, async () => {
      await db.query(`select public.run_payment_reminders()`);
    });
    const mail = String((await one(db, `select body_html from email_log where event_id = $1`, [EV_PAYLINK]))?.body_html);
    assert.equal(mail.split(url).length - 1, 3, mail);
    assert.match(mail, new RegExp(`<a href="${url}">Pay</a>`));
    const sms = String((await one(db, `select body from sms_log where event_id = $1`, [EV_PAYLINK]))?.body);
    assert.ok(sms.includes(`esc: ${url}`), sms);
    await db.exec(`update payment_reminder_rules set is_active = false where label = '${ruleLabel}'`);
  });

  it("run_payment_reminders skips past event_date", async () => {
    const ruleLabel = "Past-event test";
    await db.exec(`
      insert into events (id, name, client_id, event_date, venue_id, package_id, travel_fee, overtime_fee,
                          discount1_amount, discount2_amount, pay_token)
      values ('${EV_TODAY}', 'Today Client-paid', '${clientId}', public.xos_company_today(), '${VENUE}', '${STD_PKG}',
              0, 0, 0, 0, gen_random_uuid())
      on conflict (id) do update set event_date = excluded.event_date, client_id = excluded.client_id;

      -- Isolate to this probe rule so claim counts stay deterministic.
      update payment_reminder_rules set is_active = false where label <> '${ruleLabel}';

      delete from payment_reminder_sends where scheduled_payment_id in (
        select id from scheduled_payments where event_id in ('${EV_PAST}', '${EV_TODAY}'));
      delete from scheduled_payments where event_id in ('${EV_PAST}', '${EV_TODAY}');

      insert into scheduled_payments (event_id, seq, amount, due_date, label, payer)
      values ('${EV_PAST}', 1, 500, (public.xos_company_today()), 'Balance', 'client'),
             ('${EV_TODAY}', 1, 500, (public.xos_company_today()), 'Balance', 'client');
      insert into payment_reminder_rules (label, offset_days, is_active, send_email, send_sms)
      select '${ruleLabel}', 0, true, false, false
      where not exists (select 1 from payment_reminder_rules where label = '${ruleLabel}');
      update payment_reminder_rules set offset_days = 0, is_active = true, send_email = false, send_sms = false
      where label = '${ruleLabel}';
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
    const todayClaims = await one(
      db,
      `select count(*)::int as n
       from payment_reminder_sends s
       join scheduled_payments sp on sp.id = s.scheduled_payment_id
       join payment_reminder_rules r on r.id = s.rule_id
       where sp.event_id = $1 and r.label = $2`,
      [EV_TODAY, ruleLabel],
    );
    assert.equal(todayClaims?.n, 1, "an event dated today is still payable and gets its reminder");
    assert.ok(typeof before?.n === "number" && typeof after?.n === "number");
  });
});

describe("00268 preflight + rollback script", { timeout: 240_000 }, () => {
  const down = readFileSync(
    join(root, "supabase/migrations/rollback/00268_payment_auto_tag_past_events_down.sql"),
    "utf8",
  );
  const snapshot = async (db: PGlite) =>
    one(
      db,
      `select pg_get_functiondef('public.render_merge_tags(uuid,text)'::regprocedure) as merge_tags,
              pg_get_functiondef('public.run_scheduled_emails()'::regprocedure) as scheduled,
              pg_get_functiondef('public.run_payment_reminders()'::regprocedure) as reminders,
              (select pg_get_constraintdef(c.oid) from pg_constraint c
                where c.conrelid = 'public.payments'::regclass and c.conname = 'payments_payer_source_check') as payer_source_check`,
    );

  it("down script restores every pre-00268 definition and 00268 re-applies after it", async () => {
    const db = await replayMigrations({ through: "00267" });
    const before = await snapshot(db);
    await db.exec(mig268);
    await db.exec(`update company_settings set payer_model_enabled = true where id = true`);
    await db.exec(`
      insert into events (id, name, event_date) values ('${EV_VENUE}', 'Rollback probe', current_date + 5);
      insert into payments (event_id, amount, method, status, payer, payer_source)
        values ('${EV_VENUE}', 5, 'Zelle', 'approved', 'client', 'override');
    `);
    await db.exec(`
      set session_replication_role = replica;
      update payments set payer_source = 'auto', payer = 'venue' where event_id = '${EV_VENUE}';
      set session_replication_role = origin;
    `);
    assert.notDeepEqual(await snapshot(db), before);

    await db.exec(down);
    assert.deepEqual(await snapshot(db), before);
    const gone = await one(
      db,
      `select to_regprocedure('public.xos_company_today()') as a,
              to_regprocedure('public.event_has_venue_charges(uuid)') as b,
              to_regprocedure('public.trg_payments_set_venue_check_payer()') as c,
              (select count(*)::int from payments where payer_source = 'auto') as autos`,
    );
    assert.deepEqual([gone?.a, gone?.b, gone?.c, gone?.autos], [null, null, null, 0]);

    await db.exec(down);
    await db.exec(mig268);
    await db.exec(mig268);
  });

  it("refuses to replace a run_payment_reminders body that drifted from 00256", async () => {
    const db = await replayMigrations({ through: "00267" });
    await db.exec(`
      create or replace function public.run_payment_reminders() returns jsonb
      language plpgsql security definer set search_path = public
      as $$ begin return '{}'::jsonb; end $$;
    `);
    await assert.rejects(db.exec(mig268), /00268 preflight/);
  });
});
