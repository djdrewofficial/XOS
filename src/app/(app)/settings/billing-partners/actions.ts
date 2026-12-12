"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getMe, requireModule } from "@/lib/auth";
import { canEditPayerModel, isPayerModelColumnMissing } from "@/lib/payer/flag";

async function sb() {
  await requireModule("settings", "edit", { mode: "throw" });
  if (!canEditPayerModel(await getMe())) {
    throw new Error("Only the owner or an admin can edit billing partners.");
  }
  return createClient();
}

function clean(v: FormDataEntryValue | null): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

function intOr(v: FormDataEntryValue | null, fallback: number): number {
  const s = clean(v);
  if (s == null) return fallback;
  const n = Number(s);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

export async function setPayerModelEnabled(formData: FormData) {
  const supabase = await sb();
  const enabled = formData.get("payer_model_enabled") === "on";
  const { error } = await supabase
    .from("company_settings")
    .update({ payer_model_enabled: enabled })
    .eq("id", true);
  if (error) {
    if (isPayerModelColumnMissing(error)) {
      throw new Error("Apply migration 00261_payer_model.sql first, then refresh.");
    }
    throw new Error(error.message);
  }
  revalidatePath("/settings/billing-partners");
  revalidatePath("/payments/receivables");
  revalidatePath("/events");
}

export async function createBillingPartner(formData: FormData) {
  const supabase = await sb();
  const name = clean(formData.get("name"));
  if (!name) throw new Error("Partner name is required.");
  const kind = clean(formData.get("kind")) ?? "venue";
  if (!["venue", "planner", "company"].includes(kind)) throw new Error("Invalid partner kind.");
  const { error } = await supabase.from("billing_partners").insert({
    name,
    kind,
    venue_id: clean(formData.get("venue_id")),
    billing_email: clean(formData.get("billing_email")),
    billing_contact: clean(formData.get("billing_contact")),
    terms_days: Math.max(0, intOr(formData.get("terms_days"), 0)),
    due_basis: clean(formData.get("due_basis")) ?? "after_event",
    is_active: formData.get("is_active") === "on",
  });
  if (error) throw new Error(error.message);
  revalidatePath("/settings/billing-partners");
}

export async function updateBillingPartner(partnerId: string, formData: FormData) {
  const supabase = await sb();
  const name = clean(formData.get("name"));
  if (!name) throw new Error("Partner name is required.");
  const { error } = await supabase
    .from("billing_partners")
    .update({
      name,
      venue_id: clean(formData.get("venue_id")),
      billing_email: clean(formData.get("billing_email")),
      billing_contact: clean(formData.get("billing_contact")),
      terms_days: Math.max(0, intOr(formData.get("terms_days"), 0)),
      due_basis: clean(formData.get("due_basis")) ?? "after_event",
      is_active: formData.get("is_active") === "on",
      updated_at: new Date().toISOString(),
    })
    .eq("id", partnerId);
  if (error) throw new Error(error.message);
  revalidatePath("/settings/billing-partners");
}

export async function createPayerRule(formData: FormData) {
  const supabase = await sb();
  const partnerId = clean(formData.get("billing_partner_id"));
  if (!partnerId) throw new Error("Missing billing partner.");
  const payer = clean(formData.get("payer")) ?? "venue";
  if (payer !== "client" && payer !== "venue") throw new Error("Payer must be client or venue.");
  const lineKind = clean(formData.get("line_kind")) ?? "package";
  const { error } = await supabase.from("billing_payer_rules").insert({
    billing_partner_id: partnerId,
    venue_id: clean(formData.get("venue_id")),
    line_kind: lineKind,
    payer,
    priority: intOr(formData.get("priority"), 100),
    notes: clean(formData.get("notes")),
    is_active: formData.get("is_active") !== "off",
  });
  if (error) throw new Error(error.message);
  revalidatePath("/settings/billing-partners");
}

export async function updatePayerRule(ruleId: string, formData: FormData) {
  const supabase = await sb();
  const payer = clean(formData.get("payer")) ?? "venue";
  if (payer !== "client" && payer !== "venue") throw new Error("Payer must be client or venue.");
  const { error } = await supabase
    .from("billing_payer_rules")
    .update({
      line_kind: clean(formData.get("line_kind")) ?? "package",
      payer,
      priority: intOr(formData.get("priority"), 100),
      notes: clean(formData.get("notes")),
      is_active: formData.get("is_active") === "on",
    })
    .eq("id", ruleId);
  if (error) throw new Error(error.message);
  revalidatePath("/settings/billing-partners");
}

export async function deletePayerRule(ruleId: string) {
  const supabase = await sb();
  const { error } = await supabase.from("billing_payer_rules").delete().eq("id", ruleId);
  if (error) throw new Error(error.message);
  revalidatePath("/settings/billing-partners");
}
