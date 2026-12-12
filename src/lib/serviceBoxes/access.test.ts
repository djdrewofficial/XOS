import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canEditServiceBoxes, canViewEventProfit } from "./access";

describe("canViewEventProfit / canEditServiceBoxes", () => {
  it("allows owner and admin only", () => {
    assert.equal(canViewEventProfit({ accountType: "staff", role: "master_admin" }), true);
    assert.equal(canViewEventProfit({ accountType: "staff", role: "admin" }), true);
    assert.equal(canViewEventProfit({ accountType: "staff", role: "salesperson" }), false);
    assert.equal(canViewEventProfit({ accountType: "staff", role: "employee" }), false);
    assert.equal(canViewEventProfit({ accountType: "client", role: "master_admin" }), false);
    assert.equal(canViewEventProfit(null), false);
    assert.equal(canEditServiceBoxes({ accountType: "staff", role: "admin" }), true);
  });
});
