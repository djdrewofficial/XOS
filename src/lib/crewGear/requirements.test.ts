import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  desiredFromDefaults,
  planRequirementSync,
  needVsAssigned,
  shortageMath,
} from "./requirements.ts";
import { GEAR_TYPE_IDS } from "./ids.ts";

describe("desiredFromDefaults", () => {
  it("sums quantities per gear type and skips null types", () => {
    const rows = desiredFromDefaults(
      [
        { gear_type_id: GEAR_TYPE_IDS.uplights, quantity: 8, service_category_id: "light" },
        { gear_type_id: GEAR_TYPE_IDS.uplights, quantity: 2 },
        { gear_type_id: null, quantity: 99 },
      ],
      "package",
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.quantity, 10);
    assert.equal(rows[0]!.service_category_id, "light");
    assert.equal(rows[0]!.source, "package");
  });

  it("multiplies by event addon quantity", () => {
    const rows = desiredFromDefaults(
      [{ gear_type_id: GEAR_TYPE_IDS.coldSpark, quantity: 1, event_quantity: 2 }],
      "addon",
    );
    assert.equal(rows[0]!.quantity, 2);
  });
});

describe("planRequirementSync", () => {
  it("is idempotent and keeps manual rows", () => {
    const existing = [
      {
        id: "m1",
        gear_type_id: GEAR_TYPE_IDS.speaker,
        quantity: 2,
        source: "manual" as const,
      },
      {
        id: "p1",
        gear_type_id: GEAR_TYPE_IDS.uplights,
        quantity: 8,
        source: "package" as const,
      },
      {
        id: "a1",
        gear_type_id: GEAR_TYPE_IDS.coldSpark,
        quantity: 1,
        source: "addon" as const,
      },
    ];
    const packageDesired = desiredFromDefaults(
      [{ gear_type_id: GEAR_TYPE_IDS.uplights, quantity: 10 }],
      "package",
    );
    const plan = planRequirementSync({
      existing,
      packageDesired,
      addonDesired: [],
    });
    assert.equal(plan.keptManual.length, 1);
    assert.equal(plan.keptManual[0]!.id, "m1");
    assert.deepEqual(plan.deleteIds, ["a1"]);
    assert.equal(plan.upserts.length, 1);
    assert.equal(plan.upserts[0]!.quantity, 10);

    // Second pass with same desired: still delete only the stale addon id if still present
    const plan2 = planRequirementSync({
      existing: [existing[0]!, { ...existing[1]!, quantity: 10 }, existing[0]!].slice(0, 2),
      packageDesired,
      addonDesired: [],
    });
    assert.deepEqual(plan2.deleteIds, []);
    assert.equal(plan2.keptManual.length, 1);
  });
});

describe("needVsAssigned", () => {
  it("marks covered when assigned meets needed", () => {
    const rows = needVsAssigned({
      requirements: [
        { gear_type_id: GEAR_TYPE_IDS.uplights, quantity: 10, name: "Uplights" },
      ],
      assignedByType: new Map([[GEAR_TYPE_IDS.uplights, 10]]),
    });
    assert.equal(rows[0]!.covered, true);
    assert.equal(rows[0]!.short_by, 0);
  });

  it("venue_provides zeros needed for that row", () => {
    const rows = needVsAssigned({
      requirements: [
        { gear_type_id: GEAR_TYPE_IDS.uplights, quantity: 10, venue_provides: true, name: "Uplights" },
      ],
      assignedByType: new Map(),
    });
    assert.equal(rows[0]!.needed, 0);
    assert.equal(rows[0]!.covered, true);
  });
});

describe("shortageMath", () => {
  it("reports short_by when demand exceeds capacity", () => {
    const short = shortageMath({
      neededByType: new Map([[GEAR_TYPE_IDS.uplights, 20]]),
      capacityByType: new Map([[GEAR_TYPE_IDS.uplights, 10]]),
      namesByType: new Map([[GEAR_TYPE_IDS.uplights, "Uplights"]]),
    });
    assert.equal(short.length, 1);
    assert.equal(short[0]!.short_by, 10);
  });

  it("omits types that are covered", () => {
    const short = shortageMath({
      neededByType: new Map([[GEAR_TYPE_IDS.djRack, 1]]),
      capacityByType: new Map([[GEAR_TYPE_IDS.djRack, 2]]),
    });
    assert.equal(short.length, 0);
  });
});
