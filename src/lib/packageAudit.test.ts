import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { logPackageFieldChanges, nonNegativeMoney } from "./packageAudit.ts";

describe("nonNegativeMoney", () => {
  it("parses finite non-negative values", () => {
    assert.equal(nonNegativeMoney(0, "OT"), 0);
    assert.equal(nonNegativeMoney("350.5", "OT"), 350.5);
    assert.equal(nonNegativeMoney("", "OT"), 0);
    assert.equal(nonNegativeMoney(null, "OT"), 0);
  });

  it("rejects negatives and non-numbers", () => {
    assert.throws(() => nonNegativeMoney(-1, "Overtime / hour"), /cannot be negative/);
    assert.throws(() => nonNegativeMoney("nope", "Overtime / hour"), /must be a number/);
  });
});

describe("logPackageFieldChanges", () => {
  it("inserts only changed overtime fields with actor/old/new", async () => {
    const inserted: Record<string, unknown>[] = [];
    const client = {
      from(table: string) {
        assert.equal(table, "package_audit_log");
        return {
          insert(rows: Record<string, unknown>[]) {
            inserted.push(...rows);
            return Promise.resolve({ error: null });
          },
        };
      },
    };
    await logPackageFieldChanges(
      client as never,
      "11111111-1111-1111-1111-111111111111",
      "Drew",
      { overtime_hourly: 250, overtime_half_hourly: 0 },
      { overtime_hourly: 350, overtime_half_hourly: 0, name: "ignored" },
    );
    assert.equal(inserted.length, 1);
    assert.deepEqual(inserted[0], {
      package_id: "11111111-1111-1111-1111-111111111111",
      actor: "Drew",
      field: "overtime_hourly",
      old_value: "250",
      new_value: "350",
    });
  });

  it("no-ops when nothing changed", async () => {
    let called = false;
    const client = {
      from() {
        called = true;
        return { insert() { return Promise.resolve({ error: null }); } };
      },
    };
    await logPackageFieldChanges(
      client as never,
      "11111111-1111-1111-1111-111111111111",
      "Drew",
      { overtime_hourly: 250, overtime_half_hourly: 0 },
      { overtime_hourly: 250, overtime_half_hourly: 0 },
    );
    assert.equal(called, false);
  });
});
