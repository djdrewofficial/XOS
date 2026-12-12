import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planningAccessFor } from "./planningPermissions.ts";

describe("planningAccessFor", () => {
  it("field staff is read-only with no app link management", () => {
    const a = planningAccessFor({ fieldStaff: true, canEditEvents: true });
    assert.equal(a.canView, true);
    assert.equal(a.canEdit, false);
    assert.equal(a.canManageAppAccess, false);
  });

  it("office with edit can manage app access", () => {
    const a = planningAccessFor({ fieldStaff: false, canEditEvents: true });
    assert.deepEqual(a, { canView: true, canEdit: true, canManageAppAccess: true });
  });

  it("office view-only cannot edit or manage links", () => {
    const a = planningAccessFor({ fieldStaff: false, canEditEvents: false });
    assert.deepEqual(a, { canView: true, canEdit: false, canManageAppAccess: false });
  });
});
