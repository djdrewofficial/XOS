/** Lookup + hash check for a trusted-device cookie. Safe for middleware
    (no next/headers, no server-only). A match means this browser was
    remembered for this user and has not been revoked or expired. */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  hashTrustedDeviceSecret,
  isMissingTrustedDeviceSchema,
  parseTrustedDeviceCookie,
  timingSafeEqualHex,
} from "@/lib/trustedDevice";

function adminClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * True when the cookie names an active trusted device for this user.
 * Touches last_used_at at most every 15 minutes (DB function).
 */
export async function verifyTrustedDeviceCookie(
  cookieValue: string | undefined,
  userId: string,
  pepper: string | undefined,
): Promise<boolean> {
  if (!pepper || pepper.length < 16 || !userId) return false;
  const parts = parseTrustedDeviceCookie(cookieValue);
  if (!parts) return false;

  let expected: string;
  try {
    expected = await hashTrustedDeviceSecret(parts.secret, pepper);
  } catch {
    return false;
  }

  const admin = adminClient();
  if (!admin) return false;

  const { data, error } = await admin
    .from("staff_trusted_devices")
    .select("id, token_hash, expires_at, revoked_at")
    .eq("id", parts.deviceId)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    if (!isMissingTrustedDeviceSchema(error.message)) {
      console.error("trusted device lookup:", error.code ?? "", error.message);
    }
    return false;
  }
  if (!data || data.revoked_at) return false;
  if (typeof data.expires_at !== "string" || Date.parse(data.expires_at) <= Date.now()) return false;
  if (typeof data.token_hash !== "string" || !timingSafeEqualHex(data.token_hash, expected)) return false;

  // Best-effort; a touch failure must not block a valid device.
  await admin.rpc("xos_trusted_device_touch", { p_id: parts.deviceId, p_user_id: userId }).then(
    () => undefined,
    () => undefined,
  );
  return true;
}
