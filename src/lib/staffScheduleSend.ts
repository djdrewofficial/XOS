import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { processOutbox } from "@/lib/mailgun";
import { processSmsOutbox } from "@/lib/highlevel";
import { isPhoneOptedOut } from "@/lib/smsOptOut";
import {
  buildScheduleSendPreview,
  collectScheduleLines,
  recipientsToSend,
  type ScheduleAssignment,
  type ScheduleEmployee,
  type ScheduleRecipientPreview,
} from "@/lib/staffSchedule";
import { withPreferredLanguageFallback } from "@/lib/preferredLanguageColumn";

const ASSIGNMENT_SELECT = `
  employee_id,
  role,
  event:events!inner(
    id,
    name,
    event_date,
    start_time,
    archived_at,
    status:event_statuses(name, counts_availability, is_booked_group),
    venue:venues(name)
  )
`.replace(/\s+/g, " ").trim();

export async function loadScheduleAssignments(
  supabase: SupabaseClient,
  from: string,
  to: string,
): Promise<{ employees: ScheduleEmployee[]; assignments: ScheduleAssignment[]; lines: ReturnType<typeof collectScheduleLines> }> {
  // Pull event ids in the window first (avoids fragile nested PostgREST filters),
  // then assignments with an unambiguous employees embed elsewhere if needed.
  const { data: eventRows } = await supabase
    .from("events")
    .select("id")
    .gte("event_date", from)
    .lte("event_date", to)
    .is("archived_at", null);
  const eventIds = (eventRows ?? []).map((e) => e.id as string);

  const [empRes, assignRes] = await Promise.all([
    withPreferredLanguageFallback<ScheduleEmployee>({
      withLang: () =>
        supabase
          .from("employees")
          .select("id, first_name, last_name, stage_name, email, phone, is_active, preferred_language")
          .eq("is_active", true)
          .order("first_name"),
      withoutLang: () =>
        supabase
          .from("employees")
          .select("id, first_name, last_name, stage_name, email, phone, is_active")
          .eq("is_active", true)
          .order("first_name"),
    }),
    eventIds.length
      ? supabase.from("event_staff").select(ASSIGNMENT_SELECT).in("event_id", eventIds)
      : Promise.resolve({ data: [] as unknown[] }),
  ]);

  const assignments = (assignRes.data ?? []) as unknown as ScheduleAssignment[];
  const employees = (empRes.data as ScheduleEmployee[] | null) ?? [];
  const lines = collectScheduleLines(assignments, from, to);
  return { employees, assignments, lines };
}

export async function previewStaffScheduleSend(
  supabase: SupabaseClient,
  from: string,
  to: string,
): Promise<ScheduleRecipientPreview[]> {
  const { employees, lines } = await loadScheduleAssignments(supabase, from, to);
  const phoneIds = new Set<string>();
  await Promise.all(
    employees.map(async (e) => {
      if (e.phone && (await isPhoneOptedOut(supabase, e.phone))) phoneIds.add(e.id);
    }),
  );
  return buildScheduleSendPreview({
    employees,
    lines,
    from,
    to,
    phoneOptedOutIds: phoneIds,
  });
}

export type ScheduleSendResult = {
  ok: boolean;
  error?: string;
  recipientCount: number;
  emailCount: number;
  smsCount: number;
  skipped: { employeeId: string; name: string; reason: string }[];
};

/** Queue + drain personalized schedule email/SMS. Requires an explicit caller
    confirm path; never invoke from a page render. */
export async function sendStaffSchedules(
  supabase: SupabaseClient,
  opts: { from: string; to: string; sentByEmployeeId: string | null },
): Promise<ScheduleSendResult> {
  const { assertNotImpersonating } = await import("@/lib/impersonationServer");
  await assertNotImpersonating();
  const preview = await previewStaffScheduleSend(supabase, opts.from, opts.to);
  const sendable = recipientsToSend(preview);
  const skipped = preview
    .filter((p) => !p.willEmail && !p.willSms)
    .map((p) => ({ employeeId: p.employeeId, name: p.name, reason: p.skipReason ?? "Skipped" }));

  if (sendable.length === 0) {
    return {
      ok: false,
      error: "Nobody has both an assignment in this range and a usable email or phone.",
      recipientCount: 0,
      emailCount: 0,
      smsCount: 0,
      skipped,
    };
  }

  const emailIds: string[] = [];
  const smsIds: string[] = [];
  const recipientLog: unknown[] = [];

  for (const r of sendable) {
    const entry: Record<string, unknown> = {
      employee_id: r.employeeId,
      name: r.name,
      email: r.willEmail ? r.email : null,
      phone: r.willSms ? r.phone : null,
      events: r.lines.map((l) => ({
        event_id: l.eventId,
        date: l.eventDate,
        name: l.eventName,
        role: l.role,
      })),
    };

    if (r.willEmail && r.email) {
      const { data: queued, error } = await supabase
        .from("email_log")
        .insert({
          to_address: r.email,
          subject: r.emailSubject,
          body_html: r.emailBodyHtml,
          status: "queued",
        })
        .select("id")
        .single();
      if (!error && queued?.id) {
        emailIds.push(queued.id as string);
        entry.email_log_id = queued.id;
      }
    }

    if (r.willSms && r.phone) {
      const { data: queued, error } = await supabase
        .from("sms_log")
        .insert({
          to_number: r.phone,
          body: r.smsBody,
          status: "queued",
          is_marketing: false,
        })
        .select("id")
        .single();
      if (!error && queued?.id) {
        smsIds.push(queued.id as string);
        entry.sms_log_id = queued.id;
      }
    }

    recipientLog.push(entry);
  }

  if (emailIds.length) await processOutbox(supabase, { onlyIds: emailIds });
  if (smsIds.length) await processSmsOutbox(supabase, { onlyIds: smsIds });

  // Best-effort audit row (table from migration 00244). Ignore if not applied yet.
  try {
    await supabase.from("staff_schedule_sends").insert({
      sent_by: opts.sentByEmployeeId,
      range_start: opts.from,
      range_end: opts.to,
      recipient_count: sendable.length,
      email_count: emailIds.length,
      sms_count: smsIds.length,
      skipped,
      recipients: recipientLog,
      email_log_ids: emailIds,
      sms_log_ids: smsIds,
    });
  } catch (e) {
    console.error("staff_schedule_sends insert failed (migration applied?):", e);
  }

  return {
    ok: true,
    recipientCount: sendable.length,
    emailCount: emailIds.length,
    smsCount: smsIds.length,
    skipped,
  };
}
