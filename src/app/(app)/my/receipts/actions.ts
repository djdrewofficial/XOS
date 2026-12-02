"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getMe } from "@/lib/auth";
import { tMsg } from "@/lib/i18nMessages";
import { eventSource } from "@/lib/eventSource";

function clean(v: FormDataEntryValue | null): string | null {
  const s = (v ?? "").toString().trim();
  return s === "" ? null : s;
}

function num(v: FormDataEntryValue | null): number {
  const n = parseFloat((v ?? "0").toString());
  return Number.isFinite(n) ? n : 0;
}

function extOf(file: File): string {
  const fromName = file.name.split(".").pop()?.toLowerCase();
  if (fromName && /^[a-z0-9]{1,8}$/.test(fromName)) return fromName;
  if (file.type === "image/jpeg") return "jpg";
  if (file.type === "image/png") return "png";
  if (file.type === "image/webp") return "webp";
  if (file.type === "application/pdf") return "pdf";
  return "bin";
}

/** Staff submits a receipt for reimbursement. Uploads to staff-receipts then
    inserts staff_reimbursements. No notifications. */
export async function submitReceipt(formData: FormData) {
  const { assertNotImpersonating } = await import("@/lib/impersonationServer");
  await assertNotImpersonating();

  const supabase = await createClient();
  const me = await getMe(supabase);
  const locale = me?.preferredLanguage ?? "en";
  if (!me || me.accountType !== "staff" || !me.employeeId) {
    throw new Error(tMsg(locale, "common.notAuthorized"));
  }

  const amount = num(formData.get("amount"));
  const merchant = clean(formData.get("merchant"));
  const purchasedOn = clean(formData.get("purchased_on"));
  const note = clean(formData.get("note"));
  const eventId = clean(formData.get("event_id"));
  const file = formData.get("receipt") as File | null;

  if (!file || file.size === 0) throw new Error(tMsg(locale, "receipts.attachFile"));
  if (amount <= 0) throw new Error(tMsg(locale, "receipts.amountPositive"));
  if (!merchant) throw new Error(tMsg(locale, "receipts.enterMerchant"));
  if (!purchasedOn) throw new Error(tMsg(locale, "receipts.enterDate"));

  if (eventId) {
    const src = eventSource(me.fieldStaff);
    const { data: assign } = await supabase
      .from(src.eventStaff)
      .select("id")
      .eq("employee_id", me.employeeId)
      .eq("event_id", eventId)
      .limit(1)
      .maybeSingle();
    if (!assign) throw new Error(tMsg(locale, "receipts.onlyAssignedEvents"));
  }

  const path = `${me.employeeId}/${crypto.randomUUID()}.${extOf(file)}`;
  const { error: upErr } = await supabase.storage
    .from("staff-receipts")
    .upload(path, Buffer.from(await file.arrayBuffer()), {
      contentType: file.type || "application/octet-stream",
      upsert: false,
    });
  if (upErr) throw new Error(upErr.message);

  const { error } = await supabase.from("staff_reimbursements").insert({
    employee_id: me.employeeId,
    amount,
    merchant,
    purchased_on: purchasedOn,
    note,
    event_id: eventId,
    receipt_path: path,
    status: "submitted",
  });
  if (error) {
    // Staff cannot delete from staff-receipts (office-only). Clean orphan via service role.
    try {
      const admin = createAdminClient();
      await admin.storage.from("staff-receipts").remove([path]);
    } catch {
      /* best-effort */
    }
    throw new Error(error.message);
  }

  revalidatePath("/my/receipts");
}
