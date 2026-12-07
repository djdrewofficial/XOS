"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getMe } from "@/lib/auth";
import { createPairingCode, revokeDevice } from "@/lib/library/pairing";

async function requireLibraryStaff() {
  const supabase = await createClient();
  const me = await getMe(supabase);
  if (!me || me.accountType !== "staff" || !me.employeeId) {
    throw new Error("Not authorized.");
  }
  return me;
}

export async function generateLibraryPairingCode(deviceLabel: string) {
  const me = await requireLibraryStaff();
  const admin = createAdminClient();
  const result = await createPairingCode(
    admin,
    me.employeeId!,
    deviceLabel?.trim() || "Mac",
  );
  revalidatePath("/settings/library");
  return result;
}

export async function revokeLibraryDevice(deviceId: string) {
  const me = await requireLibraryStaff();
  const admin = createAdminClient();
  const { data: device } = await admin
    .from("dj_library_devices")
    .select("id, employee_id")
    .eq("id", deviceId)
    .maybeSingle();
  if (!device) throw new Error("Device not found.");
  const isAdmin = me.role === "master_admin" || me.role === "admin";
  if (!isAdmin && device.employee_id !== me.employeeId) {
    throw new Error("Not authorized.");
  }
  await revokeDevice(admin, deviceId);
  revalidatePath("/settings/library");
}
