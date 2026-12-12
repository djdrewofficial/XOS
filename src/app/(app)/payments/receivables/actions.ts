"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getMe, requireModule } from "@/lib/auth";
import { requireOffice } from "@/lib/fieldStaff";
import { recordPayment } from "@/lib/paymentOps";
import { loadPayerModelFlag } from "@/lib/payer/loadContext";

function clean(v: FormDataEntryValue | null): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

function num(v: FormDataEntryValue | null): number {
  return Number(clean(v) ?? 0) || 0;
}

/** Record a venue check against an open receivable (payer=venue). recordPayment
    refuses a partner that isn't the event venue's. */
export async function recordVenueCheck(formData: FormData) {
  await requireModule("payments", "edit", { mode: "throw" });
  const supabase = await createClient();
  requireOffice(await getMe(supabase));
  if (!(await loadPayerModelFlag(supabase))) {
    throw new Error("Turn on Who pays (Settings → Billing partners) before recording venue checks.");
  }

  const key = clean(formData.get("receivable_key"));
  const [eventId, partnerId] = (key ?? "").split("|");
  if (!eventId) throw new Error("Missing event.");
  if (!partnerId) throw new Error("Missing billing partner.");

  await recordPayment(supabase, {
    eventId,
    amount: num(formData.get("amount")),
    method: clean(formData.get("method")) ?? "check",
    reason: clean(formData.get("reason")) ?? "Venue check",
    paidAt: clean(formData.get("paid_at")),
    notes: clean(formData.get("notes")),
    payer: "venue",
    billingPartnerId: partnerId,
  });

  revalidatePath("/payments/receivables");
  revalidatePath(`/events/${eventId}`);
}
