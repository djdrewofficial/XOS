import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { moduleForPath } from "./permissions.ts";

describe("Staff / HR route → module mapping", () => {
  it("maps hub and employees under employees; settings under settings", () => {
    assert.equal(moduleForPath("/staff"), "employees");
    assert.equal(moduleForPath("/staff/employees"), "employees");
    assert.equal(moduleForPath("/staff/employees/abc"), "employees");
    assert.equal(moduleForPath("/staff/time-off"), "employees");
    assert.equal(moduleForPath("/staff/settings"), "settings");
    assert.equal(moduleForPath("/employees"), "employees");
    assert.equal(moduleForPath("/settings/staff"), "settings");
  });

  it("keeps next.config redirects for legacy employee and staff-settings URLs", () => {
    const cfg = readFileSync(new URL("../../next.config.ts", import.meta.url), "utf8");
    assert.match(cfg, /source:\s*"\/employees"/);
    assert.match(cfg, /destination:\s*"\/staff\/employees"/);
    assert.match(cfg, /source:\s*"\/settings\/staff"/);
    assert.match(cfg, /destination:\s*"\/staff\/settings"/);
  });
});
