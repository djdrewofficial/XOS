"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getMe, requireModule } from "@/lib/auth";
import {
  MAX_BACKDROP_BYTES,
  normalizePhotoboothDesignsLabel,
  photoboothDesignsUrlForStorage,
} from "@/lib/photoboothDesignsLink";

/* Photo Booth backdrop gallery — staff curate the swipeable backdrops the couple
   picks from in the planner. Images live in the public `photobooth-backdrops`
   bucket; rows in photobooth_backdrops (staff-manage RLS).

   Uploads use a signed-URL flow so the binary never passes through Netlify's
   ~6 MB function body limit (effective ~4.5 MB for base64-encoded binaries).
   Phone/camera photos commonly exceed that and previously crashed the page. */

const BUCKET = "photobooth-backdrops";


type Ok = { ok: true };
type Err = { ok: false; error: string };
type Result = Ok | Err;

async function requireStaff() {
  const supabase = await createClient();
  const me = await getMe(supabase);
  if (!me || me.accountType !== "staff") throw new Error("Staff only");
  return supabase;
}

async function gate() {
  await requireModule("settings", "edit", { mode: "throw" });
  await requireStaff();
}

const rev = () => revalidatePath("/settings/photobooth");

function safeExt(filename: string): string {
  return (filename.split(".").pop() || "jpg").replace(/[^a-zA-Z0-9]/g, "").slice(0, 5) || "jpg";
}

function isImageType(contentType: string): boolean {
  return contentType.startsWith("image/");
}

/** Step 1: mint a short-lived signed upload URL. Client PUTs the file directly
    to Supabase Storage (bypasses Netlify body limits). */
export async function prepareBackdropUpload(meta: {
  filename: string;
  size: number;
  contentType: string;
}): Promise<
  | { ok: true; path: string; token: string; signedUrl: string }
  | { ok: false; error: string }
> {
  try {
    await gate();
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Not authorized" };
  }

  const size = Number(meta.size) || 0;
  const contentType = (meta.contentType || "").trim() || "image/jpeg";
  const filename = (meta.filename || "backdrop.jpg").trim();

  if (size <= 0) return { ok: false, error: "Choose an image" };
  if (size > MAX_BACKDROP_BYTES) return { ok: false, error: "Image too large (max 12MB)" };
  if (!isImageType(contentType)) return { ok: false, error: "File must be an image" };

  const admin = createAdminClient();
  const path = `${crypto.randomUUID()}.${safeExt(filename)}`;
  const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) return { ok: false, error: error?.message ?? "Couldn't start the upload" };

  return { ok: true, path, token: data.token, signedUrl: data.signedUrl };
}

/** Step 2: after the browser finished the signed upload, insert the gallery row. */
export async function finalizeBackdropUpload(meta: {
  path: string;
  name: string;
  category: string | null;
}): Promise<Result> {
  try {
    await gate();
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Not authorized" };
  }

  const path = (meta.path || "").trim();
  if (!path || path.includes("..") || path.includes("/")) {
    return { ok: false, error: "Invalid upload path" };
  }

  const name = (meta.name ?? "").toString().trim() || "Backdrop";
  const category = (meta.category ?? "").toString().trim() || null;

  const admin = createAdminClient();

  // Confirm the object landed (signed upload can fail silently on the client).
  const { data: probe, error: probeErr } = await admin.storage.from(BUCKET).createSignedUrl(path, 30);
  if (probeErr || !probe?.signedUrl) {
    return { ok: false, error: "The upload didn't finish — try again." };
  }

  const image_url = admin.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;

  const { data: last } = await admin
    .from("photobooth_backdrops")
    .select("sort_order")
    .order("sort_order", { ascending: false })
    .limit(1)
    .maybeSingle();
  const sort_order = (last?.sort_order ?? -1) + 1;

  const { error } = await admin
    .from("photobooth_backdrops")
    .insert({ name, category, image_path: path, image_url, sort_order });
  if (error) {
    await admin.storage.from(BUCKET).remove([path]);
    return { ok: false, error: error.message };
  }
  rev();
  return { ok: true };
}

/** @deprecated Prefer prepareBackdropUpload + finalizeBackdropUpload from the
    settings UI. Direct FormData path still works for tiny images but can hit
    Netlify's ~6 MB function body limit on phone photos. */
export async function uploadBackdrop(formData: FormData): Promise<Result> {
  try {
    await gate();
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Not authorized" };
  }

  const file = formData.get("photo") as File | null;
  const name = (formData.get("name") ?? "").toString().trim() || "Backdrop";
  const category = (formData.get("category") ?? "").toString().trim() || null;
  if (!file || file.size === 0) return { ok: false, error: "Choose an image" };
  if (file.size > MAX_BACKDROP_BYTES) return { ok: false, error: "Image too large (max 12MB)" };
  if (file.type && !isImageType(file.type)) return { ok: false, error: "File must be an image" };

  const admin = createAdminClient();
  const path = `${crypto.randomUUID()}.${safeExt(file.name)}`;
  const { error: upErr } = await admin.storage
    .from(BUCKET)
    .upload(path, Buffer.from(await file.arrayBuffer()), {
      contentType: file.type || "image/jpeg",
      upsert: true,
    });
  if (upErr) return { ok: false, error: upErr.message };

  return finalizeBackdropUpload({ path, name, category });
}

export async function updateBackdrop(id: string, patch: { name?: string; category?: string | null }): Promise<Result> {
  try {
    await gate();
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Not authorized" };
  }
  const admin = createAdminClient();
  const { error } = await admin.from("photobooth_backdrops").update(patch).eq("id", id);
  if (error) return { ok: false, error: error.message };
  rev();
  return { ok: true };
}

export async function toggleBackdrop(id: string, isActive: boolean): Promise<Result> {
  try {
    await gate();
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Not authorized" };
  }
  const admin = createAdminClient();
  const { error } = await admin.from("photobooth_backdrops").update({ is_active: isActive }).eq("id", id);
  if (error) return { ok: false, error: error.message };
  rev();
  return { ok: true };
}

export async function deleteBackdrop(id: string): Promise<Result> {
  try {
    await gate();
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Not authorized" };
  }
  const admin = createAdminClient();
  const { data: row } = await admin.from("photobooth_backdrops").select("image_path").eq("id", id).maybeSingle();
  if (row?.image_path) await admin.storage.from(BUCKET).remove([row.image_path]);
  const { error } = await admin.from("photobooth_backdrops").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  rev();
  return { ok: true };
}

export async function reorderBackdrops(orderedIds: string[]): Promise<Result> {
  try {
    await gate();
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Not authorized" };
  }
  const admin = createAdminClient();
  await Promise.all(
    orderedIds.map((id, i) => admin.from("photobooth_backdrops").update({ sort_order: i }).eq("id", id)),
  );
  rev();
  return { ok: true };
}

export async function savePhotoboothDesignsLink(formData: FormData): Promise<Result> {
  try {
    await gate();
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Not authorized" };
  }

  const rawUrl = (formData.get("photobooth_designs_url") ?? "").toString();
  const rawLabel = (formData.get("photobooth_designs_label") ?? "").toString().trim();

  const stored = photoboothDesignsUrlForStorage(rawUrl);
  if (!stored.ok) return { ok: false, error: stored.error };
  // Blank label → null (display falls back to default). Keep "" for URL so hide sticks.
  const label = rawLabel ? normalizePhotoboothDesignsLabel(rawLabel) : null;

  const supabase = await createClient();
  const { error } = await supabase
    .from("company_settings")
    .update({ photobooth_designs_url: stored.value, photobooth_designs_label: label })
    .eq("id", true);
  if (error) {
    if (/photobooth_designs_/i.test(error.message) || error.code === "PGRST204") {
      return {
        ok: false,
        error: "Apply migration 00278_photobooth_designs_link.sql first (needs approval).",
      };
    }
    return { ok: false, error: error.message };
  }
  rev();
  return { ok: true };
}
