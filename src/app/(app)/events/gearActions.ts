"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getMe, requireModule } from "@/lib/auth";
import { requireOffice, requireEventTouch } from "@/lib/fieldStaff";
import { canViewCrewWages } from "@/lib/crewGear/wages";
import { syncEventGearRequirements } from "@/lib/crewGear/sync";
import { findSystemByQrCode } from "@/lib/crewGear/availability";
import { isGearCaseOverdue } from "@/lib/crewGear/overdue";
import { loadEventPageV2FlagForAnyStaff } from "@/lib/eventPageV2/flag";
import { createAdminClient } from "@/lib/supabase/admin";
import { scanCaseMinLevel } from "@/lib/crewGear/scanPermission";

/** Gear-by-case actions exist only on the v2 page; with the flag off they do nothing. */
async function requireGearV2(): Promise<void> {
  // Service-role read: field staff cannot see company_settings (00218).
  if (!(await loadEventPageV2FlagForAnyStaff(createAdminClient()))) {
    throw new Error("Gear by case is part of the new event page, which is turned off.");
  }
}

async function officeOnly(): Promise<void> {
  requireOffice(await getMe());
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
  await requireGearV2();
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
  if (system.is_active === false || (system.status && system.status !== "active")) {
    throw new Error("That case is not active (in repair or retired).");
  }

  const overrideReason = opts.overrideReason?.trim() || null;
  if (overrideReason && !canViewCrewWages(me)) {
    // owner/admin only for override (same bar as billing edit)
    throw new Error("Only owner or admin can override a taken or overdue case.");
  }

  const [{ data: already }, { data: stillOut }] = await Promise.all([
    supabase
      .from("event_equipment")
      .select("id")
      .eq("event_id", eventId)
      .eq("system_id", systemId)
      .limit(1),
    supabase
      .from("event_equipment")
      .select("event_id, checked_out_at, checked_in_at, event:events(name, event_date)")
      .eq("system_id", systemId)
      .neq("event_id", eventId)
      .not("checked_out_at", "is", null)
      .is("checked_in_at", null),
  ]);
  if (already?.length) throw new Error("That case is already on this event.");

  const overdueOn = (stillOut ?? []).find((r) =>
    isGearCaseOverdue({
      eventDate: (r.event as unknown as { event_date?: string | null } | null)?.event_date,
      checkedOutAt: r.checked_out_at as string | null,
      checkedInAt: null,
    }),
  );
  if (overdueOn && !overrideReason) {
    throw new Error("That case is overdue from another event. Owner or admin can override with a reason.");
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
  if (overdueOn && overrideReason) {
    // Same-day conflicts are logged by the DB trigger; the overdue override is logged here.
    const otherName = (overdueOn.event as unknown as { name?: string } | null)?.name ?? "another event";
    await supabase.from("event_logs").insert({
      event_id: eventId,
      actor: await sessionActorName(supabase),
      action: `Overdue case override: system ${systemId} still out from ${otherName}. Reason: ${overrideReason.slice(0, 200)}`,
    });
  }
  revalidatePath(`/events/${eventId}`);
  revalidatePath("/equipment/board");
}

async function sessionActorName(supabase: Awaited<ReturnType<typeof createClient>>): Promise<string> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return "system";
  const { data: emp } = await supabase
    .from("employees")
    .select("first_name, last_name")
    .eq("auth_user_id", user.id)
    .maybeSingle();
  return emp ? `${emp.first_name} ${emp.last_name}`.trim() : (user.email ?? "user");
}

export async function setRequirementVenueProvides(
  eventId: string,
  requirementId: string,
  venueProvides: boolean,
) {
  await requireModule("events", "edit", { mode: "throw" });
  await requireGearV2();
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
  await requireGearV2();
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
  await requireGearV2();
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
  await requireGearV2();
  await officeOnly();
  const supabase = await createClient();
  const result = await syncEventGearRequirements(supabase, eventId);
  if (result?.error && !result.skipped) throw new Error(result.error);
  revalidatePath(`/events/${eventId}`);
}

/** Pack / check-out / check-in by scanning a case QR on this event.
 *  Assigned field staff with events view may scan when v2 is on; office keeps edit. */
export async function scanCaseAction(
  eventId: string,
  formData: FormData,
) {
  await requireGearV2();
  const supabase = await createClient();
  const me = await getMe(supabase);
  await requireEventTouch(supabase, me, eventId);
  await requireModule("events", scanCaseMinLevel(me), { mode: "throw" });
  const code = clean(formData.get("qr_code"));
  const action = clean(formData.get("action")) as "packed" | "checked_out_at" | "checked_in_at" | null;
  if (!code || !action) throw new Error("QR code and action are required.");

  const { data: systems } = await supabase
    .from("equipment_systems")
    .select("id, qr_code")
    .eq("is_active", true);
  const system = findSystemByQrCode(systems ?? [], code);
  if (!system) throw new Error("No case matches that code.");

  const { data: rows } = await supabase
    .from("event_equipment")
    .select("id, packed")
    .eq("event_id", eventId)
    .eq("system_id", system.id)
    .order("created_at")
    .limit(1);
  const row = rows?.[0];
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
