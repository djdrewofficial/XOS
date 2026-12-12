import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { eventTotal, type XEvent } from "../types.ts";
import { buildMoneyTabModel, type BuildMoneyTabInput } from "./buildMoneyTab.ts";
import { SERVICE_CATEGORY_IDS, SERVICE_CATEGORY_SEED } from "./ids.ts";
import type { PackageItemRow } from "./types.ts";

const cats = SERVICE_CATEGORY_SEED.map((c) => ({ ...c, is_active: true }));
const item = (over: Partial<PackageItemRow>): PackageItemRow => ({
  id: over.id ?? "i1",
  package_id: "pkg",
  service_category_id: SERVICE_CATEGORY_IDS.djMc,
  name: "Item",
  client_facing_text: null,
  quantity: 1,
  addon_id: null,
  internal_value: null,
  needed_role: null,
  sort_order: 10,
  ...over,
});

// Villa-style event: package $2,000, two add-ons, overtime, travel, setup fee, two discounts.
const event = {
  package_price_override: null,
  package_price_locked: 2000,
  package: { default_price: 2400 },
  overtime_fee: 300,
  travel_fee: 75,
  discount1_amount: 100,
  discount2_amount: 50,
} as unknown as XEvent;
const addons = [
  { id: "ea1", name: "Uplights", quantity: 2, amount: 400, payer: "client" as const, serviceCategoryId: SERVICE_CATEGORY_IDS.lighting },
  { id: "ea2", name: "Mystery add-on", quantity: 1, amount: 250, payer: "client" as const, serviceCategoryId: null },
];
const setupFee = 150;
const classicTotal = eventTotal(event) + addons.reduce((s, a) => s + a.amount, 0) + setupFee;

const base = (over: Partial<BuildMoneyTabInput> = {}): BuildMoneyTabInput => ({
  categories: cats,
  packageName: "Toscana Xperience Package",
  packageAmount: 2000,
  packageSnapshot: null,
  livePackageItems: [
    item({ id: "dj", internal_value: 600 }),
    item({ id: "pb", service_category_id: SERVICE_CATEGORY_IDS.photoBooth, internal_value: 300 }),
    item({ id: "fx", service_category_id: SERVICE_CATEGORY_IDS.specialEffects, internal_value: 100 }),
  ],
  addons,
  fees: [
    { key: "overtime", label: "Overtime", amount: 300, payer: "client" },
    { key: "travel", label: "Travel fee", amount: 75, payer: "client" },
    { key: "setup", label: "Venue setup fee", amount: setupFee, payer: "client" },
    { key: "discount1", label: "Discount 1", amount: -100, payer: "client" },
    { key: "discount2", label: "Discount 2", amount: -50, payer: "client" },
  ],
  staff: [
    { id: "s1", name: "DJ Drew", role: "DJ", status: "Confirmed", flatWage: 500 },
    { id: "s2", name: "Booth Bob", role: "Photo Booth Attendant", status: "Confirmed", flatWage: 200, service_category_id: SERVICE_CATEGORY_IDS.photoBooth },
    { id: "s3", name: "Helper", role: "Assistant", status: "Pending", flatWage: 100 },
  ],
  gear: [],
  expenses: [{ amount: 80, service_category_id: SERVICE_CATEGORY_IDS.specialEffects }, { amount: 40 }],
  guestCount: 100,
  includeProfit: true,
  ...over,
});

describe("buildMoneyTabModel", () => {
  it("box amounts plus the package price equal the classic event total (package counted once)", () => {
    const m = buildMoneyTabModel(base());
    const lines = m.boxes.flatMap((b) => b.lines);
    assert.ok(lines.filter((l) => l.kind === "included").every((l) => l.amount === null));
    const boxSum = lines.reduce((s, l) => s + (l.amount ?? 0), 0);
    assert.equal(2000 + boxSum, classicTotal);
    assert.equal(m.profit?.totalRevenue, classicTotal);
  });

  it("puts overtime, travel, setup and discounts in Fees & adjustments", () => {
    const m = buildMoneyTabModel(base());
    const fees = m.boxes.find((b) => b.categoryId === SERVICE_CATEGORY_IDS.fees)!;
    assert.deepEqual(fees.lines.map((l) => l.key), ["overtime", "travel", "setup", "discount1", "discount2"]);
    assert.equal(fees.lines.reduce((s, l) => s + (l.amount ?? 0), 0), 375);
  });

  it("splits package revenue by internal_value and costs by box", () => {
    const p = buildMoneyTabModel(base()).profit!;
    const row = (id: string) => p.rows.find((r) => r.categoryId === id);
    // 2000 * 600/1000 = 1200 DJ, + uncategorized add-on 250 → DJ & MC
    assert.equal(row(SERVICE_CATEGORY_IDS.djMc)?.revenue, 1450);
    assert.equal(row(SERVICE_CATEGORY_IDS.djMc)?.cost, 500);
    assert.equal(row(SERVICE_CATEGORY_IDS.photoBooth)?.revenue, 600);
    assert.equal(row(SERVICE_CATEGORY_IDS.photoBooth)?.cost, 200);
    assert.equal(row(SERVICE_CATEGORY_IDS.specialEffects)?.revenue, 200);
    assert.equal(row(SERVICE_CATEGORY_IDS.specialEffects)?.cost, 80);
    assert.equal(row(SERVICE_CATEGORY_IDS.lighting)?.revenue, 400);
    assert.equal(row(SERVICE_CATEGORY_IDS.fees)?.revenue, 375);
    // untagged non-DJ wage + untagged expense
    assert.equal(row("unassigned")?.cost, 140);
    // same net as the classic card: total − wages − expenses
    assert.equal(p.totalProfit, classicTotal - 800 - 120);
    // one decimal, like the classic "Profit Ratio"
    assert.equal(p.marginPct, Number(((p.totalProfit / classicTotal) * 100).toFixed(1)));
  });

  it("falls back to the first box when no item has an internal_value", () => {
    const p = buildMoneyTabModel(
      base({ livePackageItems: [item({ id: "a", service_category_id: SERVICE_CATEGORY_IDS.photoBooth })] }),
    ).profit!;
    assert.equal(p.rows.find((r) => r.categoryId === SERVICE_CATEGORY_IDS.djMc)?.revenue, 2000 + 250);
    assert.equal(p.rows.find((r) => r.categoryId === SERVICE_CATEGORY_IDS.photoBooth)?.revenue, 0);
    assert.equal(p.totalRevenue, classicTotal);
  });

  it("keeps totals whole when a box is inactive (revenue → first box, cost → Unassigned)", () => {
    const inactiveLighting = cats.map((c) => (c.id === SERVICE_CATEGORY_IDS.lighting ? { ...c, is_active: false } : c));
    const m = buildMoneyTabModel(
      base({
        categories: inactiveLighting,
        expenses: [{ amount: 60, service_category_id: SERVICE_CATEGORY_IDS.lighting }],
      }),
    );
    assert.equal(m.boxes.some((b) => b.categoryId === SERVICE_CATEGORY_IDS.lighting), false);
    const boxSum = m.boxes.flatMap((b) => b.lines).reduce((s, l) => s + (l.amount ?? 0), 0);
    assert.equal(2000 + boxSum, classicTotal);
    assert.equal(m.profit?.totalRevenue, classicTotal);
    assert.equal(m.profit?.rows.find((r) => r.categoryId === "unassigned")?.cost, 160);
  });

  it("uses the next box when DJ & MC itself is inactive", () => {
    const noDj = cats.map((c) => (c.id === SERVICE_CATEGORY_IDS.djMc ? { ...c, is_active: false } : c));
    const m = buildMoneyTabModel(base({ categories: noDj, livePackageItems: [item({ id: "x" })] }));
    assert.equal(m.boxes[0]?.categoryId, SERVICE_CATEGORY_IDS.photoBooth);
    assert.ok(m.boxes[0]?.lines.some((l) => l.key === "pkg:x"));
    assert.equal(m.profit?.totalRevenue, classicTotal);
  });

  it("reads pinned snapshot items before live ones", () => {
    const m = buildMoneyTabModel(
      base({
        packageSnapshot: {
          name: "Toscana Xperience Package",
          package_items: [{ id: "old", service_category_id: SERVICE_CATEGORY_IDS.lighting, name: "Sold uplights", quantity: 10 }],
        },
      }),
    );
    const included = m.boxes.flatMap((b) => b.lines).filter((l) => l.kind === "included");
    assert.deepEqual(included.map((l) => l.label), ["Sold uplights"]);
    assert.deepEqual(m.fillsBoxes, ["Lighting"]);
  });

  it("returns no profit and no wage figures when profit is gated", () => {
    const m = buildMoneyTabModel(base({ includeProfit: false }));
    assert.equal(m.profit, null);
    const json = JSON.stringify(m);
    assert.doesNotMatch(json, /flatWage|wage|cost/i);
    assert.ok(m.boxes.some((b) => b.crew.some((c) => c.name === "DJ Drew")));
  });
});
