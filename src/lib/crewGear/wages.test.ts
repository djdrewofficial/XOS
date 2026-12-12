import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canViewCrewWages, gateStaffWagesForViewer, stripEmployeePay, stripWageFields } from "./wages.ts";

describe("canViewCrewWages", () => {
  it("allows owner and admin only", () => {
    assert.equal(canViewCrewWages({ accountType: "staff", role: "master_admin" }), true);
    assert.equal(canViewCrewWages({ accountType: "staff", role: "admin" }), true);
    assert.equal(canViewCrewWages({ accountType: "staff", role: "salesperson" }), false);
    assert.equal(canViewCrewWages({ accountType: "staff", role: "employee" }), false);
    assert.equal(canViewCrewWages(null), false);
  });
});

describe("gateStaffWagesForViewer", () => {
  const rows = [
    {
      id: "s1",
      employee_id: "e1",
      flat_wage: 400,
      pay_type: "flat",
      hourly_rate_override: null,
      timesheet_amount: 400,
      timesheet_rate: 50,
      timesheet_hours: 8,
      employee: { first_name: "Alex", hourly_rate: 50 },
    },
    {
      id: "s2",
      employee_id: "e2",
      flat_wage: 200,
      pay_type: "hourly",
      hourly_rate_override: 40,
      employee: { first_name: "Sam", hourly_rate: 40 },
    },
  ];

  it("leaves rows unchanged when event_page_v2 is off", () => {
    const out = gateStaffWagesForViewer(rows, {
      eventPageV2: false,
      me: { accountType: "staff", role: "salesperson" },
    });
    assert.equal(out[0]!.flat_wage, 400);
    assert.equal(out[1]!.flat_wage, 200);
  });

  it("strips wages for salesperson when v2 is on", () => {
    const out = gateStaffWagesForViewer(rows, {
      eventPageV2: true,
      me: { accountType: "staff", role: "salesperson" },
    });
    assert.equal(out[0]!.flat_wage, null);
    assert.equal(out[0]!.pay_type, null);
    assert.equal((out[0]!.employee as { hourly_rate: unknown }).hourly_rate, null);
    assert.equal(out[1]!.hourly_rate_override, null);
  });

  it("keeps wages for owner when v2 is on", () => {
    const out = gateStaffWagesForViewer(rows, {
      eventPageV2: true,
      me: { accountType: "staff", role: "master_admin" },
    });
    assert.equal(out[0]!.flat_wage, 400);
  });

  it("field staff only see their own row", () => {
    const out = gateStaffWagesForViewer(rows, {
      eventPageV2: true,
      me: { accountType: "staff", role: "employee", fieldStaff: true, employeeId: "e2" },
    });
    assert.equal(out.length, 1);
    assert.equal(out[0]!.employee_id, "e2");
    assert.equal(out[0]!.flat_wage, 200);
  });
});

describe("stripWageFields", () => {
  it("nulls pay keys and employee hourly_rate", () => {
    const stripped = stripWageFields({
      id: "x",
      flat_wage: 1,
      pay_type: "flat",
      employee: { hourly_rate: 9, first_name: "A" },
    });
    assert.equal(stripped.flat_wage, null);
    assert.equal(stripped.pay_type, null);
    assert.equal((stripped.employee as { hourly_rate: unknown; first_name: string }).hourly_rate, null);
    assert.equal((stripped.employee as { first_name: string }).first_name, "A");
  });

  it("leaves no pay value in a full prod-shaped event_staff + employee row (salesperson, v2 on)", () => {
    // Every pay column event_staff / employees have in prod (information_schema, Dec 2026).
    const row = {
      id: "s1", employee_id: "e1", role: "DJ", pay_type: "hourly", flat_wage: 777, hourly_rate_override: 66,
      timesheet_status: "approved", timesheet_hours: 5.5, timesheet_amount: 363, timesheet_rate: 66,
      employee: { id: "e1", first_name: "Pat", hourly_rate: 55, addon_commission_pct: 12, sales_commission_pct: 9 },
    };
    const [out] = gateStaffWagesForViewer([row], { eventPageV2: true, me: { accountType: "staff", role: "salesperson" } });
    const json = JSON.stringify(out);
    for (const v of ["777", "66", "5.5", "363", "55", "12", "9"]) {
      assert.doesNotMatch(json, new RegExp(`:${v.replace(".", "\\.")}[,}]`), `leaked ${v}`);
    }
    assert.equal(out!.pay_type, null);
    assert.equal((out!.employee as { first_name: string }).first_name, "Pat");
    assert.equal(stripEmployeePay({ hourly_rate: 1, sales_commission_pct: 2, first_name: "x" }).sales_commission_pct, null);
  });
});
