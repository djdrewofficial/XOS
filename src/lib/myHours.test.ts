import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  formatStatusLabel,
  hoursFromPunchPairs,
  monthKeyFromInstant,
  groupHoursByMonth,
  type HoursRow,
} from "./myHours.ts";

describe("formatStatusLabel", () => {
  it("maps denied and declined to Declined; keeps Pending/Approved/Paid", () => {
    assert.equal(formatStatusLabel("denied"), "Declined");
    assert.equal(formatStatusLabel("declined"), "Declined");
    assert.equal(formatStatusLabel("pending"), "Pending");
    assert.equal(formatStatusLabel("submitted"), "Submitted");
    assert.equal(formatStatusLabel("approved"), "Approved");
    assert.equal(formatStatusLabel("paid"), "Paid");
  });
});

describe("hoursFromPunchPairs", () => {
  it("sums in→out pairs without OT or rounding tricks", () => {
    const hours = hoursFromPunchPairs([
      { punch_type: "in", punched_at: "2026-07-01T14:00:00Z" },
      { punch_type: "out", punched_at: "2026-07-01T16:30:00Z" },
      { punch_type: "in", punched_at: "2026-07-01T18:00:00Z" },
      { punch_type: "out", punched_at: "2026-07-01T19:00:00Z" },
    ]);
    assert.equal(hours, 3.5);
  });

  it("ignores soft-deleted punches", () => {
    const hours = hoursFromPunchPairs([
      { punch_type: "in", punched_at: "2026-07-01T14:00:00Z", deleted_at: "2026-07-01T14:01:00Z" },
      { punch_type: "in", punched_at: "2026-07-01T15:00:00Z" },
      { punch_type: "out", punched_at: "2026-07-01T16:00:00Z" },
    ]);
    assert.equal(hours, 1);
  });
});

describe("month grouping", () => {
  it("keys Eastern calendar months", () => {
    // 2026-07-01 03:30 UTC is still June 30 Eastern.
    assert.equal(monthKeyFromInstant("2026-07-01T03:30:00Z"), "2026-06");
    assert.equal(monthKeyFromInstant("2026-07-01T16:00:00Z"), "2026-07");
  });

  it("groups items and totals hours", () => {
    const rows: HoursRow[] = [
      {
        id: "a",
        kind: "event",
        label: "A",
        dateKey: "2026-07-01T16:00:00Z",
        hours: 2,
        checkedInAt: null,
        checkedOutAt: null,
        status: "open",
        eventStaffId: "a",
        staffShiftId: null,
      },
      {
        id: "b",
        kind: "shift",
        label: "B",
        dateKey: "2026-07-15T16:00:00Z",
        hours: 3,
        checkedInAt: null,
        checkedOutAt: null,
        status: "open",
        eventStaffId: null,
        staffShiftId: "s",
      },
      {
        id: "c",
        kind: "event",
        label: "C",
        dateKey: "2026-08-01T16:00:00Z",
        hours: 1,
        checkedInAt: null,
        checkedOutAt: null,
        status: "open",
        eventStaffId: "c",
        staffShiftId: null,
      },
    ];
    const buckets = groupHoursByMonth(rows);
    assert.equal(buckets.length, 2);
    assert.equal(buckets[0]!.key, "2026-08");
    assert.equal(buckets[1]!.key, "2026-07");
    assert.equal(buckets[1]!.totalHours, 5);
  });
});

describe("own-only pay and receipts wiring", () => {
  it("My Pay page loads own payables only", () => {
    const page = readFileSync(join(process.cwd(), "src/app/(app)/my/pay/page.tsx"), "utf8");
    assert.match(page, /payroll_payables/);
    assert.match(page, /employee_id/);
    assert.match(page, /me\.employeeId/);
    assert.doesNotMatch(page, /generatePayables|Add Payable/);
  });

  it("receipts staff submit; office approve creates payable; staff cannot self-approve", () => {
    const staff = readFileSync(join(process.cwd(), "src/app/(app)/my/receipts/actions.ts"), "utf8");
    assert.match(staff, /staff-receipts/);
    assert.match(staff, /staff_reimbursements/);
    assert.match(staff, /assertNotImpersonating/);
    assert.match(staff, /createAdminClient/);
    assert.doesNotMatch(staff, /status:\s*['\"]approved['\"]|status:\s*['\"]paid['\"]/);

    const office = readFileSync(join(process.cwd(), "src/app/(app)/payroll/receipts/actions.ts"), "utf8");
    assert.match(office, /requireOffice/);
    assert.match(office, /source:\s*[\"']reimbursement[\"']/);
    assert.match(office, /You can't approve your own receipt/);
    assert.match(office, /create_expense/);
  });

  it("hour change request covers general shifts and blocks impersonation", () => {
    const actions = readFileSync(join(process.cwd(), "src/app/(app)/my/hours/actions.ts"), "utf8");
    assert.match(actions, /staff_shift_id/);
    assert.match(actions, /timesheet_change_requests/);
    assert.match(actions, /assertNotImpersonating/);
    // Event-only inserts must omit staff_shift_id until the column exists.
    assert.match(actions, /if \(staffShiftId\) insert\.staff_shift_id = staffShiftId/);
    assert.doesNotMatch(actions, /dispatchNotification/);
    const page = readFileSync(join(process.cwd(), "src/app/(app)/my/hours/page.tsx"), "utf8");
    assert.match(page, /formatStatusLabel/);
    assert.match(page, /requestHoursChange/);
  });

  it("My Hours falls back without general shifts and never shows migration filenames", () => {
    const page = readFileSync(join(process.cwd(), "src/app/(app)/my/hours/page.tsx"), "utf8");
    assert.match(page, /loadOwnPunches/);
    assert.match(page, /Warehouse and errands clock-in is not set up yet/);
    assert.match(page, /event hours still show/);
    // Staff-facing copy must not cite migration numbers or filenames.
    assert.doesNotMatch(page, /00230|00247/);
    const staffNote = page.match(/Warehouse and errands clock-in is not set up yet[\s\S]{0,200}/)?.[0] ?? "";
    assert.doesNotMatch(staffNote, /migration/i);
  });
});

describe("migrations shape (not applied)", () => {
  it("00247 hardens staff_shifts INSERT, TCR pending, and one open punch", () => {
    const s47 = readFileSync(join(process.cwd(), "supabase/migrations/00247_staff_general_shifts.sql"), "utf8");
    assert.match(s47, /create table if not exists public\.work_types/);
    assert.match(s47, /create table if not exists public\.staff_shifts/);
    assert.match(s47, /time_punches_parent_xor/);
    assert.match(s47, /staff_shift_id/);
    assert.match(s47, /xos_time_punches_before_write/);
    // (1) staff cannot write own pay on shift insert
    assert.match(s47, /new\.status := 'open'/);
    assert.match(s47, /new\.timesheet_rate := emp_rate/);
    assert.match(s47, /new\.timesheet_amount := null/);
    assert.match(s47, /new\.approved_by := null/);
    assert.match(s47, /new\.payable_id := null/);
    // (3) TCR forced pending
    assert.match(s47, /xos_tcr_field_guard/);
    assert.match(s47, /new\.status := 'pending'/);
    assert.match(s47, /status = 'pending'/);
    assert.match(s47, /reviewed_by is null/);
    // (6) one open Clock in at DB layer for field staff
    assert.match(s47, /xos_employee_has_open_punch/);
    assert.match(s47, /already on the clock/);
    assert.match(s47, /pg_advisory_xact_lock/);
    // Clients must not execute the open-punch probe
    assert.match(s47, /revoke all on function public\.xos_employee_has_open_punch\(uuid\) from public, anon, authenticated/);
    assert.match(s47, /grant execute on function public\.xos_employee_has_open_punch\(uuid\) to service_role/);
    // Field-staff INSERT nulls stamps (punches/sync own them)
    assert.match(s47, /new\.checked_in_at := null/);
    assert.match(s47, /new\.checked_out_at := null/);
    assert.match(s47, /new\.location_missing := false/);
    // TCR apply replaces only requested punch side; staff+office authz; no p_editor_id
    assert.match(s47, /xos_apply_staff_shift_timesheet_fix/);
    assert.match(s47, /drop function if exists public\.xos_apply_staff_shift_timesheet_fix\(uuid, timestamptz, timestamptz, text, uuid\)/);
    assert.match(s47, /xos_is_staff\(\)/);
    assert.match(s47, /xos_current_employee_id\(\)/);
    assert.match(s47, /Clock in must be before Clock out/);
    assert.doesNotMatch(s47, /p_editor_id/);

    const s48 = readFileSync(join(process.cwd(), "supabase/migrations/00248_staff_own_pay_read.sql"), "utf8");
    assert.match(s48, /payroll_payables/);
    assert.match(s48, /employee_id = xos_current_employee_id/);
    assert.match(s48, /payroll_payments/);

    const s49 = readFileSync(join(process.cwd(), "supabase/migrations/00249_staff_reimbursements.sql"), "utf8");
    assert.match(s49, /staff_reimbursements/);
    assert.match(s49, /staff-receipts/);
    assert.match(s49, /general_shift/);
    assert.match(s49, /reimbursement/);
    // (A) clients cannot reach tables/storage via sees_all_events alone
    assert.match(s47, /create policy "staff only" on public\.work_types/);
    assert.match(s47, /create policy "staff only" on public\.staff_shifts/);
    assert.match(s47, /using \(xos_is_staff\(\)\) with check \(xos_is_staff\(\)\)/);
    assert.doesNotMatch(s47, /create policy "authenticated full access"/);
    assert.match(s49, /create policy "staff only" on public\.staff_reimbursements/);
    assert.doesNotMatch(s49, /create policy "authenticated full access"/);
    assert.match(s49, /xos_is_staff\(\) and xos_sees_all_events\(\)/);
    // (F) drop the policy names we create (re-runnable)
    assert.match(s49, /drop policy if exists "staff-receipts office update"/);
    assert.match(s49, /drop policy if exists "staff-receipts office delete"/);
  });

  it("payroll marks shifts/receipts paid and TCR applies shift punches", () => {
    const payroll = readFileSync(join(process.cwd(), "src/app/(app)/payroll/actions.ts"), "utf8");
    assert.match(payroll, /staff_shifts/);
    assert.match(payroll, /staff_reimbursements/);
    // Paid stamps live in applyPayablePaidStamp (shared with MCP); logPayment calls it.
    assert.match(payroll, /applyPayablePaidStamp/);
    assert.match(payroll, /applyStaffShiftTimesheetFix/);
    assert.match(payroll, /status:\s*["']denied["']/);

    const clock = readFileSync(join(process.cwd(), "src/app/(app)/time-clock/actions.ts"), "utf8");
    const ops = readFileSync(join(process.cwd(), "src/lib/timeClockOps.ts"), "utf8");
    assert.match(clock, /applyStaffShiftTimesheetFix/);
    assert.match(clock, /xos_apply_staff_shift_timesheet_fix/);
    assert.doesNotMatch(clock, /p_editor_id/);
    assert.match(clock, /createClient\(\)/);
    assert.match(clock, /unlockStaffShift/);
    assert.match(clock, new RegExp('from "@/lib/timeClockOps"'));
    // Approve / rate / open-punch rules live in shared ops (UI + MCP).
    assert.match(ops, /staff_shift_id|staffShiftIds/);
    assert.match(ops, /Only open or submitted shifts can be approved/);
    assert.match(ops, /You can't approve your own shift/);
    assert.match(ops, /Number\(emp\?\.hourly_rate\)/);
    assert.match(ops, /findOpenPunch/);
    assert.match(ops, /status:\s*["']paid["']/);
    // Must not wipe all punches then insert only one side
    assert.doesNotMatch(clock, /soft-deletes every live punch|for \(const p of existing/);
    assert.doesNotMatch(ops, /soft-deletes every live punch|for \(const p of existing/);
  });

  it("staff-facing setup notes never cite migration filenames", () => {
    const receipts = readFileSync(join(process.cwd(), "src/app/(app)/my/receipts/page.tsx"), "utf8");
    const pay = readFileSync(join(process.cwd(), "src/app/(app)/my/pay/page.tsx"), "utf8");
    const general = readFileSync(join(process.cwd(), "src/components/GeneralShiftClockIn.tsx"), "utf8");
    for (const src of [receipts, pay, general]) {
      assert.doesNotMatch(src, /00248|00249|00247/);
      assert.doesNotMatch(src, /\.sql/);
    }
    assert.doesNotMatch(receipts, /Apply migration/i);
    assert.doesNotMatch(pay, /needs migration/i);
    assert.doesNotMatch(general, /work types migration/i);
  });
});
