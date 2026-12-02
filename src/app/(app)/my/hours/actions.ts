"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getMe } from "@/lib/auth";
import { tMsg } from "@/lib/i18nMessages";

function clean(v: FormDataEntryValue | null): string | null {
  const s = (v ?? "").toString().trim();
  return s === "" ? null : s;
}

/** Staff self-service: request a check-in/out correction for an event assignment
    or a general staff_shift. No office notifications from this path. */
export async function requestHoursChange(formData: FormData) {
  const { assertNotImpersonating } = await import("@/lib/impersonationServer");
  await assertNotImpersonating();

  const supabase = await createClient();
  const me = await getMe(supabase);
  const locale = me?.preferredLanguage ?? "en";
  if (!me || me.accountType !== "staff" || !me.employeeId) {
    throw new Error(tMsg(locale, "common.notAuthorized"));
  }

  const eventStaffId = clean(formData.get("event_staff_id"));
  const staffShiftId = clean(formData.get("staff_shift_id"));
  if ((!eventStaffId && !staffShiftId) || (eventStaffId && staffShiftId)) {
    throw new Error(tMsg(locale, "myHours.pickShift"));
  }

  if (eventStaffId) {
    const { data: row } = await supabase
      .from("event_staff")
      .select("id, employee_id")
      .eq("id", eventStaffId)
      .maybeSingle();
    if (!row || row.employee_id !== me.employeeId) throw new Error(tMsg(locale, "common.notAuthorized"));
  } else if (staffShiftId) {
    const { data: row } = await supabase
      .from("staff_shifts")
      .select("id, employee_id")
      .eq("id", staffShiftId)
      .maybeSingle();
    if (!row || row.employee_id !== me.employeeId) throw new Error(tMsg(locale, "common.notAuthorized"));
  }

  const ci = clean(formData.get("check_in"));
  const co = clean(formData.get("check_out"));
  const reason = clean(formData.get("reason"));
  if (!ci && !co) throw new Error(tMsg(locale, "myHours.enterNewTime"));

  // Omit staff_shift_id on event-only inserts until 00247 adds the column —
  // PostgREST rejects unknown columns even when the value is null.
  const insert: Record<string, unknown> = {
    event_staff_id: eventStaffId,
    requested_check_in: ci ? new Date(ci).toISOString() : null,
    requested_check_out: co ? new Date(co).toISOString() : null,
    reason,
    status: "pending",
  };
  if (staffShiftId) insert.staff_shift_id = staffShiftId;

  const { error } = await supabase.from("timesheet_change_requests").insert(insert);
  if (error) throw new Error(error.message);

  revalidatePath("/my/hours");
}
