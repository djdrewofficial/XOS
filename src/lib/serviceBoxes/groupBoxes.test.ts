import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SERVICE_CATEGORY_IDS, SERVICE_CATEGORY_SEED } from "./ids";
import {
  emptyServiceBoxes,
  groupServiceBoxes,
  isDjRole,
  roleLooksAssigned,
  staffServiceCategoryId,
} from "./groupBoxes";

const cats = SERVICE_CATEGORY_SEED.map((c) => ({ ...c, is_active: true }));

describe("groupServiceBoxes", () => {
  it("puts included package items and extras into the right boxes", () => {
    const boxes = groupServiceBoxes({
      categories: cats,
      packageName: "Toscana Xpress Package",
      packageItems: [
        {
          id: "i1",
          package_id: "p1",
          service_category_id: SERVICE_CATEGORY_IDS.djMc,
          name: "DJ/MC",
          client_facing_text: "Professional DJ/MC",
          quantity: 1,
          addon_id: null,
          internal_value: 400,
          needed_role: "DJ",
          sort_order: 10,
        },
        {
          id: "i2",
          package_id: "p1",
          service_category_id: SERVICE_CATEGORY_IDS.specialEffects,
          name: "Cold sparks",
          client_facing_text: null,
          quantity: 2,
          addon_id: null,
          internal_value: 150,
          needed_role: null,
          sort_order: 20,
        },
      ],
      addons: [
        {
          id: "a1",
          name: "Dancing on the Clouds",
          quantity: 1,
          amount: 450,
          payer: "client",
          serviceCategoryId: SERVICE_CATEGORY_IDS.specialEffects,
        },
      ],
      fees: [{ key: "ot", label: "Overtime", amount: 100, payer: "client" }],
      feesCategoryId: SERVICE_CATEGORY_IDS.fees,
      staff: [
        { id: "s1", name: "Alex DJ", role: "DJ", status: "confirmed", service_category_id: null },
      ],
      gear: [],
    });

    const dj = boxes.find((b) => b.categoryId === SERVICE_CATEGORY_IDS.djMc)!;
    const fx = boxes.find((b) => b.categoryId === SERVICE_CATEGORY_IDS.specialEffects)!;
    const fees = boxes.find((b) => b.categoryId === SERVICE_CATEGORY_IDS.fees)!;
    const photo = boxes.find((b) => b.categoryId === SERVICE_CATEGORY_IDS.photoBooth)!;

    assert.equal(dj.hasContent, true);
    assert.equal(dj.lines[0].amount, null);
    assert.equal(dj.lines[0].kind, "included");
    assert.equal(dj.lines[0].roleAssigned, true);
    assert.equal(dj.crew.length, 1);

    assert.equal(fx.hasContent, true);
    assert.equal(fx.lines.length, 2);
    assert.equal(fx.lines.find((l) => l.kind === "addon")?.amount, 450);

    assert.equal(fees.hasContent, true);
    assert.equal(fees.lines[0].amount, 100);

    assert.equal(photo.hasContent, false);
    assert.deepEqual(
      emptyServiceBoxes(boxes).map((b) => b.slug).sort(),
      ["lighting", "photo_booth"],
    );
  });

  it("falls uncategorized add-ons back to DJ & MC", () => {
    const boxes = groupServiceBoxes({
      categories: cats,
      packageName: null,
      packageItems: [],
      addons: [
        {
          id: "a1",
          name: "Mystery add-on",
          quantity: 1,
          amount: 50,
          payer: "client",
          serviceCategoryId: null,
        },
      ],
      fees: [],
      feesCategoryId: SERVICE_CATEGORY_IDS.fees,
      staff: [],
      gear: [],
    });
    const dj = boxes.find((b) => b.categoryId === SERVICE_CATEGORY_IDS.djMc)!;
    assert.equal(dj.lines.length, 1);
    assert.equal(dj.lines[0].label, "Mystery add-on");
  });

  it("marks needed roles not assigned when crew is missing", () => {
    const boxes = groupServiceBoxes({
      categories: cats,
      packageName: "Plus",
      packageItems: [
        {
          id: "i1",
          package_id: "p1",
          service_category_id: SERVICE_CATEGORY_IDS.lighting,
          name: "Club lighting",
          client_facing_text: null,
          quantity: 1,
          addon_id: null,
          internal_value: null,
          needed_role: "Lighting Technician",
          sort_order: 10,
        },
      ],
      addons: [],
      fees: [],
      feesCategoryId: SERVICE_CATEGORY_IDS.fees,
      staff: [],
      gear: [],
    });
    const lighting = boxes.find((b) => b.categoryId === SERVICE_CATEGORY_IDS.lighting)!;
    assert.equal(lighting.lines[0].roleAssigned, false);
  });
});

describe("staffServiceCategoryId / isDjRole", () => {
  it("defaults DJ roles to DJ & MC", () => {
    assert.equal(isDjRole("Lead DJ"), true);
    assert.equal(isDjRole("MC"), true);
    assert.equal(isDjRole("Photographer"), false);
    assert.equal(staffServiceCategoryId({ role: "DJ" }), SERVICE_CATEGORY_IDS.djMc);
    assert.equal(staffServiceCategoryId({ role: "Photo", service_category_id: SERVICE_CATEGORY_IDS.photoBooth }), SERVICE_CATEGORY_IDS.photoBooth);
    assert.equal(staffServiceCategoryId({ role: "Lighting Tech" }), null);
  });

  it("roleLooksAssigned matches loosely", () => {
    assert.equal(roleLooksAssigned("DJ", ["Lead DJ"]), true);
    assert.equal(roleLooksAssigned("Lighting Technician", ["Lighting Tech"]), true);
    assert.equal(roleLooksAssigned("DJ", ["Assistant"]), false);
  });
});
