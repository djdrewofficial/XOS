import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadEventListV2 } from "./load.ts";
import { addDaysYmd } from "./views.ts";
import { todayYmdInTz } from "../workflows/index.ts";
import type { EventListPageData } from "./types.ts";

/**
 * Minimal in-memory PostgREST stand-in: rows are stored with their embeds
 * already attached; filters, ordering, ranges, counts, and the 1000-row cap
 * behave like the real API for the subset the loader uses.
 */
type Row = Record<string, unknown>;
type Pred = (row: Row) => boolean;

const MAX_ROWS = 1000;

class FakeDb {
  tables: Record<string, Row[]> = {};
  maxInList = 0;
  requests = 0;

  from(table: string) {
    return new FakeQuery(this, table);
  }
}

function likeToTest(pattern: string): (v: unknown) => boolean {
  const needle = pattern.replace(/^%/, "").replace(/%$/, "").toLowerCase();
  return (v) => String(v ?? "").toLowerCase().includes(needle);
}

function splitTopLevel(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

class FakeQuery implements PromiseLike<{ data: Row[] | Row | null; error: null; count: number | null }> {
  private preds: Pred[] = [];
  private orders: Array<{ col: string; asc: boolean }> = [];
  private rangeFrom = 0;
  private rangeTo: number | null = null;
  private limitN: number | null = null;
  private head = false;
  private single = false;

  private db: FakeDb;
  private table: string;

  constructor(db: FakeDb, table: string) {
    this.db = db;
    this.table = table;
  }

  select(_cols: string, opts?: { head?: boolean }) {
    this.head = !!opts?.head;
    return this;
  }
  private col(row: Row, col: string): unknown {
    if (col.includes(".")) return undefined;
    return row[col];
  }
  eq(col: string, v: unknown) {
    if (col === "event_staff.employee_id") {
      this.preds.push((r) =>
        (this.db.tables.event_staff ?? []).some((s) => s.event_id === r.id && s.employee_id === v),
      );
    } else this.preds.push((r) => this.col(r, col) === v);
    return this;
  }
  is(col: string) {
    this.preds.push((r) => r[col] == null);
    return this;
  }
  not(col: string) {
    this.preds.push((r) => r[col] != null);
    return this;
  }
  gte(col: string, v: string) {
    this.preds.push((r) => r[col] != null && String(r[col]) >= v);
    return this;
  }
  lte(col: string, v: string) {
    this.preds.push((r) => r[col] != null && String(r[col]) <= v);
    return this;
  }
  lt(col: string, v: string) {
    this.preds.push((r) => r[col] != null && String(r[col]) < v);
    return this;
  }
  in(col: string, values: unknown[]) {
    this.db.maxInList = Math.max(this.db.maxInList, values.length);
    const set = new Set(values);
    this.preds.push((r) => set.has(r[col]));
    return this;
  }
  ilike(col: string, pattern: string) {
    const test = likeToTest(pattern);
    this.preds.push((r) => test(r[col]));
    return this;
  }
  or(filter: string) {
    const clauses = splitTopLevel(filter).map((clause): Pred => {
      const [col, op, ...rest] = clause.split(".");
      const value = rest.join(".");
      if (op === "ilike") {
        const test = likeToTest(value);
        return (r) => test(r[col]);
      }
      if (op === "eq") return (r) => String(r[col]) === value;
      if (op === "in") {
        const ids = new Set(value.replace(/^\(|\)$/g, "").split(","));
        this.db.maxInList = Math.max(this.db.maxInList, ids.size);
        return (r) => ids.has(String(r[col]));
      }
      throw new Error(`fake: unsupported or clause ${clause}`);
    });
    this.preds.push((r) => clauses.some((p) => p(r)));
    return this;
  }
  order(col: string, opts?: { ascending?: boolean }) {
    this.orders.push({ col, asc: opts?.ascending !== false });
    return this;
  }
  range(from: number, to: number) {
    this.rangeFrom = from;
    this.rangeTo = to;
    return this;
  }
  limit(n: number) {
    this.limitN = n;
    return this;
  }
  maybeSingle() {
    this.single = true;
    return this;
  }

  then<A, B>(
    ok?: ((v: { data: Row[] | Row | null; error: null; count: number | null }) => A | PromiseLike<A>) | null,
    fail?: ((e: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return Promise.resolve().then(() => {
      this.db.requests++;
      let rows = (this.db.tables[this.table] ?? []).filter((r) => this.preds.every((p) => p(r)));
      const count = rows.length;
      rows = [...rows].sort((a, b) => {
        for (const o of this.orders) {
          const av = String(a[o.col] ?? "");
          const bv = String(b[o.col] ?? "");
          if (av !== bv) return (av < bv ? -1 : 1) * (o.asc ? 1 : -1);
        }
        return 0;
      });
      const to = Math.min(
        this.rangeTo ?? Number.MAX_SAFE_INTEGER,
        this.rangeFrom + (this.limitN ?? MAX_ROWS) - 1,
        this.rangeFrom + MAX_ROWS - 1,
      );
      rows = rows.slice(this.rangeFrom, to + 1);
      if (this.head) return { data: null, error: null, count };
      if (this.single) return { data: rows[0] ?? null, error: null, count: null };
      return { data: rows, error: null, count: null };
    }).then(ok, fail);
  }
}

const TZ = "America/New_York";
const TODAY = todayYmdInTz(TZ);
const uuid = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(12, "0")}`.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, "$1-$2-$3-$4-$5");

const BOOKED = { name: "Booked EV", color: "#000", text_color: "#fff", is_leads_group: false, is_pending_group: false, is_booked_group: true, is_lost_sale_group: false, hide_financials: false };
const LEAD = { ...BOOKED, name: "Active Lead", is_leads_group: true, is_booked_group: false };
const LOST = { ...BOOKED, name: "Lost", is_lost_sale_group: true, is_booked_group: false };
const VILLA = { ...BOOKED, name: "Booked - Villa", hide_financials: true };
const STATUS_IDS = {
  booked: "aaaa0000-0000-0000-0000-000000000001",
  lead: "aaaa0000-0000-0000-0000-000000000002",
  lost: "aaaa0000-0000-0000-0000-000000000003",
  villa: "aaaa0000-0000-0000-0000-000000000004",
};
const DJ = "dddd0000-0000-0000-0000-000000000001";
const ALTMAN = "cccc0000-0000-0000-0000-000000000001";

const PAST = 1200;
const UPCOMING = 1100;

function buildDb(): FakeDb {
  const db = new FakeDb();
  const events: Row[] = [];
  const staff: Row[] = [];
  const payments: Row[] = [];
  const base = (n: number, date: string, status: keyof typeof STATUS_IDS): Row => {
    const statusEmbed = { booked: BOOKED, lead: LEAD, lost: LOST, villa: VILLA }[status];
    return {
      id: uuid("eeee", n),
      event_number: n,
      name: `Event ${n}`,
      event_date: date,
      archived_at: null,
      status_id: STATUS_IDS[status],
      package_id: "pppp0000-0000-0000-0000-000000000001",
      package_price_locked: 1850,
      overtime_fee: 0,
      travel_fee: 0,
      discount1_amount: 0,
      discount2_amount: 0,
      hide_financials: null,
      client_id: n === 7 ? ALTMAN : uuid("c1c1", n),
      client:
        n === 7
          ? { first_name: "Sarah", last_name: "Altman", cell_phone: "9542330698", email: "sarah@example.com" }
          : { first_name: "Client", last_name: String(n), cell_phone: "(954) 555-0101", email: null },
      status: statusEmbed,
      package: { name: "Xperience", default_price: 1850, deposit_value: 500, category_id: null, hide_financials: false },
      venue: { name: n % 2 ? "Villa Toscana Miami" : "Hotel X", setup_fee: 0 },
      event_type: { name: "Wedding", hide_financials: false },
    };
  };

  for (let i = 0; i < PAST; i++) {
    events.push(base(i, addDaysYmd(TODAY, -1 - (i % 900)), "booked"));
  }
  for (let i = 0; i < UPCOMING; i++) {
    const n = PAST + i;
    // First 20 upcoming: booked, 2 days out, no crew → Needs attention + Unstaffed.
    // Next 10: leads. Next 5: lost. Event n=PAST+40: venue-paid with a balance.
    const status = i >= 20 && i < 30 ? "lead" : i >= 30 && i < 35 ? "lost" : i === 40 ? "villa" : "booked";
    const date = i < 20 ? addDaysYmd(TODAY, 2) : addDaysYmd(TODAY, 40 + (i % 600));
    const e = base(n, date, status);
    events.push(e);
    if (i >= 20) {
      staff.push({
        id: uuid("5555", n).replace(/^5555/, "aaaa"),
        event_id: e.id,
        employee_id: i % 3 === 0 ? DJ : "dddd0000-0000-0000-0000-000000000002",
        notified_at: null,
        confirmed_at: null,
        start_time: null,
        end_time: null,
        timesheet_status: null,
        employee: { id: i % 3 === 0 ? DJ : "dddd0000-0000-0000-0000-000000000002", first_name: "Dimitri", last_name: "F" },
      });
    }
    // Everyone pays in full except event i=40 (venue-paid) and i=50 (client owes).
    if (i !== 40 && i !== 50) payments.push({ id: uuid("9999", n), event_id: e.id, amount: 1850, status: "approved", deleted_at: null });
    if (i === 40) payments.push({ id: uuid("9999", n), event_id: e.id, amount: 450, status: "approved", deleted_at: null });
  }
  // Event 7 (past) belongs to Altman; event 8 (past) too, via search on email.
  events[8].client_id = ALTMAN;
  events[8].client = events[7].client;

  db.tables = {
    company_settings: [{ id: true, timezone: TZ, workflows_enabled: false }],
    event_statuses: [
      { id: STATUS_IDS.booked, name: "Booked EV", is_active: true, is_leads_group: false, sort_order: 1 },
      { id: STATUS_IDS.lead, name: "Active Lead", is_active: true, is_leads_group: true, sort_order: 2 },
      { id: STATUS_IDS.lost, name: "Lost", is_active: true, is_leads_group: false, sort_order: 3 },
      { id: STATUS_IDS.villa, name: "Booked - Villa", is_active: true, is_leads_group: false, sort_order: 4 },
    ],
    venues: [{ id: "vvvv0000-0000-0000-0000-000000000001", name: "Villa Toscana Miami" }],
    employees: [{ id: DJ, first_name: "Dimitri", last_name: "F", is_active: true }],
    event_types: [],
    clients: [
      { id: ALTMAN, first_name: "Sarah", last_name: "Altman", email: "sarah@example.com" },
      ...events
        .filter((e) => e.client_id !== ALTMAN)
        .map((e) => ({ id: e.client_id, first_name: "Client", last_name: String(e.event_number), email: null })),
    ],
    events,
    event_staff: staff,
    payments,
    event_addons: [],
    run_of_show_jobs: [],
    event_list_saved_views: [
      {
        id: "5a5a0000-0000-0000-0000-000000000001",
        user_id: "u1",
        name: "Leads only",
        filters: { view: "leads" },
        is_shared: false,
        sort_order: 0,
        created_at: "2026-01-01",
      },
      {
        id: "5a5a0000-0000-0000-0000-000000000002",
        user_id: "admin",
        name: "Dimitri upcoming",
        filters: { view: "upcoming", crewId: DJ },
        is_shared: true,
        sort_order: 1,
        created_at: "2026-01-02",
      },
    ],
  };
  return db;
}

async function load(db: FakeDb, params: Record<string, string> = {}): Promise<EventListPageData> {
  return loadEventListV2({
    supabase: db as unknown as SupabaseClient,
    canShareViews: false,
    userId: "u1",
    searchParams: params,
  });
}

const countOf = (d: EventListPageData, id: string) => d.viewCounts.find((v) => v.id === id)?.count;

describe("loadEventListV2", () => {
  let db: FakeDb;
  let first: EventListPageData;

  before(async () => {
    db = buildDb();
    first = await load(db);
  });

  it("uses the company timezone for today", () => {
    assert.equal(first.todayYmd, TODAY);
  });

  it("counts every event past the 1000-row API cap", () => {
    assert.equal(countOf(first, "upcoming"), UPCOMING);
    assert.equal(countOf(first, "past"), PAST);
    assert.equal(countOf(first, "all"), PAST + UPCOMING);
    assert.equal(countOf(first, "leads"), 10);
  });

  it("keeps every in.(...) list short", () => {
    assert.ok(db.maxInList > 0 && db.maxInList <= 100, String(db.maxInList));
  });

  it("Needs attention is the short list of booked events that are actually due", () => {
    assert.equal(countOf(first, "needs_attention"), 20);
    assert.equal(first.query.view, "needs_attention");
    assert.equal(first.totalMatched, 20);
    assert.ok(first.rows.every((r) => r.attentionChips.some((c) => c.label === "No crew assigned")));
    assert.equal(countOf(first, "unstaffed"), 20);
    assert.equal(countOf(first, "today_week") != null, true);
  });

  it("Balance due skips venue-paid events and shows their money neutrally", async () => {
    assert.equal(countOf(first, "balance_due"), 1);
    const villa = await load(db, { view: "upcoming", q: String(PAST + 40) });
    assert.equal(villa.rows.length, 1);
    assert.equal(villa.rows[0].money.kind, "venue_paid");
    assert.equal(villa.rows[0].money.label, "$450 of $1,850");
    assert.equal(villa.rows[0].money.emphasize, false);
  });

  it("formats phones for display", () => {
    const row = first.rows[0];
    assert.equal(row.clientPhone, "(954) 555-0101");
  });

  it("pages Past in SQL, newest first, and clamps out-of-range pages", async () => {
    const p1 = await load(db, { view: "past" });
    assert.equal(p1.rows.length, 50);
    assert.equal(p1.rows[0].eventDate, addDaysYmd(TODAY, -1));
    assert.ok(p1.rows.every((r, i) => i === 0 || (r.eventDate ?? "") <= (p1.rows[i - 1].eventDate ?? "")));

    const last = await load(db, { view: "past", page: "999" });
    assert.equal(last.query.page, Math.ceil(PAST / 50));
    assert.equal(last.rows.length, PAST % 50 || 50);
  });

  it("searches client name and email server-side", async () => {
    const byName = await load(db, { view: "all", q: "sarah altman" });
    assert.equal(byName.totalMatched, 2);
    const byEmail = await load(db, { view: "past", q: "@example.com" });
    assert.equal(byEmail.totalMatched, 2);
  });

  it("filters by crew in both paths", async () => {
    const upcoming = await load(db, { view: "upcoming", crew: DJ });
    const expected = Array.from({ length: UPCOMING }, (_, i) => i).filter((i) => i >= 20 && i % 3 === 0).length;
    assert.equal(upcoming.totalMatched, expected);
    const all = await load(db, { view: "all", crew: DJ });
    assert.equal(all.totalMatched, expected);
  });

  it("applies saved views from the row, not the URL, and counts them", async () => {
    assert.equal(countOf(first, "saved:5a5a0000-0000-0000-0000-000000000001"), 10);
    const shared = first.viewCounts.find((v) => v.id === "saved:5a5a0000-0000-0000-0000-000000000002");
    assert.equal(shared?.isShared, true);
    assert.equal(shared?.isOwn, false);
    assert.ok((shared?.count ?? 0) > 0);

    const leads = await load(db, { saved: "5a5a0000-0000-0000-0000-000000000001", view: "past", q: "zzz" });
    assert.equal(leads.query.view, "leads");
    assert.equal(leads.query.q, "");
    assert.equal(leads.totalMatched, 10);

    const missing = await load(db, { saved: "5a5a0000-0000-0000-0000-00000000dead" });
    assert.equal(missing.query.savedViewId, null);
    assert.equal(missing.query.view, "needs_attention");
  });
});

describe("loadEventListV2 with workflows on", () => {
  it("flags overdue steps of the current stage only, and never venue money", async () => {
    const db = buildDb();
    const wf = "wwww0000-0000-0000-0000-000000000001";
    const planning = "aaab0000-0000-0000-0000-000000000001";
    const week = "aaab0000-0000-0000-0000-000000000002";
    db.tables.company_settings = [{ id: true, timezone: TZ, workflows_enabled: true }];
    db.tables.workflows = [{ id: wf, name: "Standard", is_default: true, is_active: true, sort_order: 0 }];
    db.tables.workflow_rules = [];
    db.tables.event_step_status = [];
    const stage = (id: string, name: string, position: number, offset: number | null) => ({
      id,
      workflow_id: wf,
      name,
      position,
      entry_status_group: "booked",
      entry_timing_anchor: "event_date",
      entry_days_offset: offset,
      primary_helper_id: null,
      is_active: true,
    });
    db.tables.workflow_stages = [stage(planning, "Planning", 1, null), stage(week, "Event week", 2, -7)];
    const step = (id: string, stage_id: string, name: string, days: number, auto_check: string | null) => ({
      id,
      stage_id,
      name,
      position: 0,
      timing_anchor: "event_date",
      timing_days: days,
      timing_prior_step_id: null,
      owner: "office",
      completion: auto_check ? "auto" : "manual",
      auto_check,
      helper_id: null,
      builtin_action: null,
      is_active: true,
    });
    db.tables.workflow_steps = [
      step("aaac0000-0000-0000-0000-000000000001", planning, "Planning call linked", -45, null),
      step("aaac0000-0000-0000-0000-000000000002", week, "Run of show generated", -5, "run_of_show_generated"),
      step("aaac0000-0000-0000-0000-000000000003", week, "Balance at $0", -3, "client_owes_zero"),
    ];
    // Upcoming i=0: booked, 2 days out, unpaid → Event week. Make it venue-paid for the second check.
    const events = db.tables.events as Row[];
    const twoDaysOut = events[PAST];
    db.tables.payments = (db.tables.payments as Row[]).filter((p) => p.event_id !== twoDaysOut.id);
    const villaTwoDaysOut = events[PAST + 1];
    villaTwoDaysOut.status_id = STATUS_IDS.villa;
    villaTwoDaysOut.status = VILLA;
    db.tables.payments = (db.tables.payments as Row[]).filter((p) => p.event_id !== villaTwoDaysOut.id);

    const data = await load(db, { view: "needs_attention", pageSize: "100" });
    const chipsOf = (id: unknown) => data.rows.find((r) => r.id === id)?.attentionChips.map((c) => c.label) ?? [];

    // Current stage (Event week) steps only; the workflow's ROS step replaces the basic chip.
    assert.deepEqual(chipsOf(twoDaysOut.id), ["No crew assigned", "Run of show generated", "Balance at $0"]);
    assert.deepEqual(chipsOf(villaTwoDaysOut.id), ["No crew assigned", "Run of show generated"]);
    // 40+ days out is in Planning: the overdue manual step shows, Event week steps do not.
    const inPlanning = data.rows.find((r) => r.attentionChips.some((c) => c.label === "Planning call linked"));
    assert.ok(inPlanning, "a booked event within 45 days but outside event week is flagged in Planning");
    assert.ok(!inPlanning.attentionChips.some((c) => c.label === "Run of show generated"));
    assert.equal(data.workflowsEnabled, true);
  });
});
