import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { ALWAYS_HUMAN_APPROVAL_TOOLS, skipsXosApproval, toolAlwaysNeedsHumanApproval } from "./mcp/auth.ts";
import { assertPayableRemovable } from "./payrollPayments.ts";
import {
  approveTimesheets,
  markTimeClockPaid,
  markTimeClockUnpaid,
} from "./timeClockOps.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

type Row = Record<string, unknown>;

function chainable(result: { data: unknown; error: unknown }) {
  const api: Record<string, unknown> = {};
  const self = () => api;
  for (const m of ["select", "eq", "in", "update", "insert", "order", "limit", "gte", "lte", "is"]) {
    api[m] = () => self();
  }
  api.maybeSingle = async () => result;
  api.single = async () => result;
  // await table.insert(...)
  api.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve({ data: null, error: null }).then(resolve, reject);
  return api;
}

describe("timeClockOps MCP surface", () => {
  it("registers the eleven timeclock_* tools with money.payroll and confirm flags", () => {
    const src = read("src/lib/mcp/tools/timeClock.ts");
    const names = [
      "timeclock_list_clocked_in",
      "timeclock_list_punches",
      "timeclock_edit_punch",
      "timeclock_add_punch",
      "timeclock_close_punch",
      "timeclock_delete_punch",
      "timeclock_approve",
      "timeclock_unapprove",
      "timeclock_recompute_split",
      "timeclock_mark_paid",
      "timeclock_mark_unpaid",
    ];
    for (const name of names) {
      assert.match(src, new RegExp(`name: "${name}"`));
      assert.match(src, new RegExp(`name: "${name}"[\\s\\S]*?scopes: \\["money\\.payroll"\\]`));
    }
    assert.match(src, /name: "timeclock_list_clocked_in"[\s\S]*?confirm: false/);
    assert.match(src, /name: "timeclock_list_punches"[\s\S]*?confirm: false/);
    assert.match(src, /name: "timeclock_edit_punch"[\s\S]*?confirm: true/);
    assert.match(src, /name: "timeclock_mark_paid"[\s\S]*?confirm: true/);
    assert.match(src, /from "@\/lib\/timeClockOps"/);
  });

  it("keeps delete + mark_unpaid in ALWAYS_HUMAN even for trusted tokens", () => {
    assert.ok((ALWAYS_HUMAN_APPROVAL_TOOLS as readonly string[]).includes("timeclock_delete_punch"));
    assert.ok((ALWAYS_HUMAN_APPROVAL_TOOLS as readonly string[]).includes("timeclock_mark_unpaid"));
    assert.equal(toolAlwaysNeedsHumanApproval({ name: "timeclock_delete_punch" }), true);
    assert.equal(toolAlwaysNeedsHumanApproval({ name: "timeclock_mark_unpaid" }), true);
    assert.equal(
      skipsXosApproval({ name: "timeclock_delete_punch", confirm: true }, { auto_approve: true }),
      false,
    );
    assert.equal(
      skipsXosApproval({ name: "timeclock_mark_unpaid", confirm: true }, { auto_approve: true }),
      false,
    );
    assert.equal(
      skipsXosApproval(
        { name: "timeclock_mark_paid", confirm: true, scopes: ["money.payroll"] },
        { auto_approve: true },
      ),
      true,
    );
  });

  it("refuses mark_paid on unapproved event timesheets and shifts", async () => {
    const openAdmin = {
      from(table: string) {
        if (table === "event_staff") {
          return chainable({
            data: {
              id: "es1",
              employee_id: "e1",
              event_id: "ev1",
              timesheet_status: "open",
              timesheet_amount: 100,
              timesheet_payable_id: null,
            },
            error: null,
          });
        }
        throw new Error(`unexpected ${table}`);
      },
    };
    const open = await markTimeClockPaid(openAdmin as never, { eventStaffIds: ["es1"] });
    assert.match(String(open.results[0]?.error), /not approved/i);

    const submittedAdmin = {
      from(table: string) {
        if (table === "event_staff") {
          return chainable({
            data: {
              id: "es2",
              employee_id: "e1",
              event_id: "ev1",
              timesheet_status: "submitted",
              timesheet_amount: 100,
              timesheet_payable_id: null,
            },
            error: null,
          });
        }
        throw new Error(`unexpected ${table}`);
      },
    };
    const submitted = await markTimeClockPaid(submittedAdmin as never, { eventStaffIds: ["es2"] });
    assert.match(String(submitted.results[0]?.error), /not approved/i);

    const shiftAdmin = {
      from(table: string) {
        if (table === "staff_shifts") {
          return chainable({
            data: {
              id: "ss1",
              employee_id: "e1",
              status: "open",
              timesheet_amount: 80,
              payable_id: null,
            },
            error: null,
          });
        }
        throw new Error(`unexpected ${table}`);
      },
    };
    const shift = await markTimeClockPaid(shiftAdmin as never, { staffShiftIds: ["ss1"] });
    assert.match(String(shift.results[0]?.error), /not approved/i);
  });

  it("marks locked timesheets paid through payroll_payments + payable stamp", async () => {
    const paymentInserts: Row[] = [];
    const staffStamps: Row[] = [];
    const recorded: Row[] = [];
    const admin = {
      from(table: string) {
        if (table === "event_staff") {
          return {
            select() {
              return {
                eq() {
                  return {
                    maybeSingle: async () => ({
                      data: {
                        id: "es-locked",
                        employee_id: "e1",
                        event_id: "ev1",
                        timesheet_status: "locked",
                        timesheet_amount: 245,
                        timesheet_payable_id: "pay-1",
                      },
                      error: null,
                    }),
                  };
                },
              };
            },
            update(patch: Row) {
              staffStamps.push(patch);
              return { eq: () => Promise.resolve({ error: null }) };
            },
          };
        }
        if (table === "payroll_payments") {
          return {
            insert(row: Row) {
              paymentInserts.push(row);
              recorded.push({ ...row, voided_at: null });
              return Promise.resolve({ error: null });
            },
          };
        }
        if (table === "payroll_payables") {
          return {
            select() {
              return {
                eq() {
                  return {
                    maybeSingle: async () => ({
                      data: {
                        id: "pay-1",
                        amount_owed: 245,
                        payments: recorded.map((r) => ({
                          amount: r.amount,
                          voided_at: r.voided_at ?? null,
                        })),
                      },
                      error: null,
                    }),
                  };
                },
              };
            },
          };
        }
        if (table === "staff_shifts" || table === "staff_reimbursements") {
          return {
            update() {
              return { eq: () => Promise.resolve({ error: null }) };
            },
          };
        }
        throw new Error(`unexpected table ${table}`);
      },
    };

    const result = await markTimeClockPaid(admin as never, {
      eventStaffIds: ["es-locked"],
      method: "ach",
      notes: "week of 6/1",
      paidAt: "2026-06-15T12:00:00.000Z",
    });
    assert.equal(result.ok, true);
    assert.equal(result.results[0]?.payable_id, "pay-1");
    assert.equal(result.results[0]?.error, undefined);
    assert.equal(paymentInserts.length, 1);
    assert.equal(paymentInserts[0]?.payable_id, "pay-1");
    assert.equal(paymentInserts[0]?.amount, 245);
    assert.equal(paymentInserts[0]?.method, "ach");
    assert.ok(staffStamps.some((u) => u.timesheet_status === "paid"));
  });

  it("W2: mark unpaid voids payments; remount mark paid only records the remaining amount", async () => {
    const payments: Row[] = [{ id: "pp1", amount: 150, voided_at: null }];
    const voids: Row[] = [];
    const inserts: Row[] = [];
    const edits: Row[] = [];
    let status = "paid";

    const admin = {
      from(table: string) {
        if (table === "event_staff") {
          return {
            select() {
              return {
                eq() {
                  return {
                    maybeSingle: async () => ({
                      data: {
                        id: "es1",
                        employee_id: "e1",
                        event_id: "ev1",
                        timesheet_status: status,
                        timesheet_amount: 150,
                        timesheet_payable_id: "pay-1",
                      },
                      error: null,
                    }),
                  };
                },
              };
            },
            update(patch: Row) {
              if (typeof patch.timesheet_status === "string") status = patch.timesheet_status;
              return { eq: () => Promise.resolve({ error: null }) };
            },
          };
        }
        if (table === "payroll_payments") {
          return {
            update(patch: Row) {
              voids.push(patch);
              for (const p of payments) {
                if (!p.voided_at) Object.assign(p, patch);
              }
              return {
                eq() {
                  return {
                    is() {
                      return {
                        select: async () => ({
                          data: payments.filter((p) => p.voided_at).map((p) => ({ id: p.id })),
                          error: null,
                        }),
                      };
                    },
                  };
                },
              };
            },
            insert(row: Row) {
              inserts.push(row);
              payments.push({ id: `pp${payments.length + 1}`, ...row, voided_at: null });
              return Promise.resolve({ error: null });
            },
          };
        }
        if (table === "payroll_payables") {
          return {
            select() {
              return {
                eq() {
                  return {
                    maybeSingle: async () => ({
                      data: {
                        id: "pay-1",
                        amount_owed: 150,
                        payments: payments.map((p) => ({
                          amount: p.amount,
                          voided_at: p.voided_at ?? null,
                        })),
                      },
                      error: null,
                    }),
                  };
                },
              };
            },
          };
        }
        if (table === "time_punch_edits") {
          return {
            insert(row: Row) {
              edits.push(row);
              return Promise.resolve({ error: null });
            },
          };
        }
        if (table === "staff_shifts" || table === "staff_reimbursements") {
          return { update: () => ({ eq: () => Promise.resolve({ error: null }) }) };
        }
        throw new Error(`unexpected ${table}`);
      },
    };

    const unpaid = await markTimeClockUnpaid(admin as never, {
      eventStaffIds: ["es1"],
      reason: "wrong payee",
      editorEmployeeId: "editor-1",
    });
    assert.equal(unpaid.results[0]?.error, undefined);
    assert.equal(unpaid.results[0]?.voided, 1);
    assert.ok(payments[0]?.voided_at);
    assert.equal(status, "locked");
    assert.ok(edits.some((e) => (e.after_row as Row)?.timesheet_status === "locked"));

    const repaid = await markTimeClockPaid(admin as never, {
      eventStaffIds: ["es1"],
      method: "cash",
      paidAt: "2026-06-16T12:00:00.000Z",
    });
    assert.equal(repaid.results[0]?.error, undefined);
    assert.equal(inserts.length, 1);
    assert.equal(inserts[0]?.amount, 150);
    const active = payments.filter((p) => !p.voided_at).reduce((s, p) => s + Number(p.amount), 0);
    assert.equal(active, 150);
  });

  it("W2: mark paid refuses when remaining is already zero (no double record)", async () => {
    const admin = {
      from(table: string) {
        if (table === "event_staff") {
          return chainable({
            data: {
              id: "es1",
              employee_id: "e1",
              event_id: "ev1",
              timesheet_status: "locked",
              timesheet_amount: 150,
              timesheet_payable_id: "pay-1",
            },
            error: null,
          });
        }
        if (table === "payroll_payables") {
          return chainable({
            data: {
              id: "pay-1",
              amount_owed: 150,
              payments: [{ amount: 150, voided_at: null }],
            },
            error: null,
          });
        }
        throw new Error(`unexpected ${table}`);
      },
    };
    const result = await markTimeClockPaid(admin as never, { eventStaffIds: ["es1"] });
    assert.match(String(result.results[0]?.error), /fully paid/i);
  });

  it("W1: removePayable / MCP delete refuse payables with payment history", () => {
    assert.throws(() => assertPayableRemovable(2), /payment history/i);
    const actions = read("src/app/(app)/payroll/actions.ts");
    assert.match(actions, /assertPayableRemovable/);
    assert.match(actions, /voidPayablePayments|voidActivePayrollPayments/);
    assert.match(read("src/lib/officeRemaining.ts"), /payment history/);
    assert.match(read("supabase/migrations/00270_payroll_payment_guards.sql"), /on delete restrict/i);
    assert.match(read("src/app/(app)/payroll/page.tsx"), /r\.hasHistory/);
  });

  it("W3: punch query errors abort approval instead of locking $0", async () => {
    const updates: Row[] = [];
    const admin = {
      from(table: string) {
        if (table === "time_clock_settings") {
          return chainable({ data: { id: true, travel_pay_enabled: false }, error: null });
        }
        if (table === "event_staff") {
          return {
            select() {
              return {
                eq() {
                  return {
                    maybeSingle: async () => ({
                      data: {
                        id: "es1",
                        employee_id: "e2",
                        pay_type: "hourly",
                        hourly_rate_override: 25,
                        timesheet_status: "open",
                        employee: { hourly_rate: 25 },
                      },
                      error: null,
                    }),
                  };
                },
              };
            },
            update(patch: Row) {
              updates.push(patch);
              return {
                eq() {
                  return {
                    in() {
                      return {
                        select: async () => ({ data: [{ id: "es1" }], error: null }),
                      };
                    },
                  };
                },
              };
            },
          };
        }
        if (table === "time_punches") {
          return {
            select() {
              return {
                eq() {
                  return {
                    is: async () => ({
                      data: null,
                      error: { message: "connection reset" },
                    }),
                  };
                },
              };
            },
          };
        }
        throw new Error(`unexpected ${table}`);
      },
    };
    const { results } = await approveTimesheets(admin as never, {
      eventStaffIds: ["es1"],
      editorEmployeeId: "editor-1",
    });
    assert.match(String(results[0]?.error), /could not load punches/i);
    assert.equal(updates.length, 0);
  });

  it("W3: refuses to downgrade paid timesheets and blocks self-approval", async () => {
    const paidAdmin = {
      from(table: string) {
        if (table === "time_clock_settings") {
          return chainable({ data: null, error: null });
        }
        if (table === "event_staff") {
          return chainable({
            data: {
              id: "es-paid",
              employee_id: "e1",
              pay_type: "hourly",
              hourly_rate_override: 25,
              timesheet_status: "paid",
              employee: { hourly_rate: 25 },
            },
            error: null,
          });
        }
        throw new Error(`unexpected ${table}`);
      },
    };
    const paid = await approveTimesheets(paidAdmin as never, {
      eventStaffIds: ["es-paid"],
      editorEmployeeId: "editor-1",
    });
    assert.match(String(paid.results[0]?.error), /already paid/i);

    const lockedAdmin = {
      from(table: string) {
        if (table === "time_clock_settings") {
          return chainable({ data: null, error: null });
        }
        if (table === "event_staff") {
          return chainable({
            data: {
              id: "es-locked",
              employee_id: "e1",
              pay_type: "hourly",
              hourly_rate_override: 25,
              timesheet_status: "locked",
              employee: { hourly_rate: 25 },
            },
            error: null,
          });
        }
        throw new Error(`unexpected ${table}`);
      },
    };
    const locked = await approveTimesheets(lockedAdmin as never, {
      eventStaffIds: ["es-locked"],
      editorEmployeeId: "editor-1",
    });
    assert.match(String(locked.results[0]?.error), /open or submitted/i);

    const selfAdmin = {
      from(table: string) {
        if (table === "time_clock_settings") {
          return chainable({ data: null, error: null });
        }
        if (table === "event_staff") {
          return chainable({
            data: {
              id: "es-self",
              employee_id: "same-person",
              pay_type: "hourly",
              hourly_rate_override: 25,
              timesheet_status: "open",
              employee: { hourly_rate: 25 },
            },
            error: null,
          });
        }
        throw new Error(`unexpected ${table}`);
      },
    };
    const self = await approveTimesheets(selfAdmin as never, {
      eventStaffIds: ["es-self"],
      editorEmployeeId: "same-person",
    });
    assert.match(String(self.results[0]?.error), /own timesheet/i);
  });

  it("shares loaders with the /time-clock page and office actions", () => {
    const page = read("src/app/(app)/time-clock/page.tsx");
    const actions = read("src/app/(app)/time-clock/actions.ts");
    const tools = read("src/lib/mcp/tools/timeClock.ts");
    assert.match(page, /listClockedInNow/);
    assert.match(page, /listPunchHistory/);
    assert.match(actions, /from "@\/lib\/timeClockOps"/);
    assert.match(actions, /adminEditPunch|adminAddPunch|adminDeletePunch/);
    assert.match(actions, /opsCloseOpenPunch|approveTimesheets|unapproveTimesheets/);
    assert.match(tools, /from "@\/lib\/timeClockOps"/);
    assert.match(read("src/lib/mcp/tools/index.ts"), /timeClockTools/);
  });

  it("prefixes MCP audit reasons with the token name", () => {
    const ops = read("src/lib/timeClockOps.ts");
    assert.match(ops, /function auditReason/);
    assert.match(ops, /\[mcp:\$\{tokenName\}\]/);
    assert.match(ops, /resolveMcpPunchEditor/);
    assert.match(ops, /time_punch_edits/);
  });
});
