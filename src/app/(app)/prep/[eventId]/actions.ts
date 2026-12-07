"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getMe } from "@/lib/auth";
import {
  ensurePrepRun,
  loadPrepRunForCaller,
  regeneratePrepMatches,
  setPrepDecision,
  buildExportSelections,
  recordExport,
  type PrepCaller,
} from "@/lib/library/prep";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireUuid(value: unknown, label: string): string {
  if (typeof value !== "string" || !UUID_RE.test(value)) throw new Error(`Invalid ${label}.`);
  return value;
}

async function requirePrepAccess(eventIdRaw: unknown): Promise<{ eventId: string; caller: PrepCaller }> {
  const eventId = requireUuid(eventIdRaw, "event");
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
  return { eventId, caller: { employeeId: me.employeeId, isAdmin } };
}

export async function startOrSelectPrepRun(eventIdRaw: string, deviceIdRaw: string) {
  const { eventId, caller } = await requirePrepAccess(eventIdRaw);
  const deviceId = requireUuid(deviceIdRaw, "device");
  const admin = createAdminClient();
  const { data: device } = await admin
    .from("dj_library_devices")
    .select("id, employee_id, revoked_at")
    .eq("id", deviceId)
    .maybeSingle();
  if (!device || device.revoked_at) throw new Error("Device not found.");
  if (!caller.isAdmin && device.employee_id !== caller.employeeId) {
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

export async function rematchPrep(eventIdRaw: string, prepRunIdRaw: string) {
  const { eventId, caller } = await requirePrepAccess(eventIdRaw);
  const admin = createAdminClient();
  const run = await loadPrepRunForCaller(admin, caller, eventId, requireUuid(prepRunIdRaw, "prep run"));
  await regeneratePrepMatches(admin, run.id);
  revalidatePath(`/prep/${eventId}`);
}

export async function decidePrepSong(
  eventIdRaw: string,
  prepRunIdRaw: string,
  planningSongIdRaw: string,
  decision: "pick" | "skip" | "missing",
  trackIdRaw?: string | null,
) {
  const { eventId, caller } = await requirePrepAccess(eventIdRaw);
  const admin = createAdminClient();
  const run = await loadPrepRunForCaller(admin, caller, eventId, requireUuid(prepRunIdRaw, "prep run"));
  await setPrepDecision(admin, {
    run,
    planningSongId: requireUuid(planningSongIdRaw, "song"),
    decision,
    trackId: trackIdRaw ? requireUuid(trackIdRaw, "track") : null,
  });
  revalidatePath(`/prep/${eventId}`);
}

export async function prepareExportPayload(
  eventIdRaw: string,
  prepRunIdRaw: string,
  format: "serato_crate" | "m3u8",
  nameRaw: string,
) {
  const { eventId, caller } = await requirePrepAccess(eventIdRaw);
  if (format !== "serato_crate" && format !== "m3u8") throw new Error("Invalid format.");
  const name = String(nameRaw ?? "").trim().slice(0, 200);
  if (!name) throw new Error("Name required.");
  const admin = createAdminClient();
  const run = await loadPrepRunForCaller(admin, caller, eventId, requireUuid(prepRunIdRaw, "prep run"));
  const selections = await buildExportSelections(admin, run);
  const exportId = await recordExport(admin, {
    prepRunId: run.id,
    format,
    name,
    selections,
    deviceId: run.device_id,
    tokenId: null,
  });
  revalidatePath(`/prep/${eventId}`);
  return {
    exportId,
    format,
    name,
    deviceId: run.device_id,
    employeeId: caller.employeeId,
    selections,
  };
}
