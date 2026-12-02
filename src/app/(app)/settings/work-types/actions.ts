"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireModule } from "@/lib/auth";

function clean(v: FormDataEntryValue | null): string | null {
  const s = (v ?? "").toString().trim();
  return s === "" ? null : s;
}

function slugify(v: string): string {
  return v.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

export async function createWorkType(formData: FormData) {
  await requireModule("settings", "edit", { mode: "throw" });
  const supabase = await createClient();
  const name = clean(formData.get("name"));
  if (!name) return;
  const slug = slugify(name);
  if (!slug) throw new Error("Name needs at least one letter or number.");
  const sort = parseInt((formData.get("sort_order") ?? "0").toString(), 10) || 0;
  const { error } = await supabase.from("work_types").insert({
    name,
    slug,
    sort_order: sort,
    active: true,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/settings/work-types");
}

export async function updateWorkType(id: string, formData: FormData) {
  await requireModule("settings", "edit", { mode: "throw" });
  const supabase = await createClient();
  const name = clean(formData.get("name")) ?? "Unnamed";
  const sort = parseInt((formData.get("sort_order") ?? "0").toString(), 10) || 0;
  const active = formData.get("active") === "on";
  const { error } = await supabase
    .from("work_types")
    .update({
      name,
      sort_order: sort,
      active,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath("/settings/work-types");
}
