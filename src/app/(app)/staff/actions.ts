"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getMe, requireModule } from "@/lib/auth";
import { sendStaffSchedules } from "@/lib/staffScheduleSend";
import { defaultScheduleRange, nyToday } from "@/lib/staffSchedule";
import { impersonationBlockResult } from "@/lib/impersonationServer";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function cleanRange(fromRaw: string | null | undefined, toRaw: string | null | undefined) {
  const fallback = defaultScheduleRange(nyToday());
  const from = (fromRaw ?? "").trim() || fallback.from;
  const to = (toRaw ?? "").trim() || fallback.to;
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) {
    return { ok: false as const, error: "Pick a valid date range." };
  }
  if (to < from) return { ok: false as const, error: "End date cannot be before the start date." };
  return { ok: true as const, from, to };
}

/** Explicit confirm-only send. Never call from a page render or GET handler. */
export async function confirmSendStaffSchedule(formData: FormData): Promise<{
  ok: boolean;
  error?: string;
  message?: string;
}> {
  await requireModule("employees", "edit", { mode: "throw" });
  const blocked = await impersonationBlockResult();
  if (blocked) return blocked;
  const confirmed = formData.get("confirm")?.toString() === "yes";
  if (!confirmed) return { ok: false, error: "Confirm the send before anything goes out." };

  const range = cleanRange(
    formData.get("from")?.toString(),
    formData.get("to")?.toString(),
  );
  if (!range.ok) return range;

  const supabase = await createClient();
  const me = await getMe(supabase);
  const result = await sendStaffSchedules(supabase, {
    from: range.from,
    to: range.to,
    sentByEmployeeId: me?.employeeId ?? null,
  });

  if (!result.ok) return { ok: false, error: result.error };

  revalidatePath("/staff");
  const skippedNote =
    result.skipped.length > 0 ? ` Skipped ${result.skipped.length}.` : "";
  return {
    ok: true,
    message: `Sent schedule to ${result.recipientCount} people (${result.emailCount} email, ${result.smsCount} text).${skippedNote}`,
  };
}
