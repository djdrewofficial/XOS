"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getMe, requireModule } from "@/lib/auth";
import { requireOffice, requireEventTouch } from "@/lib/fieldStaff";
import { canViewCrewWages } from "@/lib/crewGear/wages";
import { syncEventGearRequirements } from "@/lib/crewGear/sync";
import { findSystemByQrCode } from "@/lib/crewGear/availability";

async function officeOnly(): Promise<void> {
  requireOffice(await getMe());
}

async function assignedOrOffice(eventId: string): Promise<void> {
  const supabase = await createClient();
  await requireEventTouch(supabase, await getMe(supabase), eventId);
}

function clean(v: FormDataEntryValue | null): string | null {
  const s = (v ?? "").toString().trim();
  return s === "" ? null : s;
}

export async function assignCaseToRequirement(
  eventId: string,
  requirementId: string,
  systemId: string,
  opts: { overrideReason?: string } = {},
) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const me = await getMe();
  const supabase = await createClient();

  const { data: req } = await supabase
    .from("event_gear_requirements")
    .select("id, gear_type_id, event_id")
    .eq("id", requirementId)
    .eq("event_id", eventId)
    .maybeSingle();
  if (!req) throw new Error("Gear need not found.");

  const { data: system } = await supabase
    .from("equipment_systems")
    .select("id, gear_type_id, contents_qty, status, is_active")
    .eq("id", systemId)
    .maybeSingle();
  if (!system) throw new Error("Case not found.");
  if (system.gear_type_id !== req.gear_type_id) {
    throw new Error("That case is a different gear type.");
  }

  const overrideReason = opts.overrideReason?.trim() || null;
  if (overrideReason && !canViewCrewWages(me)) {
    // owner/admin only for override (same bar as billing edit)
    throw new Error("Only owner or admin can override a taken or overdue case.");
  }

  const { error } = await supabase.from("event_equipment").insert({
    event_id: eventId,
    system_id: systemId,
    item_id: null,
    quantity: 1,
    requirement_id: requirementId,
    service_category_id: null,
    double_book_override_reason: overrideReason,
  });
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
  revalidatePath("/equipment/board");
}

export async function setRequirementVenueProvides(
  eventId: string,
  requirementId: string,
  venueProvides: boolean,
) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const { error } = await supabase
    .from("event_gear_requirements")
    .update({ venue_provides: venueProvides, updated_at: new Date().toISOString() })
    .eq("id", requirementId)
    .eq("event_id", eventId);
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function addManualGearRequirement(eventId: string, formData: FormData) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const gearTypeId = clean(formData.get("gear_type_id"));
  if (!gearTypeId) return;
  const qty = Math.max(1, Math.round(Number(formData.get("quantity") ?? 1) || 1));
  const supabase = await createClient();
  const { data: gt } = await supabase
    .from("gear_types")
    .select("id, service_category_id")
    .eq("id", gearTypeId)
    .maybeSingle();
  const { error } = await supabase.from("event_gear_requirements").insert({
    event_id: eventId,
    gear_type_id: gearTypeId,
    quantity: qty,
    service_category_id: gt?.service_category_id ?? null,
    source: "manual",
    venue_provides: false,
  });
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function removeGearRequirement(eventId: string, requirementId: string) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const { error } = await supabase
    .from("event_gear_requirements")
    .delete()
    .eq("id", requirementId)
    .eq("event_id", eventId)
    .eq("source", "manual");
  if (error) throw new Error(error.message);
  revalidatePath(`/events/${eventId}`);
}

export async function resyncEventGear(eventId: string) {
  await requireModule("events", "edit", { mode: "throw" });
  await officeOnly();
  const supabase = await createClient();
  const result = await syncEventGearRequirements(supabase, eventId);
  if (result?.error && !result.skipped) throw new Error(result.error);
  revalidatePath(`/events/${eventId}`);
}

/** Pack / check-out / check-in by scanning a case QR on this event. */
export async function scanCaseAction(
  eventId: string,
  formData: FormData,
) {
  await requireModule("events", "edit", { mode: "throw" });
  await assignedOrOffice(eventId);
  const code = clean(formData.get("qr_code"));
  const action = clean(formData.get("action")) as "packed" | "checked_out_at" | "checked_in_at" | null;
  if (!code || !action) throw new Error("QR code and action are required.");

  const supabase = await createClient();
  const { data: systems } = await supabase
    .from("equipment_systems")
    .select("id, qr_code")
    .eq("is_active", true);
  const system = findSystemByQrCode(systems ?? [], code);
  if (!system) throw new Error("No case matches that code.");

  const { data: row } = await supabase
    .from("event_equipment")
    .select("id, packed")
    .eq("event_id", eventId)
    .eq("system_id", system.id)
    .maybeSingle();
  if (!row) throw new Error("That case is not on this event.");

  if (action === "packed") {
    const { error } = await supabase.from("event_equipment").update({ packed: true }).eq("id", row.id);
    if (error) throw new Error(error.message);
  } else {
    const { error } = await supabase
      .from("event_equipment")
      .update({ [action]: new Date().toISOString() })
      .eq("id", row.id);
    if (error) throw new Error(error.message);
  }
  revalidatePath(`/events/${eventId}`);
  revalidatePath("/equipment/board");
}
