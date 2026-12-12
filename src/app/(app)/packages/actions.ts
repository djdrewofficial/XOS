"use server";

import { revalidatePath } from "next/cache";
import { getMe, requireModule } from "@/lib/auth";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { logPackageFieldChanges, nonNegativeMoney } from "@/lib/packageAudit";
import { canEditServiceBoxes, embedPackageItemsInSnapshot } from "@/lib/serviceBoxes";
import type { PackageItemRow } from "@/lib/serviceBoxes";

function clean(v: FormDataEntryValue | null): string | null {
  const s = (v ?? "").toString().trim();
  return s === "" ? null : s;
}
function num(v: FormDataEntryValue | null): number {
  const n = parseFloat((v ?? "0").toString());
  return Number.isFinite(n) ? n : 0;
}

async function actorName(supabase: Awaited<ReturnType<typeof createClient>>): Promise<string> {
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

/* After a catalog save: "new" bumps current_version and snapshots it (events keep the
   version they signed with); "current" rewrites the latest snapshot in place (typo fix).
   Package snapshots also freeze package_items so booked events keep what they were sold. */
async function snapshotVersion(
  supabase: Awaited<ReturnType<typeof createClient>>,
  table: "packages" | "addons",
  id: string,
  mode: string | null
) {
  const versionTable = table === "packages" ? "package_versions" : "addon_versions";
  const fk = table === "packages" ? "package_id" : "addon_id";
  const { data: row, error } = await supabase.from(table).select("*").eq("id", id).single();
  if (error || !row) return;

  // pre-migration-00030 safety: if the version tables aren't there yet, save normally
  const tolerate = (msg: string) => /could not find|does not exist|schema cache/i.test(msg);

  let snapshot: Record<string, unknown> = { ...(row as Record<string, unknown>) };
  if (table === "packages") {
    const { data: items, error: itemsErr } = await supabase
      .from("package_items")
      .select(
        "id, package_id, service_category_id, name, client_facing_text, quantity, addon_id, internal_value, needed_role, sort_order",
      )
      .eq("package_id", id)
      .order("sort_order")
      .order("id");
    if (itemsErr) {
      if (!tolerate(itemsErr.message)) throw new Error(itemsErr.message);
    } else {
      snapshot = embedPackageItemsInSnapshot(snapshot, (items ?? []) as PackageItemRow[]);
    }
  }

  if (mode === "new") {
    const newVersion = (row.current_version ?? 1) + 1;
    const { error: bumpError } = await supabase
      .from(table)
      .update({ current_version: newVersion })
      .eq("id", id);
    if (bumpError) {
      if (tolerate(bumpError.message)) return;
      throw new Error(bumpError.message);
    }
    const { error: insError } = await supabase.from(versionTable).insert({
      [fk]: id,
      version_no: newVersion,
      snapshot: { ...snapshot, current_version: newVersion },
    });
    if (insError && !tolerate(insError.message)) throw new Error(insError.message);
  } else {
    const { error: upError } = await supabase.from(versionTable).upsert(
      { [fk]: id, version_no: row.current_version ?? 1, snapshot },
      { onConflict: `${fk},version_no` }
    );
    if (upError && !tolerate(upError.message)) throw new Error(upError.message);
  }
}

export async function createPackage(formData: FormData) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("packages")
    .insert({
      name: clean(formData.get("name")) ?? "New Package",
      category_id: clean(formData.get("category_id")),
      default_price: num(formData.get("default_price")),
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  revalidatePath("/packages");
  redirect(`/packages/${data.id}`);
}

export async function deletePackage(id: string) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { count } = await supabase
    .from("events")
    .select("id", { count: "exact", head: true })
    .eq("package_id", id);
  if ((count ?? 0) > 0) {
    throw new Error("Package is used on events — deactivate it instead of deleting.");
  }
  const { error } = await supabase.from("packages").delete().eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath("/packages");
}

export async function createPackageCategory(packageId: string | null, formData: FormData) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  const name = clean(formData.get("name"));
  if (!name) return;
  const { error } = await supabase.from("package_categories").insert({ name });
  if (error) throw new Error(error.message);
  revalidatePath("/packages");
  if (packageId) revalidatePath(`/packages/${packageId}`);
}

export async function updatePackageCategory(id: string, formData: FormData) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  const name = clean(formData.get("name"));
  if (!name) return;
  const { error } = await supabase
    .from("package_categories")
    .update({ name, is_active: formData.get("is_active") === "on" })
    .eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath("/packages");
}

export async function deletePackageCategory(id: string) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { count } = await supabase
    .from("packages")
    .select("id", { count: "exact", head: true })
    .eq("category_id", id);
  if ((count ?? 0) > 0) {
    throw new Error("Category has packages in it — move them first or deactivate the category.");
  }
  const { error } = await supabase.from("package_categories").delete().eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath("/packages");
}

/* ---------- ADD-ON CATEGORIES ---------- */
export async function createAddonCategory(formData: FormData) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  const name = clean(formData.get("name"));
  if (!name) return;
  const { error } = await supabase.from("addon_categories").insert({ name });
  if (error) throw new Error(error.message);
  revalidatePath("/packages");
}

export async function updateAddonCategory(id: string, formData: FormData) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  const name = clean(formData.get("name"));
  if (!name) return;
  const patch: Record<string, unknown> = {
    name,
    is_active: formData.get("is_active") === "on",
  };
  // Owner/admin may map the category onto a Money-tab service box (Phase 6).
  if (formData.has("service_category_id")) {
    const me = await getMe(supabase);
    if (!canEditServiceBoxes(me)) {
      throw new Error("Only an owner or admin can change the service box mapping.");
    }
    patch.service_category_id = clean(formData.get("service_category_id"));
  }
  const { error } = await supabase.from("addon_categories").update(patch).eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath("/packages");
}

export async function savePackageItems(packageId: string, formData: FormData) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  const me = await getMe(supabase);
  if (!canEditServiceBoxes(me)) {
    throw new Error("Only an owner or admin can edit package items.");
  }

  const raw = clean(formData.get("items_json"));
  if (!raw) throw new Error("Missing package items payload.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Package items payload was not valid JSON.");
  }
  if (!Array.isArray(parsed)) throw new Error("Package items payload must be a list.");

  const rows = parsed.map((row, i) => {
    const r = row as Record<string, unknown>;
    const name = String(r.name ?? "").trim();
    const service_category_id = String(r.service_category_id ?? "").trim();
    if (!name || !service_category_id) {
      throw new Error(`Item ${i + 1} needs a name and service box.`);
    }
    if (r.internal_value != null && r.internal_value !== "" && Number(r.internal_value) < 0) {
      throw new Error(`Item ${i + 1}: internal value can't be negative.`);
    }
    return {
      package_id: packageId,
      service_category_id,
      name,
      client_facing_text: r.client_facing_text == null || r.client_facing_text === "" ? null : String(r.client_facing_text),
      quantity: Math.max(0.01, Number(r.quantity) || 1),
      addon_id: r.addon_id ? String(r.addon_id) : null,
      internal_value:
        r.internal_value === "" || r.internal_value == null || Number.isNaN(Number(r.internal_value))
          ? null
          : Number(r.internal_value),
      needed_role: r.needed_role == null || r.needed_role === "" ? null : String(r.needed_role),
      sort_order: Number(r.sort_order) || (i + 1) * 10,
    };
  });

  // Insert the new set before deleting the old one, so a failed insert leaves the
  // package's current items in place instead of an empty list.
  const { data: oldRows, error: oldErr } = await supabase.from("package_items").select("id").eq("package_id", packageId);
  if (oldErr) throw new Error(oldErr.message);
  if (rows.length > 0) {
    const { error: insErr } = await supabase.from("package_items").insert(rows);
    if (insErr) throw new Error(insErr.message);
  }
  const oldIds = (oldRows ?? []).map((r) => r.id as string);
  if (oldIds.length > 0) {
    const { error: delErr } = await supabase.from("package_items").delete().in("id", oldIds);
    if (delErr) throw new Error(delErr.message);
  }

  // Keep the current version snapshot in sync (typo-fix style rewrite).
  await snapshotVersion(supabase, "packages", packageId, "current");
  revalidatePath(`/packages/${packageId}`);
  revalidatePath("/packages");
}

export async function deleteAddonCategory(id: string) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { count } = await supabase
    .from("addons")
    .select("id", { count: "exact", head: true })
    .eq("category_id", id);
  if ((count ?? 0) > 0) {
    throw new Error("Category has add-ons in it — move them first or deactivate the category.");
  }
  const { error } = await supabase.from("addon_categories").delete().eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath("/packages");
}

/* ---------- ADD-ONS ---------- */
export async function createAddon(formData: FormData) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("addons")
    .insert({
      name: clean(formData.get("name")) ?? "New Add-On",
      category_id: clean(formData.get("category_id")),
      default_price: num(formData.get("default_price")),
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  revalidatePath("/packages");
  redirect(`/addons/${data.id}`);
}

export async function updateAddonSettings(id: string, formData: FormData) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { error } = await supabase
    .from("addons")
    .update({
      name: clean(formData.get("name")) ?? "Unnamed",
      client_facing_name: clean(formData.get("client_facing_name")),
      category_id: clean(formData.get("category_id")),
      default_price: num(formData.get("default_price")),
      description: clean(formData.get("description")),
      notes: clean(formData.get("notes")),
      commission_eligible: formData.get("commission_eligible") === "on",
      display_order: parseInt(clean(formData.get("display_order")) ?? "0") || 0,
      is_active: formData.get("is_active") === "on",
    })
    .eq("id", id);
  if (error) throw new Error(error.message);
  await snapshotVersion(supabase, "addons", id, clean(formData.get("version_mode")));
  revalidatePath(`/addons/${id}`);
  revalidatePath("/packages");
}

export async function deleteAddon(id: string) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { count } = await supabase
    .from("event_addons")
    .select("id", { count: "exact", head: true })
    .eq("addon_id", id);
  if ((count ?? 0) > 0) {
    throw new Error("Add-on is used on events — deactivate it instead of deleting.");
  }
  const { error } = await supabase.from("addons").delete().eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath("/packages");
  redirect("/packages");
}

export async function saveAddonEquipmentDefaults(addonId: string, formData: FormData) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { error: clearError } = await supabase.from("addon_equipment_defaults").delete().eq("addon_id", addonId);
  if (clearError) throw new Error(clearError.message);
  const rows: { addon_id: string; item_id: string | null; system_id: string | null; quantity: number }[] = [];
  for (const [key, raw] of formData.entries()) {
    if (key.startsWith("system_") && raw === "on") {
      rows.push({ addon_id: addonId, item_id: null, system_id: key.slice(7), quantity: 1 });
    } else if (key.startsWith("item_")) {
      const qty = parseInt(raw.toString());
      if (Number.isFinite(qty) && qty > 0) {
        rows.push({ addon_id: addonId, item_id: key.slice(5), system_id: null, quantity: qty });
      }
    }
  }
  if (rows.length) {
    const { error } = await supabase.from("addon_equipment_defaults").insert(rows);
    if (error) throw new Error(error.message);
  }
  revalidatePath(`/addons/${addonId}`);
}

/** Which reusable planning sections auto-add to an event when this add-on is
    attached (mapped to planning_template_sections). */
export async function saveAddonPlanningSections(addonId: string, formData: FormData) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  await supabase.from("addon_section_templates").delete().eq("addon_id", addonId);
  const rows: { addon_id: string; template_section_id: string }[] = [];
  for (const [key, raw] of formData.entries()) {
    if (key.startsWith("sec_") && raw === "on") {
      rows.push({ addon_id: addonId, template_section_id: key.slice(4) });
    }
  }
  if (rows.length) {
    const { error } = await supabase.from("addon_section_templates").insert(rows);
    if (error) throw new Error(error.message);
  }
  revalidatePath(`/addons/${addonId}`);
}

export async function updatePackageGeneral(id: string, formData: FormData) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { error } = await supabase
    .from("packages")
    .update({
      name: clean(formData.get("name")) ?? "Unnamed",
      client_facing_name: clean(formData.get("client_facing_name")),
      category_id: clean(formData.get("category_id")),
      description: clean(formData.get("description")),
      notes: clean(formData.get("notes")),
      display_order: parseInt(clean(formData.get("display_order")) ?? "0") || 0,
      is_active: formData.get("is_active") === "on",
    })
    .eq("id", id);
  if (error) throw new Error(error.message);
  await snapshotVersion(supabase, "packages", id, clean(formData.get("version_mode")));
  revalidatePath(`/packages/${id}`);
  revalidatePath("/packages");
}

export async function updatePackageFinancials(id: string, formData: FormData) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  const splits = formData
    .getAll("allowed_splits")
    .map((v) => parseInt(v.toString()))
    .filter((n) => Number.isFinite(n) && n >= 1)
    .sort((a, b) => a - b);
  const terms = formData.get("payment_terms")?.toString() ?? "days_before";

  // weekday prices: weekday_0 … weekday_6, blank = no override for that day
  const weekday: Record<string, number> = {};
  for (let d = 0; d <= 6; d++) {
    const v = clean(formData.get(`weekday_${d}`));
    if (v) weekday[String(d)] = num(formData.get(`weekday_${d}`));
  }

  const depositMode = formData.get("deposit_mode")?.toString() ?? "fixed";
  const overtimeHourly = nonNegativeMoney(formData.get("overtime_hourly"), "Overtime / hour");
  const overtimeHalfHourly = nonNegativeMoney(formData.get("overtime_half_hourly"), "Overtime / half hour");

  const { data: before } = await supabase
    .from("packages")
    .select("overtime_hourly, overtime_half_hourly")
    .eq("id", id)
    .maybeSingle();

  const patch = {
    is_taxable: formData.get("is_taxable") === "on",
    is_hourly: formData.get("is_hourly") === "on",
    hourly_rate: num(formData.get("hourly_rate")),
    default_price: num(formData.get("default_price")),
    included_hours: num(formData.get("included_hours")),
    overtime_hourly: overtimeHourly,
    overtime_half_hourly: overtimeHalfHourly,
    deposit_value: depositMode === "fixed" ? num(formData.get("deposit_value")) : 0,
    deposit_pct: depositMode === "pct" ? num(formData.get("deposit_pct")) : null,
    weekday_prices: weekday,
    allowed_splits: splits.length ? splits : [1, 2, 3],
    payment_terms: terms === "net_days_after" ? "net_days_after" : "days_before",
    payment_terms_days: parseInt(formData.get("payment_terms_days")?.toString() ?? "30") || 30,
  };

  const { error } = await supabase.from("packages").update(patch).eq("id", id);
  if (error) throw new Error(error.message);
  await logPackageFieldChanges(supabase, id, await actorName(supabase), before, patch);
  await snapshotVersion(supabase, "packages", id, clean(formData.get("version_mode")));
  revalidatePath(`/packages/${id}`);
  revalidatePath("/packages");
}

export async function addDatePrice(packageId: string, formData: FormData) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  const start = clean(formData.get("start_date"));
  const end = clean(formData.get("end_date"));
  if (!start) return;
  const { error } = await supabase.from("package_date_prices").insert({
    package_id: packageId,
    label: clean(formData.get("label")),
    start_date: start,
    end_date: end ?? start,
    price: num(formData.get("price")),
  });
  if (error) throw new Error(error.message);
  revalidatePath(`/packages/${packageId}`);
}

export async function deleteDatePrice(packageId: string, priceId: string) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  const { error } = await supabase.from("package_date_prices").delete().eq("id", priceId);
  if (error) throw new Error(error.message);
  revalidatePath(`/packages/${packageId}`);
}

export async function saveAddonDefaults(packageId: string, formData: FormData) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  // fields arrive as addon_<addonId> = quantity (blank/0 = not assigned)
  await supabase.from("package_addon_defaults").delete().eq("package_id", packageId);
  const rows: { package_id: string; addon_id: string; quantity: number }[] = [];
  for (const [key, raw] of formData.entries()) {
    if (!key.startsWith("addon_")) continue;
    const qty = parseInt(raw.toString());
    if (Number.isFinite(qty) && qty > 0) {
      rows.push({ package_id: packageId, addon_id: key.slice(6), quantity: qty });
    }
  }
  if (rows.length) {
    const { error } = await supabase.from("package_addon_defaults").insert(rows);
    if (error) throw new Error(error.message);
  }
  revalidatePath(`/packages/${packageId}`);
}

export async function saveEquipmentDefaults(packageId: string, formData: FormData) {
  await requireModule("packages", "edit", { mode: "throw" });
  const supabase = await createClient();
  // system_<id> = "on" checkboxes; item_<id> = quantity inputs
  await supabase.from("package_equipment_defaults").delete().eq("package_id", packageId);
  const rows: { package_id: string; item_id: string | null; system_id: string | null; quantity: number }[] = [];
  for (const [key, raw] of formData.entries()) {
    if (key.startsWith("system_") && raw === "on") {
      rows.push({ package_id: packageId, item_id: null, system_id: key.slice(7), quantity: 1 });
    } else if (key.startsWith("item_")) {
      const qty = parseInt(raw.toString());
      if (Number.isFinite(qty) && qty > 0) {
        rows.push({ package_id: packageId, item_id: key.slice(5), system_id: null, quantity: qty });
      }
    }
  }
  if (rows.length) {
    const { error } = await supabase.from("package_equipment_defaults").insert(rows);
    if (error) throw new Error(error.message);
  }
  revalidatePath(`/packages/${packageId}`);
}
