"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireModule } from "@/lib/auth";
import { recordPayment } from "@/lib/paymentOps";
import { readPayerModelFlag } from "@/lib/payer/flag";

function clean(v: FormDataEntryValue | null): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

function num(v: FormDataEntryValue | null): number {
  return Number(clean(v) ?? 0) || 0;
}

/** Record a venue check against an open receivable (payer=venue). */
export async function recordVenueCheck(formData: FormData) {
  await requireModule("payments", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { data: settings, error } = await supabase
    .from("company_settings")
    .select("payer_model_enabled")
    .eq("id", true)
    .maybeSingle();
  if (!readPayerModelFlag(settings, error)) {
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
