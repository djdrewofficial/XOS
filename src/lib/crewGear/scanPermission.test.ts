import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canFieldStaffScan, scanCaseMinLevel } from "./scanPermission.ts";

describe("case scan permission", () => {
  it("office logins still need events=edit (view-only office cannot scan)", () => {
    assert.equal(scanCaseMinLevel({ fieldStaff: false }), "edit");
    assert.equal(canFieldStaffScan({ fieldStaff: false, can: { events: "view" } }), false);
    assert.equal(canFieldStaffScan({ fieldStaff: false, can: { events: "edit" } }), true);
  });

  it("field staff with events=view may scan (assignment is checked separately)", () => {
    assert.equal(scanCaseMinLevel({ fieldStaff: true }), "view");
    assert.equal(canFieldStaffScan({ fieldStaff: true, can: { events: "view" } }), true);
    assert.equal(canFieldStaffScan({ fieldStaff: true, can: { events: "none" } }), false);
  });

  it("no session never scans", () => {
    assert.equal(scanCaseMinLevel(null), "edit");
    assert.equal(canFieldStaffScan(null), false);
  });
});
