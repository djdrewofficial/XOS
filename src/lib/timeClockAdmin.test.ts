import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { requireOffice } from "./fieldStaff.ts";
import type { Me } from "./auth.ts";
import {
  discoverOpenPunches,
  formatDurationHms,
  matchesStatusFilter,
  planDayShiftRecompute,
  punchHistoryBucket,
  runningDurationMs,
  statusLabel,
  sumStaffTotals,
  type HistoryAssignmentRow,
} from "./timeClockAdmin.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

function me(fieldStaff: boolean): Me {
  return {
    userId: "u1",
    accountType: "staff",
    employeeId: "e1",
    role: fieldStaff ? "employee" : "admin",
    fieldStaff,
  } as unknown as Me;
}

describe("timeClockAdmin helpers", () => {
  it("buckets timesheet statuses for history filters", () => {
    assert.equal(punchHistoryBucket("open", true), "open");
    assert.equal(punchHistoryBucket("locked", false), "approved");
    assert.equal(punchHistoryBucket("approved", false), "approved");
    assert.equal(punchHistoryBucket("paid", false), "paid");
    assert.equal(punchHistoryBucket("submitted", false), "pending");
    assert.equal(punchHistoryBucket("open", false), "pending");
    assert.equal(matchesStatusFilter("approved", "locked", false), true);
    assert.equal(matchesStatusFilter("open", "locked", false), false);
    assert.equal(statusLabel("locked", false), "Approved");
    assert.equal(statusLabel("open", true), "Open punch");
  });

  it("discovers open punches per employee with location flag", () => {
    const open = discoverOpenPunches([
      {
        employee_id: "a",
        event_staff_id: "es1",
        staff_shift_id: null,
        punch_type: "in",
        punched_at: "2026-06-01T12:00:00.000Z",
        location_missing: true,
      },
      {
        employee_id: "b",
        event_staff_id: "es2",
        staff_shift_id: null,
        punch_type: "in",
        punched_at: "2026-06-01T10:00:00.000Z",
        location_missing: false,
      },
      {
        employee_id: "b",
        event_staff_id: "es2",
        staff_shift_id: null,
        punch_type: "out",
        punched_at: "2026-06-01T14:00:00.000Z",
        location_missing: false,
      },
    ]);
    assert.equal(open.length, 1);
    assert.equal(open[0]!.employeeId, "a");
    assert.equal(open[0]!.kind, "event");
    assert.equal(open[0]!.locationMissing, true);
  });

  it("formats running duration", () => {
    assert.equal(formatDurationHms(65_000), "1m 05s");
    assert.equal(formatDurationHms(3_661_000), "1h 01m");
    assert.ok(runningDurationMs("2020-01-01T00:00:00.000Z", Date.parse("2020-01-01T01:00:00.000Z")) === 3_600_000);
  });

  it("reuses buildDayShiftHandoffPunches for admin recompute", async () => {
    const { nyDateTimeToIso } = await import("./staffHome.ts");
    const open = {
      eventStaffId: "es1",
      eventId: "e1",
      eventDate: "2026-07-01",
      role: "DJ",
      assignStart: null,
      assignEnd: null,
      eventSetup: "14:00:00",
      eventStart: "16:00:00",
      eventEnd: "22:00:00",
      eventName: "A",
    };
    const next = {
      eventStaffId: "es2",
      eventId: "e2",
      eventDate: "2026-07-01",
      role: "DJ",
      assignStart: null,
      assignEnd: null,
      eventSetup: "18:00:00",
      eventStart: "19:00:00",
      eventEnd: "23:00:00",
      eventName: "B",
    };
    const realIn = nyDateTimeToIso("2026-07-01", "13:00:00")!;
    const realOut = nyDateTimeToIso("2026-07-01", "23:00:00")!;
    const { handoffs, finalOutAssignment } = planDayShiftRecompute({
      employeeId: "emp",
      openAssignment: open,
      chainCandidates: [open, next],
      realInAt: realIn,
      realOutAt: realOut,
    });
    assert.ok(handoffs.length >= 2);
    assert.equal(finalOutAssignment.eventStaffId, "es2");
  });

  it("sums staff totals for the history range", () => {
    const rows = [
      {
        employeeId: "a",
        employeeName: "Ann",
        hours: 2,
        pay: 50,
      },
      {
        employeeId: "a",
        employeeName: "Ann",
        hours: 3,
        pay: 75,
      },
      {
        employeeId: "b",
        employeeName: "Bob",
        hours: 1,
        pay: 20,
      },
    ] as HistoryAssignmentRow[];
    const totals = sumStaffTotals(rows);
    assert.equal(totals.get("a")!.hours, 5);
    assert.equal(totals.get("a")!.pay, 125);
    assert.equal(totals.get("b")!.count, 1);
  });
});

describe("admin punch edit permissions + audit wiring", () => {
  it("requireOffice blocks field staff", () => {
    assert.throws(() => requireOffice(me(true)), /Not authorized/);
    assert.doesNotThrow(() => requireOffice(me(false)));
  });

  it("admin punch actions require payroll edit + office + reason/audit", () => {
    const actions = read("src/app/(app)/time-clock/actions.ts");
    const ops = read("src/lib/timeClockOps.ts");
    for (const fn of [
      "adminUpsertPunch",
      "adminCloseOpenPunch",
      "adminRecomputeDayHandoffs",
      "approveTimesheet",
      "approveStaffShift",
      "unlockTimesheet",
      "unlockStaffShift",
    ]) {
      assert.match(actions, new RegExp(`export async function ${fn}`));
    }
    assert.match(actions, /requireModule\("payroll", "edit"/);
    assert.match(actions, /requireOffice\(await getMe/);
    assert.match(actions, new RegExp('from "@/lib/timeClockOps"'));
    assert.match(actions, /adminEditPunch|adminAddPunch|adminDeletePunch/);
    assert.match(actions, /opsCloseOpenPunch|adminRecomputeDaySplit|approveTimesheets|unapproveTimesheets/);
    assert.match(actions, /A reason is required for punch edits/);
    // Shared ops own the DB audit + RPCs (UI + MCP reuse them).
    assert.match(ops, /time_punch_edits/);
    assert.match(ops, /xos_time_punch_admin_update/);
    assert.match(ops, /xos_time_punch_admin_soft_delete/);
    assert.match(ops, /buildDayShiftHandoffPunches/);
    // Field staff self-punch path must not call requireOffice (they punch themselves).
    const selfStart = actions.indexOf("export async function selfPunch(");
    const selfGeneral = actions.indexOf("export async function selfPunchGeneralShift(");
    const officeHelper = actions.indexOf("async function officeEditor(");
    const adminStart = actions.indexOf("export async function adminUpsertPunch(");
    assert.ok(selfStart >= 0 && selfGeneral > selfStart && officeHelper > selfGeneral && adminStart > officeHelper);
    assert.doesNotMatch(actions.slice(selfStart, selfGeneral), /requireOffice\(/);
    assert.doesNotMatch(actions.slice(selfGeneral, officeHelper), /requireOffice\(/);
    assert.match(actions.slice(officeHelper, adminStart + 400), /requireOffice\(/);
  });

  it("admin Time Clock page is office/payroll-only", () => {
    const page = read("src/app/(app)/time-clock/page.tsx");
    assert.match(page, /requireModule\("payroll", "view"/);
    assert.match(page, /me\.fieldStaff\) redirect\("\/no-access"\)/);
    assert.match(page, /TimeClockAdminClient/);
    assert.match(page, /Clocked in now|clockedIn/);
  });

  it("migration 00253 extends admin update for reassignment", () => {
    const sql = read("supabase/migrations/00253_time_punch_admin_reassign.sql");
    assert.match(sql, /xos_time_punch_admin_update/);
    assert.match(sql, /event_staff_id/);
    assert.match(sql, /staff_shift_id/);
    assert.match(sql, /only office can edit punches/);
  });

  it("nav + search + permissions register /time-clock under payroll", () => {
    const perms = read("src/lib/permissions.ts");
    assert.match(perms, /routes: \["\/payroll", "\/time-clock"\]/);
    const sidebar = read("src/components/Sidebar.tsx");
    assert.match(sidebar, /href: "\/time-clock"/);
    assert.match(sidebar, /label: "Time Clock"/);
    const search = read("src/app/api/search/route.ts");
    assert.match(search, /href: "\/time-clock"/);
    assert.match(search, /Time Clock Settings/);
  });

  it("settings page uses Row layout and Advanced section + link to admin page", () => {
    const page = read("src/app/(app)/settings/time-clock/page.tsx");
    assert.match(page, /TimeClockSettingsForm/);
    assert.match(page, /href="\/time-clock"/);
    const form = read("src/components/TimeClockSettingsForm.tsx");
    assert.match(form, /Company policy/);
    assert.match(form, /ADVANCED \(NOT USED BY CURRENT POLICY\)/);
    assert.match(form, /<Row/);
    assert.match(form, /geofence_enabled/);
    assert.match(form, /href="\/time-clock"/);
    // Dependent fields stay mounted via hidden inputs when parent is off
    assert.match(form, /type="hidden" name="rounding_minutes"/);
    assert.match(form, /type="hidden" name="geofence_radius_m"/);
  });
});
