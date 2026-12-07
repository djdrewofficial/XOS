"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getMe } from "@/lib/auth";
import {
  ensurePrepRun,
  regeneratePrepMatches,
  setPrepDecision,
  buildExportSelections,
  recordExport,
} from "@/lib/library/prep";

async function requirePrepAccess(eventId: string) {
  const supabase = await createClient();
  const me = await getMe(supabase);
  if (!me || me.accountType !== "staff" || !me.employeeId) {
    throw new Error("Not authorized.");
  }
  const isAdmin = me.role === "master_admin" || me.role === "admin";
  if (!isAdmin) {
    const { data: staff } = await supabase
      .from("event_staff")
      .select("id")
      .eq("event_id", eventId)
      .eq("employee_id", me.employeeId)
      .maybeSingle();
    if (!staff) throw new Error("You are not assigned to this event.");
  }
  return me;
}

export async function startOrSelectPrepRun(eventId: string, deviceId: string) {
  const me = await requirePrepAccess(eventId);
  const admin = createAdminClient();
  const { data: device } = await admin
    .from("dj_library_devices")
    .select("id, employee_id, revoked_at")
    .eq("id", deviceId)
    .maybeSingle();
  if (!device || device.revoked_at) throw new Error("Device not found.");
  const isAdmin = me.role === "master_admin" || me.role === "admin";
  if (!isAdmin && device.employee_id !== me.employeeId) {
    throw new Error("That computer belongs to another DJ.");
  }
  const prepRunId = await ensurePrepRun(admin, {
    eventId,
    employeeId: device.employee_id as string,
    deviceId,
  });
  await regeneratePrepMatches(admin, prepRunId);
  revalidatePath(`/prep/${eventId}`);
  return { prepRunId };
}

export async function rematchPrep(eventId: string, prepRunId: string) {
  await requirePrepAccess(eventId);
  const admin = createAdminClient();
  await regeneratePrepMatches(admin, prepRunId);
  revalidatePath(`/prep/${eventId}`);
}

export async function decidePrepSong(
  eventId: string,
  prepRunId: string,
  planningSongId: string,
  decision: "pick" | "skip" | "missing",
  trackId?: string | null,
) {
  await requirePrepAccess(eventId);
  const admin = createAdminClient();
  await setPrepDecision(admin, { prepRunId, planningSongId, decision, trackId });
  revalidatePath(`/prep/${eventId}`);
}

export async function prepareExportPayload(
  eventId: string,
  prepRunId: string,
  format: "serato_crate" | "m3u8",
  name: string,
) {
  const me = await requirePrepAccess(eventId);
  const admin = createAdminClient();
  const { data: run } = await admin
    .from("dj_prep_runs")
    .select("id, device_id, employee_id")
    .eq("id", prepRunId)
    .maybeSingle();
  if (!run) throw new Error("Prep run not found.");
  const selections = await buildExportSelections(admin, prepRunId);
  const exportId = await recordExport(admin, {
    prepRunId,
    format,
    name,
    selections,
    deviceId: run.device_id as string,
    tokenId: null,
  });
  revalidatePath(`/prep/${eventId}`);
  return {
    exportId,
    format,
    name,
    deviceId: run.device_id as string,
    employeeId: me.employeeId,
    selections,
  };
}
