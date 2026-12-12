import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildCasePickerRows, conflictForCase, findSystemByQrCode } from "./availability.ts";
import { GEAR_TYPE_IDS } from "./ids.ts";

describe("conflictForCase", () => {
  it("finds another event using the same case on the date", () => {
    const hit = conflictForCase(
      "sys1",
      [
        { system_id: "sys1", event_id: "e2", event_name: "Other Wedding" },
        { system_id: "sys2", event_id: "e1", event_name: "This" },
      ],
      "e1",
    );
    assert.equal(hit?.event_name, "Other Wedding");
  });

  it("ignores the current event", () => {
    assert.equal(
      conflictForCase("sys1", [{ system_id: "sys1", event_id: "e1", event_name: "This" }], "e1"),
      null,
    );
  });
});

describe("buildCasePickerRows", () => {
  it("marks taken cases unpickable unless override", () => {
    const systems = [
      {
        id: "sys1",
        name: "Uplight Case A",
        qr_code: "XS-aaa",
        gear_type_id: GEAR_TYPE_IDS.uplights,
        contents_qty: 10,
        status: "active",
      },
      {
        id: "sys2",
        name: "Uplight Case B",
        qr_code: "XS-bbb",
        gear_type_id: GEAR_TYPE_IDS.uplights,
        contents_qty: 10,
        status: "active",
      },
    ];
    const rows = buildCasePickerRows({
      systems,
      gearTypeId: GEAR_TYPE_IDS.uplights,
      casesOnDate: [{ system_id: "sys1", event_id: "e2", event_name: "Taken Gig" }],
      currentEventId: "e1",
    });
    assert.equal(rows.find((r) => r.id === "sys1")!.pickable, false);
    assert.equal(rows.find((r) => r.id === "sys1")!.takenBy?.event_name, "Taken Gig");
    assert.equal(rows.find((r) => r.id === "sys2")!.pickable, true);

    const withOverride = buildCasePickerRows({
      systems,
      gearTypeId: GEAR_TYPE_IDS.uplights,
      casesOnDate: [{ system_id: "sys1", event_id: "e2", event_name: "Taken Gig" }],
      currentEventId: "e1",
      allowOverride: true,
    });
    assert.equal(withOverride.find((r) => r.id === "sys1")!.pickable, true);
    // Still blocked, so the picker asks owner/admin for a reason.
    assert.equal(withOverride.find((r) => r.id === "sys1")!.blocked, true);
    assert.equal(withOverride.find((r) => r.id === "sys2")!.blocked, false);
  });

  it("an overdue case from another event is blocked even when not taken today", () => {
    const rows = buildCasePickerRows({
      systems: [{ id: "sys9", name: "Late Case", gear_type_id: GEAR_TYPE_IDS.uplights }],
      gearTypeId: GEAR_TYPE_IDS.uplights,
      casesOnDate: [],
      currentEventId: "e1",
      checkoutFlags: new Map([["sys9", { notCheckedIn: true, overdue: true }]]),
      allowOverride: true,
    });
    assert.deepEqual([rows[0]!.blocked, rows[0]!.overdue, rows[0]!.takenBy], [true, true, null]);
  });
});

describe("findSystemByQrCode", () => {
  it("matches trimmed case-insensitive codes", () => {
    const systems = [{ id: "1", qr_code: "XS-AbCd" }];
    assert.equal(findSystemByQrCode(systems, "  xs-abcd  ")?.id, "1");
    assert.equal(findSystemByQrCode(systems, "nope"), null);
  });
});
