"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getMe, requireModule } from "@/lib/auth";
import { canEditWorkflows } from "@/lib/workflows/access";
import { filtersFromQuery, parseEventListSearchParams } from "@/lib/eventListV2/params";

export async function saveEventListView(formData: FormData): Promise<void> {
  const supabase = await createClient();
  await requireModule("events", "edit", { mode: "throw", supabase });
  const me = await getMe(supabase);
  if (!me || me.fieldStaff) throw new Error("Field staff cannot save list views.");

  const name = String(formData.get("name") ?? "").trim().slice(0, 80);
  if (!name) throw new Error("Name is required.");

  const share = formData.get("share") === "on";
  if (share && !canEditWorkflows(me)) {
    throw new Error("Only owner/admin can share a view with everyone.");
  }

  const rawQuery = String(formData.get("query") ?? "");
  const params = new URLSearchParams(rawQuery.startsWith("?") ? rawQuery.slice(1) : rawQuery);
  const query = parseEventListSearchParams(params);
  const filters = filtersFromQuery(query);

  const { error } = await supabase.from("event_list_saved_views").insert({
    user_id: me.userId,
    name,
    filters,
    is_shared: share,
  });
  if (error) {
    if (error.message?.includes("event_list_saved_views") || error.code === "42P01") {
      throw new Error("Apply migration 00260_event_list_saved_views.sql first, then refresh.");
    }
    throw new Error(error.message);
  }
  revalidatePath("/events");
}

export async function deleteEventListView(formData: FormData): Promise<void> {
  const supabase = await createClient();
  await requireModule("events", "edit", { mode: "throw", supabase });
  const me = await getMe(supabase);
  if (!me || me.fieldStaff) throw new Error("Not allowed.");

  const id = String(formData.get("id") ?? "");
  if (!id) return;

  const { error } = await supabase
    .from("event_list_saved_views")
    .delete()
    .eq("id", id)
    .eq("user_id", me.userId);
  if (error) throw new Error(error.message);
  revalidatePath("/events");
}
