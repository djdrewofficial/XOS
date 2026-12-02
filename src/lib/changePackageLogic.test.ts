import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildRemovableAddons,
  buildRemovableEquipment,
  computeProjectedTotal,
  confirmedRemovalAddonIds,
  filterNewDefaultAddonLines,
  formatPackageChangeLog,
  hasSignedOrSentAgreement,
  packageOverrideOnPackageChange,
  resolveEditFormPackageOverride,
  shouldApplyDepositDefault,
} from "./changePackageLogic.ts";

describe("buildRemovableAddons", () => {
  const rows = [
    { id: "ea1", addon_id: "a1", quantity: 1, price_locked: 200, addon: { name: "Uplighting", default_price: 200 } },
    { id: "ea2", addon_id: "a2", quantity: 1, price_override: 2100, addon: { name: "LED Floor", default_price: 2100 } },
    { id: "ea3", addon_id: "a3", quantity: 2, addon: { name: "Custom", default_price: 100 } },
  ];

  it("flags old-package defaults and new-package defaults, not custom lines", () => {
    const list = buildRemovableAddons({
      eventAddons: rows,
      oldDefaultAddonIds: new Set(["a1"]),
      newDefaultAddonIds: new Set(["a2"]),
    });
    assert.equal(list.length, 2);
    assert.equal(list.find((x) => x.addonId === "a1")?.reason, "old_package_default");
    assert.equal(list.find((x) => x.addonId === "a2")?.reason, "new_package_default");
    assert.equal(list.some((x) => x.addonId === "a3"), false);
  });

  it("marks overlap as both", () => {
    const list = buildRemovableAddons({
      eventAddons: rows,
      oldDefaultAddonIds: new Set(["a1"]),
      newDefaultAddonIds: new Set(["a1"]),
    });
    assert.equal(list[0].reason, "both");
  });
});

describe("buildRemovableEquipment", () => {
  it("matches item and system defaults from old or new package", () => {
    const list = buildRemovableEquipment({
      eventEquipment: [
        { id: "e1", item_id: "i1", system_id: null, quantity: 1, item: { name: "Speaker" } },
        { id: "e2", item_id: null, system_id: "s1", quantity: 1, system: { name: "Booth" } },
        { id: "e3", item_id: "i9", system_id: null, quantity: 1, item: { name: "Extra mic" } },
      ],
      oldDefaults: [{ item_id: "i1", system_id: null }],
      newDefaults: [{ item_id: null, system_id: "s1" }],
    });
    assert.equal(list.length, 2);
    assert.equal(list.find((x) => x.eventEquipmentId === "e1")?.reason, "old_package_default");
    assert.equal(list.find((x) => x.eventEquipmentId === "e2")?.reason, "new_package_default");
  });
});

describe("shouldApplyDepositDefault", () => {
  it("never changes deposit when approved payments exist", () => {
    assert.equal(shouldApplyDepositDefault({ hasApprovedPayments: true, currentDeposit: 0 }), false);
    assert.equal(shouldApplyDepositDefault({ hasApprovedPayments: true, currentDeposit: 500 }), false);
  });

  it("applies package deposit only when deposit is still 0 and no payments", () => {
    assert.equal(shouldApplyDepositDefault({ hasApprovedPayments: false, currentDeposit: 0 }), true);
    assert.equal(shouldApplyDepositDefault({ hasApprovedPayments: false, currentDeposit: 250 }), false);
  });
});

describe("computeProjectedTotal", () => {
  it("reprices with new package, remaining add-ons, and new defaults", () => {
    const total = computeProjectedTotal({
      newPackagePrice: 3200,
      overtimeFee: 100,
      travelFee: 50,
      discount1: 200,
      discount2: 0,
      venueSetupFee: 0,
      remainingAddonLines: [{ quantity: 1, unitPrice: 500 }],
      newDefaultAddonLines: [{ quantity: 1, unitPrice: 150 }],
    });
    // 3200 + 100 + 50 + 500 + 150 - 200 = 3800
    assert.equal(total, 3800);
  });

  it("omits confirmed removals from remaining and does not re-add them as new defaults", () => {
    const before = computeProjectedTotal({
      newPackagePrice: 2450,
      overtimeFee: 0,
      travelFee: 0,
      discount1: 0,
      discount2: 0,
      venueSetupFee: 0,
      remainingAddonLines: [
        { quantity: 1, unitPrice: 200 },
        { quantity: 1, unitPrice: 2100 },
      ],
      newDefaultAddonLines: [],
    });
    // Both old defaults removed; new package also lists $200 as a default —
    // confirmed removal must stay gone (no re-add line).
    const afterRemoval = computeProjectedTotal({
      newPackagePrice: 3200,
      overtimeFee: 0,
      travelFee: 0,
      discount1: 0,
      discount2: 0,
      venueSetupFee: 0,
      remainingAddonLines: [],
      newDefaultAddonLines: [],
    });
    assert.equal(before, 4750);
    assert.equal(afterRemoval, 3200);
  });
});

describe("confirmed removals stay gone", () => {
  it("maps checked event_addon rows to catalog ids to skip on re-add", () => {
    const skip = confirmedRemovalAddonIds({
      removeEventAddonIds: ["ea1", "ea2"],
      removableAddons: [
        { eventAddonId: "ea1", addonId: "a1" },
        { eventAddonId: "ea2", addonId: "a2" },
        { eventAddonId: "ea3", addonId: "a3" },
      ],
    });
    assert.deepEqual([...skip].sort(), ["a1", "a2"]);
  });

  it("filterNewDefaultAddonLines skips remaining and confirmed-removal catalog ids", () => {
    const lines = filterNewDefaultAddonLines({
      newDefaults: [
        { addon_id: "a1", quantity: 1 },
        { addon_id: "a2", quantity: 1 },
        { addon_id: "a9", quantity: 2 },
      ],
      remainingAddonIds: new Set(["a1"]),
      skipReaddAddonIds: new Set(["a2"]),
      priceById: new Map([
        ["a1", 100],
        ["a2", 200],
        ["a9", 50],
      ]),
    });
    assert.deepEqual(lines, [{ addonId: "a9", quantity: 2, unitPrice: 50 }]);
  });
});

describe("packageOverrideOnPackageChange", () => {
  it("clears stale override when none submitted", () => {
    assert.equal(
      packageOverrideOnPackageChange({ overrideSubmitted: false, packagePriceOverride: 2450 }),
      null,
    );
  });

  it("keeps an explicitly submitted custom price", () => {
    assert.equal(
      packageOverrideOnPackageChange({ overrideSubmitted: true, packagePriceOverride: 3000 }),
      3000,
    );
  });
});

describe("resolveEditFormPackageOverride", () => {
  it("clears when the submitted override is empty", () => {
    assert.equal(
      resolveEditFormPackageOverride({ previousOverride: 2450, submittedOverride: null }),
      null,
    );
  });

  it("clears when the submitted override is still the old pre-filled value", () => {
    assert.equal(
      resolveEditFormPackageOverride({ previousOverride: 2450, submittedOverride: 2450 }),
      null,
    );
  });

  it("honors a newly typed custom price on the same save", () => {
    assert.equal(
      resolveEditFormPackageOverride({ previousOverride: 2450, submittedOverride: 3500 }),
      3500,
    );
  });

  it("honors a new custom price when there was no previous override", () => {
    assert.equal(
      resolveEditFormPackageOverride({ previousOverride: null, submittedOverride: 2800 }),
      2800,
    );
  });
});

describe("formatPackageChangeLog", () => {
  it("includes previous and new package with prices and removals", () => {
    const log = formatPackageChangeLog({
      oldPackageName: "The Xperience",
      oldPrice: 2450,
      newPackageName: "The Signature",
      newPrice: 3200,
      removedAddonNames: ["Uplighting", "LED Floor"],
    });
    assert.match(log, /The Xperience/);
    assert.match(log, /The Signature/);
    assert.match(log, /\$2,450/);
    assert.match(log, /\$3,200/);
    assert.match(log, /Uplighting/);
    assert.match(log, /LED Floor/);
  });
});

describe("hasSignedOrSentAgreement", () => {
  it("flags signed or sent docs and ignores void", () => {
    const r = hasSignedOrSentAgreement([
      { status: "sent", title: "BA draft", doc_type: "contract" },
      { status: "final", signed_at: "2026-01-01", title: "Signed BA", doc_type: "contract" },
      { status: "void", signed_at: "2026-01-01", title: "Old", doc_type: "contract" },
      { status: "draft", title: "WIP", doc_type: "contract" },
    ]);
    assert.equal(r.has, true);
    assert.equal(r.labels.length, 2);
  });
});
