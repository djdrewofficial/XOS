"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getMe, requireModule } from "@/lib/auth";
import { requireOffice } from "@/lib/fieldStaff";
import { payPeriodFor } from "@/lib/payroll";

function clean(v: FormDataEntryValue | null): string | null {
  const s = (v ?? "").toString().trim();
  return s === "" ? null : s;
}

async function requirePayrollOffice(): Promise<{ employeeId: string | null }> {
  await requireModule("payroll", "edit", { mode: "throw" });
  const supabase = await createClient();
  const me = await getMe(supabase);
  requireOffice(me);
  return { employeeId: me?.employeeId ?? null };
}

async function currentPayday(supabase: Awaited<ReturnType<typeof createClient>>): Promise<string> {
  const today = new Date().toISOString().slice(0, 10);
  const { data: settings } = await supabase.from("payroll_settings").select("frequency, anchor_payday").eq("id", true).maybeSingle();
  const period = settings?.anchor_payday
    ? payPeriodFor(settings.anchor_payday as string, (settings.frequency as string) ?? "biweekly", today)
    : null;
  return period?.payday ?? today;
}

/** Approve a submitted staff reimbursement: create payable (and optional expense), link rows. */
export async function approveReimbursement(id: string, formData: FormData) {
  const { employeeId: reviewerId } = await requirePayrollOffice();
  const supabase = await createClient();

  const { data: row } = await supabase
    .from("staff_reimbursements")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (!row) throw new Error("Receipt not found.");
  if (row.status !== "submitted") throw new Error("Only submitted receipts can be approved.");
  if (reviewerId && row.employee_id === reviewerId) {
    throw new Error("You can't approve your own receipt.");
  }

  const createExpense = formData.get("create_expense") === "on";
  const payday = await currentPayday(supabase);

  let expenseId: string | null = null;
  if (createExpense) {
    const { data: expense, error: expErr } = await supabase
      .from("expenses")
      .insert({
        event_id: row.event_id,
        category_id: null,
        payee: row.merchant,
        description: `Reimbursement: ${row.merchant}${row.note ? ` — ${row.note}` : ""}`,
        amount: row.amount,
        expense_date: row.purchased_on,
        payment_method: "Staff reimbursement",
      })
      .select("id")
      .single();
    if (expErr) throw new Error(expErr.message);
    expenseId = expense.id as string;
  }

  const { data: payable, error: payErr } = await supabase
    .from("payroll_payables")
    .insert({
      pay_period: payday,
      payee_kind: "employee",
      employee_id: row.employee_id,
      event_id: row.event_id,
      description: `Reimbursement: ${row.merchant}`,
      amount_owed: row.amount,
      source: "reimbursement",
      reimbursement_id: row.id,
    })
    .select("id")
    .single();
  if (payErr) throw new Error(payErr.message);

  const { error } = await supabase
    .from("staff_reimbursements")
    .update({
      status: "approved",
      reviewed_by: reviewerId,
      reviewed_at: new Date().toISOString(),
      payable_id: payable.id,
      expense_id: expenseId,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw new Error(error.message);

  revalidatePath("/payroll/receipts");
  revalidatePath("/payroll");
  revalidatePath("/my/receipts");
  revalidatePath("/my/pay");
}

/** Decline a submitted reimbursement with a reason. */
export async function declineReimbursement(id: string, formData: FormData) {
  const { employeeId: reviewerId } = await requirePayrollOffice();
  const supabase = await createClient();

  const { data: row } = await supabase
    .from("staff_reimbursements")
    .select("id, status, employee_id")
    .eq("id", id)
    .maybeSingle();
  if (!row) throw new Error("Receipt not found.");
  if (row.status !== "submitted") throw new Error("Only submitted receipts can be declined.");
  if (reviewerId && row.employee_id === reviewerId) {
    throw new Error("You can't decline your own receipt.");
  }

  const reason = clean(formData.get("decline_reason"));
  if (!reason) throw new Error("Enter a decline reason.");

  const { error } = await supabase
    .from("staff_reimbursements")
    .update({
      status: "declined",
      decline_reason: reason,
      reviewed_by: reviewerId,
      reviewed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw new Error(error.message);

  revalidatePath("/payroll/receipts");
  revalidatePath("/my/receipts");
}
