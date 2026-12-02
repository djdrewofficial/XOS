import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { generalShiftPayableAmount } from "./payroll.ts";

describe("generalShiftPayableAmount (do not trust staff-written amount)", () => {
  it("pays hours × rate when amount is set but not office-approved", () => {
    // Staff could have written timesheet_amount=9999 before the INSERT guard.
    const amount = generalShiftPayableAmount(
      {
        status: "open",
        timesheet_amount: 9999,
        timesheet_hours: 2,
        timesheet_rate: 25,
        approved_by: null,
        checked_in_at: "2026-07-01T14:00:00Z",
        checked_out_at: "2026-07-01T16:00:00Z",
      },
      { hourly_rate: 20 },
    );
    assert.equal(amount, 50); // 2h × $25 snapshot
  });

  it("uses current employee hourly_rate when no snapshot", () => {
    const amount = generalShiftPayableAmount(
      {
        status: "open",
        timesheet_amount: null,
        timesheet_hours: 3,
        timesheet_rate: null,
        approved_by: null,
        checked_in_at: "2026-07-01T14:00:00Z",
        checked_out_at: "2026-07-01T17:00:00Z",
      },
      { hourly_rate: 18 },
    );
    assert.equal(amount, 54);
  });

  it("trusts timesheet_amount only when office approved (approved_by + locked status)", () => {
    const amount = generalShiftPayableAmount(
      {
        status: "locked",
        timesheet_amount: 80,
        timesheet_hours: 2,
        timesheet_rate: 25,
        approved_by: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        checked_in_at: "2026-07-01T14:00:00Z",
        checked_out_at: "2026-07-01T16:00:00Z",
      },
      { hourly_rate: 25 },
    );
    assert.equal(amount, 80);
  });

  it("falls back to clocked span when hours snapshot missing", () => {
    const amount = generalShiftPayableAmount(
      {
        status: "open",
        timesheet_amount: null,
        timesheet_hours: null,
        timesheet_rate: 10,
        approved_by: null,
        checked_in_at: "2026-07-01T14:00:00Z",
        checked_out_at: "2026-07-01T15:30:00Z",
      },
      { hourly_rate: 10 },
    );
    assert.equal(amount, 15);
  });

  it("generatePayables uses generalShiftPayableAmount", () => {
    const src = readFileSync(join(process.cwd(), "src/app/(app)/payroll/actions.ts"), "utf8");
    assert.match(src, /generalShiftPayableAmount/);
    assert.match(src, /approved_by/);
  });
});
