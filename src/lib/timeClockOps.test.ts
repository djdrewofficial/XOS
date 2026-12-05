import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { ALWAYS_HUMAN_APPROVAL_TOOLS, skipsXosApproval, toolAlwaysNeedsHumanApproval } from "./mcp/auth.ts";
import { markTimeClockPaid } from "./timeClockOps.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

type Row = Record<string, unknown>;

function chainable(result: { data: unknown; error: null }) {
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
                        payments: [{ amount: 245 }],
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
