"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireModule } from "@/lib/auth";
import { generalShiftPayableAmount, staffCost, staffCostForPayroll, staffHours } from "@/lib/payroll";
import {
  activePayrollPaidTotal,
  assertPayableRemovable,
  cappedPayrollPaymentAmount,
} from "@/lib/payrollPayments";
import { type TimeClockSettingsLite } from "@/lib/timeClock";
import { applyPayablePaidStamp, voidActivePayrollPayments } from "@/lib/timeClockOps";

function clean(v: FormDataEntryValue | null): string | null {
  const s = (v ?? "").toString().trim();
  return s === "" ? null : s;
}
function num(v: FormDataEntryValue | null): number {
  const n = parseFloat((v ?? "0").toString());
  return Number.isFinite(n) ? n : 0;
}

/** Payroll writes require Edit access to the Payroll screen (Settings → Permissions). */
async function requireAdmin(supabase: Awaited<ReturnType<typeof createClient>>): Promise<string | null> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authorized.");
  await requireModule("payroll", "edit", { mode: "throw", supabase });
  return user.id;
}

export async function savePayrollSettings(formData: FormData) {
  await requireModule("payroll", "edit", { mode: "throw" });
  const supabase = await createClient();
  await requireAdmin(supabase);
  await supabase
    .from("payroll_settings")
    .update({ frequency: clean(formData.get("frequency")) ?? "biweekly", anchor_payday: clean(formData.get("anchor_payday")) })
    .eq("id", true);
  revalidatePath("/payroll");
}

/* Materialize auto payables for a pay period.
   Hourly: only approved/locked timesheets (uses locked amount).
   Flat: always included from flat_wage. */
export async function generatePayables(payday: string, periodStart: string, periodEnd: string) {
  await requireModule("payroll", "edit", { mode: "throw" });
  const supabase = await createClient();
  await requireAdmin(supabase);

  const { data: clockSettings } = await supabase.from("time_clock_settings").select("*").eq("id", true).maybeSingle();
  const settings = clockSettings as TimeClockSettingsLite | null;
  const requireApproval = settings?.require_approval_before_payroll !== false;

  const { data: events } = await supabase
    .from("events")
    .select(
      "id, setup_time, start_time, end_time, status:event_statuses(counts_payroll), venue:venues(travel_minutes), event_staff(id, employee_id, role, pay_type, flat_wage, hourly_rate_override, timesheet_status, timesheet_hours, timesheet_amount, timesheet_rate, start_time, end_time, checked_in_at, checked_out_at, employee:employees!event_staff_employee_id_fkey(hourly_rate))"
    )
    .is("archived_at", null)
    .gte("event_date", periodStart)
    .lte("event_date", periodEnd);

  const staffIds = (events ?? []).flatMap((ev) =>
    ((ev.event_staff ?? []) as { id: string }[]).map((es) => es.id)
  );
  const punchesByStaff: Record<string, { punch_type: string; punched_at: string; deleted_at: string | null }[]> = {};
  if (staffIds.length) {
    const { data: punches } = await supabase
      .from("time_punches")
      .select("event_staff_id, punch_type, punched_at, deleted_at")
      .in("event_staff_id", staffIds)
      .is("deleted_at", null);
    for (const p of punches ?? []) {
      const sid = p.event_staff_id as string;
      if (!punchesByStaff[sid]) punchesByStaff[sid] = [];
      punchesByStaff[sid].push({
        punch_type: p.punch_type as string,
        punched_at: p.punched_at as string,
        deleted_at: null,
      });
    }
  }

  const { data: existing } = await supabase
    .from("payroll_payables")
    .select("id, employee_id, event_id")
    .eq("pay_period", payday)
    .eq("source", "auto");
  const existingByKey = new Map((existing ?? []).map((r) => [`${r.employee_id}|${r.event_id}`, r.id as string]));

  const toInsert: Record<string, unknown>[] = [];
  const linkUpdates: { eventStaffId: string; payableId: string }[] = [];

  for (const ev of events ?? []) {
    if (!(ev.status as unknown as { counts_payroll?: boolean } | null)?.counts_payroll) continue;
    const travel = (ev.venue as unknown as { travel_minutes?: number | null } | null)?.travel_minutes ?? 0;
    for (const es of (ev.event_staff ?? []) as Array<{
      id: string;
      employee_id: string | null;
      role: string | null;
      pay_type: string | null;
      flat_wage: number | null;
      hourly_rate_override: number | null;
      timesheet_status: string | null;
      timesheet_hours: number | null;
      timesheet_amount: number | null;
      timesheet_rate: number | null;
      start_time: string | null;
      end_time: string | null;
      checked_in_at: string | null;
      checked_out_at: string | null;
      employee: { hourly_rate?: number | null } | null;
    }>) {
      if (!es.employee_id) continue;
      const payType = es.pay_type ?? "flat";
      const punches = punchesByStaff[es.id] ?? [];
      const hours = staffHours(es, ev, travel, {
        actual: !!(es.checked_in_at && es.checked_out_at) || punches.length > 0,
        punches,
        settings,
        punchedHourly: payType === "hourly" && punches.length > 0,
      });

      let cost: number | null;
      if (payType === "hourly" && requireApproval) {
        cost = staffCostForPayroll(es, es.employee, hours);
        if (cost == null) continue; // skip unapproved hourly
      } else {
        cost = staffCost(es, es.employee, hours);
      }

      const key = `${es.employee_id}|${ev.id}`;
      const existingId = existingByKey.get(key);
      if (existingId) {
        await supabase.from("payroll_payables").update({ amount_owed: cost, description: es.role }).eq("id", existingId);
        linkUpdates.push({ eventStaffId: es.id, payableId: existingId });
      } else {
        toInsert.push({
          pay_period: payday,
          payee_kind: "employee",
          employee_id: es.employee_id,
          event_id: ev.id,
          description: es.role,
          amount_owed: cost,
          source: "auto",
          _event_staff_id: es.id,
        });
      }
    }
  }

  if (toInsert.length) {
    const pendingLinks = toInsert.map((r) => ({
      eventStaffId: r._event_staff_id as string,
      employee_id: r.employee_id as string,
      event_id: r.event_id as string,
    }));
    const rows = toInsert.map(({ _event_staff_id: _, ...rest }) => rest);
    const { data: inserted, error } = await supabase.from("payroll_payables").insert(rows).select("id, employee_id, event_id");
    if (error) throw new Error(error.message);
    for (const row of inserted ?? []) {
      const match = pendingLinks.find((p) => p.employee_id === row.employee_id && p.event_id === row.event_id);
      if (match) linkUpdates.push({ eventStaffId: match.eventStaffId, payableId: row.id as string });
    }
  }

  for (const link of linkUpdates) {
    await supabase
      .from("event_staff")
      .update({ timesheet_payable_id: link.payableId, timesheet_status: "locked" })
      .eq("id", link.eventStaffId)
      .in("timesheet_status", ["approved", "locked"]);
  }

  // ---- general (non-event) staff_shifts in the same period (00247+) ----
  const { data: generalShifts, error: shiftLoadErr } = await supabase
    .from("staff_shifts")
    .select(
      "id, employee_id, status, timesheet_hours, timesheet_rate, timesheet_amount, approved_by, checked_in_at, checked_out_at, payable_id, work_type:work_types(name), employee:employees!staff_shifts_employee_id_fkey(hourly_rate)",
    )
    .not("checked_in_at", "is", null)
    .gte("checked_in_at", `${periodStart}T00:00:00`)
    .lte("checked_in_at", `${periodEnd}T23:59:59.999`);

  const shiftsMissing =
    !!shiftLoadErr && /relation|does not exist|schema cache|column/i.test(shiftLoadErr.message);
  if (shiftLoadErr && !shiftsMissing) throw new Error(shiftLoadErr.message);

  if (!shiftsMissing) {
    const { data: existingGeneral } = await supabase
      .from("payroll_payables")
      .select("id, employee_id, staff_shift_id")
      .eq("pay_period", payday)
      .eq("source", "general_shift");
    const existingGeneralByShift = new Map(
      (existingGeneral ?? [])
        .filter((r) => r.staff_shift_id)
        .map((r) => [r.staff_shift_id as string, r.id as string]),
    );

    const generalInserts: Record<string, unknown>[] = [];
    const generalLinks: { shiftId: string; payableId: string }[] = [];

    for (const ss of generalShifts ?? []) {
      const status = (ss.status as string) ?? "open";
      if (requireApproval && status !== "approved" && status !== "locked" && status !== "paid") {
        continue;
      }
      if (!ss.employee_id) continue;

      const emp = ss.employee as { hourly_rate?: number | null } | null;
      // Never trust a staff-written timesheet_amount; only office-approved amounts.
      const amount = generalShiftPayableAmount(
        {
          status: ss.status as string | null,
          timesheet_amount: ss.timesheet_amount as number | null,
          timesheet_hours: ss.timesheet_hours as number | null,
          timesheet_rate: ss.timesheet_rate as number | null,
          approved_by: ss.approved_by as string | null,
          checked_in_at: ss.checked_in_at as string | null,
          checked_out_at: ss.checked_out_at as string | null,
        },
        emp,
      );

      const wt = ss.work_type as { name?: string } | null;
      const description = wt?.name ?? "General shift";
      const existingId =
        existingGeneralByShift.get(ss.id as string) ?? (ss.payable_id as string | null);
      if (existingId) {
        await supabase
          .from("payroll_payables")
          .update({ amount_owed: amount, description })
          .eq("id", existingId);
        generalLinks.push({ shiftId: ss.id as string, payableId: existingId });
      } else {
        generalInserts.push({
          pay_period: payday,
          payee_kind: "employee",
          employee_id: ss.employee_id,
          staff_shift_id: ss.id,
          description,
          amount_owed: amount,
          source: "general_shift",
        });
      }
    }

    if (generalInserts.length) {
      const { data: insertedGeneral, error: gErr } = await supabase
        .from("payroll_payables")
        .insert(generalInserts)
        .select("id, staff_shift_id");
      if (gErr) throw new Error(gErr.message);
      for (const row of insertedGeneral ?? []) {
        if (row.staff_shift_id) {
          generalLinks.push({ shiftId: row.staff_shift_id as string, payableId: row.id as string });
        }
      }
    }

    for (const link of generalLinks) {
      await supabase
        .from("staff_shifts")
        .update({
          payable_id: link.payableId,
          status: "locked",
          locked_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", link.shiftId)
        .in("status", ["approved", "locked"]);
    }
  }

  revalidatePath("/payroll");
}

export async function logPayment(payableId: string, formData: FormData) {
  await requireModule("payroll", "edit", { mode: "throw" });
  const supabase = await createClient();
  await requireAdmin(supabase);
  const requested = num(formData.get("amount"));
  if (requested <= 0) return;

  const { data: payable, error: loadErr } = await supabase
    .from("payroll_payables")
    .select("id, amount_owed, payments:payroll_payments(amount, voided_at)")
    .eq("id", payableId)
    .maybeSingle();
  if (loadErr) throw new Error(loadErr.message);
  if (!payable) throw new Error("Payable not found.");
  const payments =
    (payable.payments as { amount: number; voided_at?: string | null }[] | null) ?? [];
  const amount = cappedPayrollPaymentAmount(payable.amount_owed, payments, requested);
  if (amount == null) {
    throw new Error(
      activePayrollPaidTotal(payments) + 0.001 >= Number(payable.amount_owed)
        ? "Payable is already fully paid."
        : "Payment amount must be greater than zero.",
    );
  }

  const { error } = await supabase.from("payroll_payments").insert({
    payable_id: payableId,
    amount,
    method: clean(formData.get("method")),
    notes: clean(formData.get("notes")),
  });
  if (error) throw new Error(error.message);
  await applyPayablePaidStamp(supabase, payableId);
  revalidatePath("/payroll");
  revalidatePath("/my/pay");
  revalidatePath("/my/receipts");
  revalidatePath("/payroll/receipts");
}

export async function addManualPayable(payday: string, formData: FormData) {
  await requireModule("payroll", "edit", { mode: "throw" });
  const supabase = await createClient();
  await requireAdmin(supabase);
  const payee_kind = (clean(formData.get("payee_kind")) ?? "vendor") as "employee" | "vendor" | "contractor";
  const { error } = await supabase.from("payroll_payables").insert({
    pay_period: payday,
    payee_kind,
    vendor_id: payee_kind === "vendor" ? clean(formData.get("vendor_id")) : null,
    employee_id: payee_kind === "employee" ? clean(formData.get("employee_id")) : null,
    payee_name: clean(formData.get("payee_name")),
    description: clean(formData.get("description")),
    amount_owed: num(formData.get("amount_owed")),
    source: "manual",
  });
  if (error) throw new Error(error.message);
  revalidatePath("/payroll");
}

export async function removePayable(payableId: string) {
  await requireModule("payroll", "edit", { mode: "throw" });
  const supabase = await createClient();
  await requireAdmin(supabase);
  const { count, error: countErr } = await supabase
    .from("payroll_payments")
    .select("id", { count: "exact", head: true })
    .eq("payable_id", payableId);
  if (countErr) throw new Error(countErr.message);
  assertPayableRemovable(count ?? 0);
  await supabase.from("event_staff").update({ timesheet_payable_id: null }).eq("timesheet_payable_id", payableId);
  await supabase.from("staff_shifts").update({ payable_id: null }).eq("payable_id", payableId);
  const { error } = await supabase.from("payroll_payables").delete().eq("id", payableId);
  if (error) throw new Error(error.message);
  revalidatePath("/payroll");
}

/** Soft-void all active payments on a payable (audit trail kept). Use instead of remove when paid/partial. */
export async function voidPayablePayments(payableId: string, formData: FormData) {
  await requireModule("payroll", "edit", { mode: "throw" });
  const supabase = await createClient();
  const authUserId = await requireAdmin(supabase);
  const { data: emp } = authUserId
    ? await supabase.from("employees").select("id").eq("auth_user_id", authUserId).maybeSingle()
    : { data: null };
  const reason = clean(formData.get("reason")) ?? "Voided from payroll ledger";
  if (!emp?.id) throw new Error("Your login is not linked to an employee profile.");
  await voidActivePayrollPayments(supabase, payableId, {
    reason,
    editorEmployeeId: emp.id as string,
  });
  // Clear paid stamps so the row returns to unpaid/locked until re-paid.
  const now = new Date().toISOString();
  await supabase
    .from("event_staff")
    .update({ timesheet_status: "locked", paid_at: null })
    .eq("timesheet_payable_id", payableId)
    .eq("timesheet_status", "paid");
  await supabase
    .from("staff_shifts")
    .update({ status: "locked", paid_at: null, updated_at: now })
    .eq("payable_id", payableId)
    .eq("status", "paid");
  await supabase
    .from("staff_reimbursements")
    .update({ status: "approved", paid_at: null, updated_at: now })
    .eq("payable_id", payableId)
    .eq("status", "paid");
  revalidatePath("/payroll");
  revalidatePath("/my/pay");
  revalidatePath("/my/receipts");
  revalidatePath("/payroll/receipts");
}

export async function approveTimesheetChange(id: string) {
  await requireModule("payroll", "edit", { mode: "throw" });
  const supabase = await createClient();
  const reviewer = await requireAdmin(supabase);
  const { data: req } = await supabase.from("timesheet_change_requests").select("*").eq("id", id).maybeSingle();
  if (!req) return;

  if (req.staff_shift_id) {
    // Pay comes from punches — rewrite punches to the requested times (not just stamps).
    const { applyStaffShiftTimesheetFix } = await import("@/app/(app)/time-clock/actions");
    await applyStaffShiftTimesheetFix({
      staffShiftId: req.staff_shift_id as string,
      requestedCheckIn: (req.requested_check_in as string | null) ?? null,
      requestedCheckOut: (req.requested_check_out as string | null) ?? null,
      reason: (req.reason as string | null) ?? "Approved timesheet change request",
    });
  } else if (req.event_staff_id) {
    const patch: Record<string, string> = {};
    if (req.requested_check_in) patch.checked_in_at = req.requested_check_in;
    if (req.requested_check_out) patch.checked_out_at = req.requested_check_out;
    if (Object.keys(patch).length) {
      await supabase.from("event_staff").update(patch).eq("id", req.event_staff_id);
    }
  }

  await supabase
    .from("timesheet_change_requests")
    .update({ status: "approved", reviewed_at: new Date().toISOString(), reviewed_by: reviewer })
    .eq("id", id);
  revalidatePath("/payroll");
  revalidatePath("/my/hours");
}

export async function denyTimesheetChange(id: string) {
  await requireModule("payroll", "edit", { mode: "throw" });
  const supabase = await createClient();
  const reviewer = await requireAdmin(supabase);
  await supabase
    .from("timesheet_change_requests")
    .update({ status: "denied", reviewed_at: new Date().toISOString(), reviewed_by: reviewer })
    .eq("id", id);
  revalidatePath("/payroll");
  revalidatePath("/my/hours");
}
