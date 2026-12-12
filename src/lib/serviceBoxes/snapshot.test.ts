import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SERVICE_CATEGORY_IDS } from "./ids";
import { embedPackageItemsInSnapshot, packageItemsFromSnapshot, resolvePackageItems } from "./snapshot";
import type { PackageItemRow } from "./types";

const live: PackageItemRow[] = [
  {
    id: "live-1",
    package_id: "p1",
    service_category_id: SERVICE_CATEGORY_IDS.djMc,
    name: "Live DJ",
    client_facing_text: null,
    quantity: 1,
    addon_id: null,
    internal_value: 10,
    needed_role: "DJ",
    sort_order: 10,
  },
];

describe("package items snapshot fallback", () => {
  it("reads package_items from a version snapshot", () => {
    const snap = embedPackageItemsInSnapshot({ id: "p1", name: "Xpress", current_version: 2 }, [
      {
        id: "snap-1",
        package_id: "p1",
        service_category_id: SERVICE_CATEGORY_IDS.lighting,
        name: "Pinned lighting",
        client_facing_text: "Uplights",
        quantity: 15,
        addon_id: null,
        internal_value: 5,
        needed_role: null,
        sort_order: 5,
      },
    ]);
    const items = packageItemsFromSnapshot(snap);
    assert.equal(items?.length, 1);
    assert.equal(items?.[0].name, "Pinned lighting");
    assert.equal(items?.[0].quantity, 15);
  });

  it("prefers snapshot items over live when the snapshot has items", () => {
    const resolved = resolvePackageItems({
      snapshot: {
        package_items: [
          {
            id: "snap-1",
            service_category_id: SERVICE_CATEGORY_IDS.specialEffects,
            name: "Frozen sparks",
            quantity: 2,
            sort_order: 1,
          },
        ],
      },
      liveItems: live,
    });
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].name, "Frozen sparks");
  });

  it("falls back to live package_items when snapshot has none", () => {
    assert.deepEqual(
      resolvePackageItems({ snapshot: { name: "Xpress" }, liveItems: live }).map((i) => i.id),
      ["live-1"],
    );
    assert.deepEqual(
      resolvePackageItems({ snapshot: null, liveItems: live }).map((i) => i.id),
      ["live-1"],
    );
    assert.deepEqual(
      resolvePackageItems({ snapshot: { package_items: [] }, liveItems: live }).map((i) => i.id),
      ["live-1"],
    );
  });
});
