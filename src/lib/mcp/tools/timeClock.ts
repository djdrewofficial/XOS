/* Time Clock admin MCP tools — thin wrappers over @/lib/timeClockOps.
   Scope: money.payroll (same as payroll /timesheet tools). */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { LiveTool } from "../protocol";
import type { ToolContext } from "../types";
import type { JsonSchema } from "../validate";
import {
  adminAddPunch,
  adminCloseOpenPunch,
  adminDeletePunch,
  adminEditPunch,
  adminRecomputeDaySplit,
  approveTimesheets,
  clockedInPayload,
  listClockedInNow,
  listPunchHistory,
  markTimeClockPaid,
  markTimeClockUnpaid,
  punchHistoryPayload,
  resolveMcpPunchEditor,
  unapproveTimesheets,
} from "@/lib/timeClockOps";

const UUID: JsonSchema = { type: "string", format: "uuid" };
const STR: JsonSchema = { type: "string" };
const IDS: JsonSchema = { type: "array", items: UUID };

function obj(properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema {
  return { type: "object", additionalProperties: false, properties, required };
}

function adminOf(ctx: ToolContext): SupabaseClient {
  if (!ctx.admin || typeof ctx.admin.from !== "function") throw new Error("Database client is not available.");
  return ctx.admin;
}

function s(args: Record<string, unknown>, key: string): string | null {
  const value = args[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function n(args: Record<string, unknown>, key: string): number | null {
  return typeof args[key] === "number" && Number.isFinite(args[key]) ? (args[key] as number) : null;
}

function bool(args: Record<string, unknown>, key: string): boolean | null {
  return typeof args[key] === "boolean" ? args[key] : null;
}

function ids(args: Record<string, unknown>, key: string): string[] {
  const v = args[key];
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string" && !!x.trim());
}

async function editor(ctx: ToolContext, args: Record<string, unknown>) {
  return resolveMcpPunchEditor(adminOf(ctx), ctx.token.id, s(args, "edited_by_employee_id"));
}

export const timeClockTools: LiveTool[] = [
  {
    name: "timeclock_list_clocked_in",
    description:
      "Who is clocked in right now across events and general shifts: staff, assignment, clock-in time, running duration, and GPS / no-location flag.",
    scopes: ["money.payroll"],
    confirm: false,
    inputSchema: obj({}),
    async execute(_args, ctx) {
      const rows = await listClockedInNow(adminOf(ctx), ctx.now.getTime());
      return clockedInPayload(rows, ctx.now.getTime());
    },
  },
  {
    name: "timeclock_list_punches",
    description:
      "Punch history for a date range with optional staff, event, and status filters (open, pending, approved, paid). Includes hours, rate, pay, edited marker, and per-staff totals.",
    scopes: ["money.payroll"],
    confirm: false,
    inputSchema: obj({
      from: STR,
      to: STR,
      employee_id: UUID,
      event_id: UUID,
      status: { type: "string", enum: ["all", "open", "pending", "approved", "paid"] },
    }),
    async execute(args, ctx) {
      const result = await listPunchHistory(adminOf(ctx), {
        from: s(args, "from"),
        to: s(args, "to"),
        employeeId: s(args, "employee_id"),
        eventId: s(args, "event_id"),
        status: s(args, "status"),
      });
      return punchHistoryPayload(result);
    },
  },
  {
    name: "timeclock_edit_punch",
    description:
      "Edit a punch time, type, note, or reassign it to another event assignment / general shift. Requires a reason; writes time_punch_edits with the OAuth/token staff identity.",
    scopes: ["money.payroll"],
    confirm: true,
    inputSchema: obj(
      {
        punch_id: UUID,
        reason: STR,
        punch_type: { type: "string", enum: ["in", "out"] },
        punched_at: STR,
        event_staff_id: UUID,
        staff_shift_id: UUID,
        lat: { type: "number" },
        lng: { type: "number" },
        accuracy_m: { type: "number" },
        location_missing: { type: "boolean" },
        note: STR,
        edited_by_employee_id: UUID,
      },
      ["punch_id", "reason"],
    ),
    async execute(args, ctx) {
      const ed = await editor(ctx, args);
      return adminEditPunch(adminOf(ctx), {
        punchId: s(args, "punch_id"),
        reason: s(args, "reason")!,
        editorEmployeeId: ed.employeeId,
        tokenName: ed.tokenName,
        punchType: s(args, "punch_type"),
        punchedAt: s(args, "punched_at"),
        eventStaffId: s(args, "event_staff_id"),
        staffShiftId: s(args, "staff_shift_id"),
        lat: n(args, "lat"),
        lng: n(args, "lng"),
        accuracyM: n(args, "accuracy_m"),
        locationMissing: bool(args, "location_missing"),
        note: "note" in args ? s(args, "note") : undefined,
      });
    },
  },
  {
    name: "timeclock_add_punch",
    description:
      "Add a missing In or Out punch on an event assignment or general shift. Requires a reason; audited to time_punch_edits.",
    scopes: ["money.payroll"],
    confirm: true,
    inputSchema: obj(
      {
        reason: STR,
        event_staff_id: UUID,
        staff_shift_id: UUID,
        punch_type: { type: "string", enum: ["in", "out"] },
        punched_at: STR,
        lat: { type: "number" },
        lng: { type: "number" },
        accuracy_m: { type: "number" },
        location_missing: { type: "boolean" },
        note: STR,
        edited_by_employee_id: UUID,
      },
      ["reason"],
    ),
    async execute(args, ctx) {
      const ed = await editor(ctx, args);
      return adminAddPunch(adminOf(ctx), {
        reason: s(args, "reason")!,
        editorEmployeeId: ed.employeeId,
        tokenName: ed.tokenName,
        eventStaffId: s(args, "event_staff_id"),
        staffShiftId: s(args, "staff_shift_id"),
        punchType: s(args, "punch_type") ?? "in",
        punchedAt: s(args, "punched_at"),
        lat: n(args, "lat"),
        lng: n(args, "lng"),
        accuracyM: n(args, "accuracy_m"),
        locationMissing: bool(args, "location_missing"),
        note: s(args, "note"),
      });
    },
  },
  {
    name: "timeclock_close_punch",
    description:
      "Close an employee's open Clock in (admin Clock out). Fills multi-event handoffs with the same server math as staff Clock out. Requires a reason.",
    scopes: ["money.payroll"],
    confirm: true,
    inputSchema: obj(
      {
        employee_id: UUID,
        reason: STR,
        punched_at: STR,
        edited_by_employee_id: UUID,
      },
      ["employee_id", "reason"],
    ),
    async execute(args, ctx) {
      const ed = await editor(ctx, args);
      return adminCloseOpenPunch(adminOf(ctx), {
        employeeId: s(args, "employee_id")!,
        reason: s(args, "reason")!,
        punchedAt: s(args, "punched_at"),
        editorEmployeeId: ed.employeeId,
        tokenName: ed.tokenName,
      });
    },
  },
  {
    name: "timeclock_delete_punch",
    description:
      "Soft-delete a punch. Requires a reason and always needs a person to approve in Agent Access (irreversible ledger change).",
    scopes: ["money.payroll"],
    confirm: true,
    inputSchema: obj(
      {
        punch_id: UUID,
        reason: STR,
        edited_by_employee_id: UUID,
      },
      ["punch_id", "reason"],
    ),
    async execute(args, ctx) {
      const ed = await editor(ctx, args);
      return adminDeletePunch(adminOf(ctx), {
        punchId: s(args, "punch_id"),
        reason: s(args, "reason")!,
        editorEmployeeId: ed.employeeId,
        tokenName: ed.tokenName,
      });
    },
  },
  {
    name: "timeclock_approve",
    description:
      "Approve and lock hourly event timesheets and/or general shifts (bulk ids allowed) so payroll can create payables.",
    scopes: ["money.payroll"],
    confirm: true,
    inputSchema: obj({
      event_staff_ids: IDS,
      staff_shift_ids: IDS,
      edited_by_employee_id: UUID,
    }),
    async execute(args, ctx) {
      const ed = await editor(ctx, args).catch(() => null);
      const eventStaffIds = ids(args, "event_staff_ids");
      const staffShiftIds = ids(args, "staff_shift_ids");
      if (!eventStaffIds.length && !staffShiftIds.length) {
        throw new Error("Pass event_staff_ids and/or staff_shift_ids.");
      }
      return approveTimesheets(adminOf(ctx), {
        eventStaffIds,
        staffShiftIds,
        editorEmployeeId: ed?.employeeId ?? s(args, "edited_by_employee_id"),
      });
    },
  },
  {
    name: "timeclock_unapprove",
    description:
      "Unlock approved/locked timesheets or shifts so punches can be edited again (bulk ids). Requires a reason. Refuses paid rows.",
    scopes: ["money.payroll"],
    confirm: true,
    inputSchema: obj(
      {
        event_staff_ids: IDS,
        staff_shift_ids: IDS,
        reason: STR,
        edited_by_employee_id: UUID,
      },
      ["reason"],
    ),
    async execute(args, ctx) {
      const ed = await editor(ctx, args);
      const eventStaffIds = ids(args, "event_staff_ids");
      const staffShiftIds = ids(args, "staff_shift_ids");
      if (!eventStaffIds.length && !staffShiftIds.length) {
        throw new Error("Pass event_staff_ids and/or staff_shift_ids.");
      }
      return unapproveTimesheets(adminOf(ctx), {
        eventStaffIds,
        staffShiftIds,
        reason: s(args, "reason")!,
        editorEmployeeId: ed.employeeId,
        tokenName: ed.tokenName,
      });
    },
  },
  {
    name: "timeclock_recompute_split",
    description:
      "Rebuild multi-event handoff punches for a staff member's day using the same buildDayShiftHandoffPunches logic as Clock out. Requires open assignment, real in/out, and a reason.",
    scopes: ["money.payroll"],
    confirm: true,
    inputSchema: obj(
      {
        employee_id: UUID,
        open_event_staff_id: UUID,
        real_in_at: STR,
        real_out_at: STR,
        reason: STR,
        edited_by_employee_id: UUID,
      },
      ["employee_id", "open_event_staff_id", "real_in_at", "real_out_at", "reason"],
    ),
    async execute(args, ctx) {
      const ed = await editor(ctx, args);
      return adminRecomputeDaySplit(adminOf(ctx), {
        employeeId: s(args, "employee_id")!,
        openEventStaffId: s(args, "open_event_staff_id")!,
        realInAt: s(args, "real_in_at")!,
        realOutAt: s(args, "real_out_at")!,
        reason: s(args, "reason")!,
        editorEmployeeId: ed.employeeId,
        tokenName: ed.tokenName,
      });
    },
  },
  {
    name: "timeclock_mark_paid",
    description:
      "Mark approved/locked hourly timesheets or general shifts as paid through the existing payroll payable + payment flow (optional paid date, method, reference note). Refuses unapproved rows.",
    scopes: ["money.payroll"],
    confirm: true,
    inputSchema: obj({
      event_staff_ids: IDS,
      staff_shift_ids: IDS,
      payable_id: UUID,
      amount: { type: "number", minimum: 0.01 },
      method: STR,
      notes: STR,
      paid_at: STR,
    }),
    async execute(args, ctx) {
      const eventStaffIds = ids(args, "event_staff_ids");
      const staffShiftIds = ids(args, "staff_shift_ids");
      const payableId = s(args, "payable_id");
      if (!eventStaffIds.length && !staffShiftIds.length && !payableId) {
        throw new Error("Pass event_staff_ids, staff_shift_ids, and/or payable_id.");
      }
      return markTimeClockPaid(adminOf(ctx), {
        eventStaffIds,
        staffShiftIds,
        payableId,
        amount: n(args, "amount"),
        method: s(args, "method"),
        notes: s(args, "notes"),
        paidAt: s(args, "paid_at"),
      });
    },
  },
  {
    name: "timeclock_mark_unpaid",
    description:
      "Revert paid hourly timesheets or general shifts back to locked, and soft-void their recorded payroll payments (history kept, no longer counted). Requires a reason and always needs a person to approve in Agent Access.",
    scopes: ["money.payroll"],
    confirm: true,
    inputSchema: obj(
      {
        event_staff_ids: IDS,
        staff_shift_ids: IDS,
        reason: STR,
        edited_by_employee_id: UUID,
      },
      ["reason"],
    ),
    async execute(args, ctx) {
      const ed = await editor(ctx, args);
      const eventStaffIds = ids(args, "event_staff_ids");
      const staffShiftIds = ids(args, "staff_shift_ids");
      if (!eventStaffIds.length && !staffShiftIds.length) {
        throw new Error("Pass event_staff_ids and/or staff_shift_ids.");
      }
      return markTimeClockUnpaid(adminOf(ctx), {
        eventStaffIds,
        staffShiftIds,
        reason: s(args, "reason")!,
        editorEmployeeId: ed.employeeId,
        tokenName: ed.tokenName,
      });
    },
  },
];
