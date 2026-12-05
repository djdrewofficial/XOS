import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

const root = join(import.meta.dirname, "../..");
const sql = readFileSync(join(root, "supabase/migrations/00252_package_audit_log.sql"), "utf8");
const coverage = readFileSync(join(root, "src/lib/mcp/tools/coverage.ts"), "utf8");
const actions = readFileSync(join(root, "src/app/(app)/packages/actions.ts"), "utf8");

describe("migration 00252 package_audit_log", () => {
  it("creates package_audit_log with actor/field/old/new/when", () => {
    assert.match(sql, /create table if not exists public\.package_audit_log/);
    assert.match(sql, /actor text not null/);
    assert.match(sql, /field text not null/);
    assert.match(sql, /old_value text/);
    assert.match(sql, /new_value text/);
    assert.match(sql, /created_at timestamptz not null default now\(\)/);
    assert.doesNotMatch(sql, /update\s+public\.packages\s+set\s+overtime_hourly/i);
    assert.doesNotMatch(sql, /update\s+public\.events\s+set\s+overtime_hourly/i);
  });
});

describe("packages_update overtime fields", () => {
  it("accepts overtime_hourly and overtime_half_hourly with minimum 0", () => {
    assert.match(coverage, /overtime_hourly: \{ type: "number", minimum: 0 \}/);
    assert.match(coverage, /overtime_half_hourly: \{ type: "number", minimum: 0 \}/);
    assert.match(coverage, /logPackageFieldChanges/);
  });
});

describe("updatePackageFinancials overtime validation + audit", () => {
  it("validates non-negative overtime and writes package_audit_log", () => {
    assert.match(actions, /nonNegativeMoney\(formData\.get\("overtime_hourly"\)/);
    assert.match(actions, /nonNegativeMoney\(formData\.get\("overtime_half_hourly"\)/);
    assert.match(actions, /logPackageFieldChanges/);
  });
});
