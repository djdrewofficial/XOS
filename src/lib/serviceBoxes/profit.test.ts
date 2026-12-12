import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SERVICE_CATEGORY_IDS, SERVICE_CATEGORY_SEED } from "./ids";
import { computeProfitByService, splitPackageRevenueByItems } from "./profit";
import type { PackageItemRow } from "./types";

const cats = SERVICE_CATEGORY_SEED.map((c) => ({ ...c, is_active: true }));

function item(partial: Partial<PackageItemRow> & Pick<PackageItemRow, "id" | "service_category_id" | "name">): PackageItemRow {
  return {
    package_id: "p1",
    quantity: 1,
    addon_id: null,
    client_facing_text: null,
    internal_value: null,
    needed_role: null,
    sort_order: 0,
    ...partial,
  };
}

describe("splitPackageRevenueByItems", () => {
  it("puts all package revenue under DJ & MC when there is no internal_value split", () => {
    const split = splitPackageRevenueByItems({
      packageAmount: 1400,
      items: [
        item({ id: "1", service_category_id: SERVICE_CATEGORY_IDS.djMc, name: "DJ" }),
        item({ id: "2", service_category_id: SERVICE_CATEGORY_IDS.specialEffects, name: "Sparks" }),
      ],
    });
    assert.equal(split.get(SERVICE_CATEGORY_IDS.djMc), 1400);
    assert.equal(split.has(SERVICE_CATEGORY_IDS.specialEffects), false);
  });

  it("splits by internal_value weights and rounds to cents", () => {
    const split = splitPackageRevenueByItems({
      packageAmount: 1000,
      items: [
        item({ id: "1", service_category_id: SERVICE_CATEGORY_IDS.djMc, name: "DJ", internal_value: 3 }),
        item({ id: "2", service_category_id: SERVICE_CATEGORY_IDS.specialEffects, name: "FX", internal_value: 1 }),
      ],
    });
    assert.equal(split.get(SERVICE_CATEGORY_IDS.djMc), 750);
    assert.equal(split.get(SERVICE_CATEGORY_IDS.specialEffects), 250);
  });
});

describe("computeProfitByService", () => {
  it("builds per-box profit plus Unassigned costs and totals", () => {
    const result = computeProfitByService({
      categories: cats,
      packageAmount: 1400,
      packageItems: [
        item({ id: "1", service_category_id: SERVICE_CATEGORY_IDS.djMc, name: "DJ", internal_value: 1000 }),
        item({ id: "2", service_category_id: SERVICE_CATEGORY_IDS.specialEffects, name: "Sparks", internal_value: 400 }),
      ],
      extraRevenueByCategory: new Map([[SERVICE_CATEGORY_IDS.specialEffects, 450]]),
      costByCategory: new Map([
        [SERVICE_CATEGORY_IDS.djMc, 400],
        [SERVICE_CATEGORY_IDS.specialEffects, 50],
      ]),
      unassignedCost: 75,
      guestCount: 100,
    });

    const dj = result.rows.find((r) => r.categoryId === SERVICE_CATEGORY_IDS.djMc)!;
    const fx = result.rows.find((r) => r.categoryId === SERVICE_CATEGORY_IDS.specialEffects)!;
    const un = result.rows.find((r) => r.categoryId === "unassigned")!;

    assert.equal(dj.revenue, 1000);
    assert.equal(dj.cost, 400);
    assert.equal(dj.profit, 600);

    assert.equal(fx.revenue, 850); // 400 package + 450 addon
    assert.equal(fx.profit, 800);

    assert.equal(un.cost, 75);
    assert.equal(un.profit, -75);

    assert.equal(result.totalRevenue, 1850);
    assert.equal(result.totalCost, 525);
    assert.equal(result.totalProfit, 1325);
    assert.equal(result.feePerGuest, 18.5);
    assert.ok(result.marginPct != null && result.marginPct > 70);
  });
});
