import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { dispatchNotification } from "@/lib/notify";
import { sendBrandedEmail } from "@/lib/mailgun";
import { nyToday } from "@/lib/staffSchedule";
import {
  canEmployeeDeleteTimeOff,
  evaluateTimeOffRequest,
  normalizeTimeOffRange,
  resolveTimeOffNotifyEmails,
  type TimeOffSettings,
} from "@/lib/timeOffRules";

const SETTINGS_SELECT =
  "feat_time_off, time_off_mode, time_off_advance_days, time_off_allow_delete, time_off_auto_approve, time_off_terminology, notify_time_off";

export async function loadTimeOffSettings(supabase: SupabaseClient): Promise<TimeOffSettings & { notify_time_off: string | null }> {
  const { data } = await supabase
    .from("staff_settings")
    .select(SETTINGS_SELECT)
    .eq("id", true)
    .maybeSingle();
  return {
    feat_time_off: data?.feat_time_off ?? true,
    time_off_mode: (data?.time_off_mode as TimeOffSettings["time_off_mode"]) ?? "any",
    time_off_advance_days: data?.time_off_advance_days ?? null,
    time_off_allow_delete: data?.time_off_allow_delete ?? true,
    time_off_auto_approve: data?.time_off_auto_approve ?? false,
    time_off_terminology: data?.time_off_terminology ?? "Approved",
    notify_time_off: (data?.notify_time_off as string | null) ?? null,
  };
}

async function notifyOfficeOfRequest(
  supabase: SupabaseClient,
  opts: {
    employeeId: string;
    startDate: string;
    endDate: string;
    notes: string | null;
    notifyTimeOff: string | null;
  },
) {
  const [{ data: emp }, { data: cs }] = await Promise.all([
    supabase
      .from("employees")
      .select("first_name, last_name, stage_name")
      .eq("id", opts.employeeId)
      .maybeSingle(),
    supabase.from("company_settings").select("from_email, company_name").eq("id", true).maybeSingle(),
  ]);
  const name =
    `${emp?.first_name ?? ""} ${emp?.last_name ?? ""}`.trim() ||
    emp?.stage_name ||
    "A staff member";
  const emails = resolveTimeOffNotifyEmails(opts.notifyTimeOff, cs?.from_email as string | null);
  if (emails.length === 0) return;

  const range =
    opts.endDate && opts.endDate !== opts.startDate
      ? `${opts.startDate} to ${opts.endDate}`
      : opts.startDate;
  const reason = opts.notes ? `<p>Reason: ${opts.notes.replace(/</g, "&lt;")}</p>` : "";
  const href = `/staff/employees/${opts.employeeId}`;
  await Promise.all(
    emails.map((to) =>
      sendBrandedEmail({
        to,
        subject: `Time off request from ${name}`,
        contentHtml: [
          `<p>${name} requested time off for <strong>${range}</strong>.</p>`,
          reason,
          `<p><a href="${href}">Review on their employee profile</a> or open Staff / HR → Time Off.</p>`,
        ].join(""),
        supabase,
      }),
    ),
  );
}

/** Employee self-request. Honors staff_settings (feature flag, mode, advance notice, auto-approve). */
export async function requestOwnTimeOff(
  supabase: SupabaseClient,
  opts: { employeeId: string; startDate: string; endDate?: string | null; notes?: string | null },
): Promise<{ ok: true; status: string } | { ok: false; error: string }> {
  const settings = await loadTimeOffSettings(supabase);
  const range = normalizeTimeOffRange(opts.startDate, opts.endDate);
  if ("error" in range) return { ok: false, error: range.error };

  const decision = evaluateTimeOffRequest({
    startDate: range.startDate,
    endDate: range.endDate,
    today: nyToday(),
    settings,
  });
  if (!decision.ok) return decision;

  const { error } = await supabase.from("employee_time_off").insert({
    employee_id: opts.employeeId,
    start_date: range.startDate,
    end_date: range.endDate,
    status: decision.status,
    notes: opts.notes ?? null,
  });
  if (error) return { ok: false, error: error.message };

  if (decision.status === "pending") {
    await dispatchNotification(supabase, "time_off_request", {});
    await notifyOfficeOfRequest(supabase, {
      employeeId: opts.employeeId,
      startDate: range.startDate,
      endDate: range.endDate,
      notes: opts.notes ?? null,
      notifyTimeOff: settings.notify_time_off,
    });
  }
  return { ok: true, status: decision.status };
}

/** Admin add on an employee profile. Can set status explicitly; default approved for office entry. */
export async function adminAddTimeOff(
  supabase: SupabaseClient,
  opts: {
    employeeId: string;
    startDate: string;
    endDate?: string | null;
    notes?: string | null;
    status?: string | null;
  },
): Promise<{ ok: true; status: string } | { ok: false; error: string }> {
  const range = normalizeTimeOffRange(opts.startDate, opts.endDate);
  if ("error" in range) return { ok: false, error: range.error };
  const status = (opts.status ?? "approved").trim() || "approved";
  if (!["pending", "approved", "denied"].includes(status)) {
    return { ok: false, error: "Status must be pending, approved, or denied." };
  }

  const settings = await loadTimeOffSettings(supabase);
  const { error } = await supabase.from("employee_time_off").insert({
    employee_id: opts.employeeId,
    start_date: range.startDate,
    end_date: range.endDate,
    status,
    notes: opts.notes ?? null,
  });
  if (error) return { ok: false, error: error.message };

  if (status === "pending") {
    await dispatchNotification(supabase, "time_off_request", {});
    await notifyOfficeOfRequest(supabase, {
      employeeId: opts.employeeId,
      startDate: range.startDate,
      endDate: range.endDate,
      notes: opts.notes ?? null,
      notifyTimeOff: settings.notify_time_off,
    });
  }
  return { ok: true, status };
}

export async function adminSetTimeOffStatus(
  supabase: SupabaseClient,
  timeOffId: string,
  status: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!["pending", "approved", "denied"].includes(status)) {
    return { ok: false, error: "Status must be pending, approved, or denied." };
  }
  const { error } = await supabase.from("employee_time_off").update({ status }).eq("id", timeOffId);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

export async function deleteTimeOffRow(
  supabase: SupabaseClient,
  opts: { timeOffId: string; employeeId: string; isAdmin: boolean },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const settings = await loadTimeOffSettings(supabase);
  const { data: row } = await supabase
    .from("employee_time_off")
    .select("id, employee_id, status")
    .eq("id", opts.timeOffId)
    .maybeSingle();
  if (!row || row.employee_id !== opts.employeeId) {
    return { ok: false, error: "Time off request not found." };
  }
  if (
    !canEmployeeDeleteTimeOff({
      settings,
      rowStatus: row.status as string,
      isAdmin: opts.isAdmin,
    })
  ) {
    return { ok: false, error: "You cannot delete this time off request." };
  }
  const { error } = await supabase.from("employee_time_off").delete().eq("id", opts.timeOffId);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}
