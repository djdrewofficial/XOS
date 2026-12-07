import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  generateDeviceToken,
  generatePairingCode,
  hashSecret,
  normalizePairingCode,
  secretsEqual,
} from "./crypto";
import { LIBRARY_SCOPES } from "./shared";

const PAIR_TTL_MS = 15 * 60 * 1000;

export async function createPairingCode(
  admin: SupabaseClient,
  employeeId: string,
  deviceLabel: string,
): Promise<{ code: string; expiresAt: string }> {
  const { raw, hash, prefix } = generatePairingCode();
  const expiresAt = new Date(Date.now() + PAIR_TTL_MS).toISOString();
  const { error } = await admin.from("dj_library_pairing_codes").insert({
    employee_id: employeeId,
    code_hash: hash,
    code_prefix: prefix,
    device_label: deviceLabel.trim() || "Mac",
    expires_at: expiresAt,
  });
  if (error) throw new Error(error.message);
  return { code: raw, expiresAt };
}

export async function exchangePairingCode(
  admin: SupabaseClient,
  codeRaw: string,
  opts: { hostname?: string; appVersion?: string } = {},
): Promise<
  | {
      ok: true;
      deviceId: string;
      token: string;
      tokenPrefix: string;
      employeeId: string;
      label: string;
    }
  | { ok: false; status: number; error: string }
> {
  const normalized = normalizePairingCode(codeRaw);
  if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(normalized)) {
    return { ok: false, status: 400, error: "invalid_code" };
  }
  const hash = hashSecret(normalized);
  const { data: row } = await admin
    .from("dj_library_pairing_codes")
    .select("id, employee_id, code_hash, device_label, expires_at, consumed_at")
    .eq("code_hash", hash)
    .maybeSingle();

  if (!row || !secretsEqual(row.code_hash as string, hash)) {
    return { ok: false, status: 401, error: "invalid_code" };
  }
  if (row.consumed_at) {
    return { ok: false, status: 401, error: "code_consumed" };
  }
  if (new Date(row.expires_at as string).getTime() <= Date.now()) {
    return { ok: false, status: 401, error: "code_expired" };
  }

  const { data: device, error: deviceErr } = await admin
    .from("dj_library_devices")
    .insert({
      employee_id: row.employee_id,
      label: row.device_label,
      platform: "macos",
      hostname: opts.hostname ?? null,
      app_version: opts.appVersion ?? null,
      last_seen_at: new Date().toISOString(),
    })
    .select("id, label, employee_id")
    .single();
  if (deviceErr || !device) {
    return { ok: false, status: 500, error: deviceErr?.message ?? "device_create_failed" };
  }

  const token = generateDeviceToken();
  const { error: tokenErr } = await admin.from("dj_library_device_tokens").insert({
    device_id: device.id,
    token_prefix: token.prefix,
    token_hash: token.hash,
    scopes: [...LIBRARY_SCOPES],
  });
  if (tokenErr) {
    return { ok: false, status: 500, error: tokenErr.message };
  }

  await admin
    .from("dj_library_pairing_codes")
    .update({
      consumed_at: new Date().toISOString(),
      consumed_device_id: device.id,
    })
    .eq("id", row.id);

  return {
    ok: true,
    deviceId: device.id as string,
    token: token.raw,
    tokenPrefix: token.prefix,
    employeeId: device.employee_id as string,
    label: device.label as string,
  };
}

export async function revokeDevice(
  admin: SupabaseClient,
  deviceId: string,
): Promise<void> {
  const now = new Date().toISOString();
  await admin.from("dj_library_devices").update({ revoked_at: now, updated_at: now }).eq("id", deviceId);
  await admin
    .from("dj_library_device_tokens")
    .update({ revoked_at: now })
    .eq("device_id", deviceId)
    .is("revoked_at", null);
}
