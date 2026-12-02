import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { autoPackagePriceOverride, eventDateDow, resolvePackagePrice } from "./packagePricing.ts";

describe("resolvePackagePrice", () => {
  it("uses catalog default when no date", () => {
    assert.equal(resolvePackagePrice({ default_price: 2450 }, null), 2450);
  });

  it("applies weekday price over default", () => {
    // 2026-06-12 is a Friday (5)
    assert.equal(eventDateDow("2026-06-12"), "5");
    assert.equal(
      resolvePackagePrice(
        { default_price: 2450, weekday_prices: { "5": 2750, "6": 2950 } },
        "2026-06-12",
      ),
      2750,
    );
  });

  it("applies newest matching date range over weekday", () => {
    const price = resolvePackagePrice(
      { default_price: 2450, weekday_prices: { "5": 2750 } },
      "2026-06-12",
      [
        { price: 3000, start_date: "2026-06-01", end_date: "2026-06-30", created_at: "2026-01-01" },
        { price: 3200, start_date: "2026-06-01", end_date: "2026-06-30", created_at: "2026-02-01" },
      ],
    );
    assert.equal(price, 3200);
  });

  it("autoPackagePriceOverride is null when effective equals default", () => {
    assert.equal(autoPackagePriceOverride({ default_price: 2450 }, null), null);
  });

  it("autoPackagePriceOverride stores the date price when it differs", () => {
    assert.equal(
      autoPackagePriceOverride(
        { default_price: 2450, weekday_prices: { "5": 2750 } },
        "2026-06-12",
      ),
      2750,
    );
  });
});
