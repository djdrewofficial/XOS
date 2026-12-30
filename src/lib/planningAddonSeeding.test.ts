/* Runs the real planning.ts seed / add-on functions against an in-memory
   PostgREST stand-in. fetch is stubbed, so nothing can reach a live database. */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { groupByChapter } from "@/components/planner/plannerModel";
import {
  addLibrarySectionToEvent,
  assignAddonSections,
  ensureEventPlanning,
  reseedEventPlanning,
  type PlanningSection,
} from "@/lib/planning";

type Row = Record<string, unknown>;

const EVENT = "event-1";
const TEMPLATE = "tpl-wedding";
const BOOTH_ADDON = "addon-booth";
const BOOTH_TS = "ts-booth";

let db: Record<string, Row[]>;
let nextId = 0;

function matches(row: Row, params: URLSearchParams): boolean {
  for (const [key, value] of params) {
    if (["select", "order", "limit", "columns"].includes(key)) continue;
    const dot = value.indexOf(".");
    const op = value.slice(0, dot);
    const want = value.slice(dot + 1);
    if (op === "eq") {
      if (String(row[key]) !== want) return false;
    } else if (op === "gte") {
      if (!(Number(row[key]) >= Number(want))) return false;
    } else if (op === "in") {
      if (!want.slice(1, -1).split(",").includes(String(row[key]))) return false;
    } else {
      throw new Error(`Unsupported filter ${key}=${value}`);
    }
  }
  return true;
}

const fakeFetch: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  assert.equal(url.host, "fake.invalid");
  const table = url.pathname.replace("/rest/v1/", "");
  const rows = (db[table] ??= []);
  const method = init?.method ?? "GET";
  const hit = rows.filter((r) => matches(r, url.searchParams));
  let out: Row[] = hit;

  if (method === "POST") {
    const body = JSON.parse(String(init?.body));
    out = (Array.isArray(body) ? body : [body]).map((r: Row) => ({ id: `new-${(nextId += 1)}`, ...r }));
    rows.push(...out);
  } else if (method === "PATCH") {
    const patch = JSON.parse(String(init?.body));
    for (const r of hit) Object.assign(r, patch);
  } else if (method === "DELETE") {
    db[table] = rows.filter((r) => !hit.includes(r));
  }

  const order = url.searchParams.get("order")?.split(".")[0];
  if (order) out = [...out].sort((a, b) => Number(a[order]) - Number(b[order]));
  const wantsObject = new Headers(init?.headers).get("accept")?.includes("vnd.pgrst.object");
  if (wantsObject && out.length !== 1) {
    return Response.json(
      { code: "PGRST116", message: "not one row", details: `The result contains ${out.length} rows` },
      { status: 406 },
    );
  }
  return Response.json(wantsObject ? out[0] : out);
};

const ts = (id: string, title: string, section_type: string, sort_order: number, extra: Row = {}): Row => ({
  id, title, section_type, sort_order, template_id: TEMPLATE, module: null, ...extra,
});

function fixtures(planningSeeded: boolean): Record<string, Row[]> {
  return {
    events: [{ id: EVENT, planning_seeded: planningSeeded, planning_template_id: TEMPLATE }],
    planning_templates: [{ id: TEMPLATE, is_library: false }],
    event_addons: [{ id: "ea-1", event_id: EVENT, addon_id: BOOTH_ADDON }],
    addon_section_templates: [{ addon_id: BOOTH_ADDON, template_section_id: BOOTH_TS }],
    planning_template_sections: [
      ts("t0", "Let's Plan", "headline", 0),
      ts("t1", "The Details", "info", 1),
      ts("t2", "Your Vendor Team", "info", 2, { module: "vendors" }),
      ts("t3", "Music Ideas", "headline", 3),
      ts("t4", "Cocktail Vibes", "timeline", 4),
      ts(BOOTH_TS, "Your Photo-booth Xperience", "info", 999, { template_id: "tpl-library", module: "photobooth" }),
    ],
    planning_sections: [],
  };
}

const plan = () => [...db.planning_sections].sort((a, b) => Number(a.sort_order) - Number(b.sort_order));

function assertBoothClosesLetsPlan() {
  const orders = plan().map((s) => s.sort_order);
  assert.equal(new Set(orders).size, orders.length, `sort_order collision: ${orders.join(",")}`);
  const groups = groupByChapter(plan() as unknown as PlanningSection[]);
  assert.deepEqual(
    groups.map((g) => [g.title, g.sections.map((s) => s.title)]),
    [
      ["Let's Plan", ["The Details", "Your Vendor Team", "Your Photo-booth Xperience"]],
      ["Music Ideas", ["Cocktail Vibes"]],
    ],
  );
}

describe("add-on moments through seed and reseed", () => {
  const saved = {
    fetch: globalThis.fetch,
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    key: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
  const restore = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };

  before(() => {
    globalThis.fetch = fakeFetch;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fake.invalid";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-key";
  });
  after(() => {
    globalThis.fetch = saved.fetch;
    restore("NEXT_PUBLIC_SUPABASE_URL", saved.url);
    restore("SUPABASE_SERVICE_ROLE_KEY", saved.key);
  });
  beforeEach(() => {
    db = fixtures(false);
  });

  it("first seed adds the moment for an add-on that has none (Mia & Dylan)", async () => {
    assert.equal(await ensureEventPlanning(EVENT, null), true);
    assertBoothClosesLetsPlan();
  });

  it("add-on attached before the first seed is moved into Let's Plan, keeping its row", async () => {
    await assignAddonSections(EVENT, BOOTH_ADDON);
    const boothId = plan()[0].id;
    assert.equal(await ensureEventPlanning(EVENT, null), true);
    assertBoothClosesLetsPlan();
    assert.equal(plan().find((s) => s.module === "photobooth")?.id, boothId);
  });

  it("reseed wipes and restores the moment, and stays at one copy when repeated", async () => {
    await ensureEventPlanning(EVENT, null);
    assert.equal(await reseedEventPlanning(EVENT, TEMPLATE), true);
    assert.equal(await reseedEventPlanning(EVENT, TEMPLATE), true);
    assertBoothClosesLetsPlan();
  });

  it("attaching to a seeded plan places it once, even with two mapped add-ons", async () => {
    db.event_addons = [];
    db.addon_section_templates.push({ addon_id: "addon-attendant", template_section_id: BOOTH_TS });
    await ensureEventPlanning(EVENT, null);
    await assignAddonSections(EVENT, BOOTH_ADDON);
    await assignAddonSections(EVENT, "addon-attendant");
    assertBoothClosesLetsPlan();
  });

  it("staff library add lands in the same slot wherever they clicked", async () => {
    db.event_addons = [];
    await ensureEventPlanning(EVENT, null);
    assert.ok(await addLibrarySectionToEvent(EVENT, BOOTH_TS, 4));
    assertBoothClosesLetsPlan();
  });
});
