import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { hashSecret, looksLikeDeviceToken, secretsEqual } from "./crypto";
import type { LibraryScope } from "./shared";

export type LibraryDeviceAuth = {
  tokenId: string;
  deviceId: string;
  employeeId: string;
  scopes: LibraryScope[];
};

export function bearerFromRequest(req: Request): string | null {
  const auth = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  return m?.[1]?.trim() || null;
}

export async function authenticateLibraryDevice(
  admin: SupabaseClient,
  rawToken: string | null,
): Promise<
  | { ok: true; auth: LibraryDeviceAuth }
  | { ok: false; status: number; error: string }
> {
  if (!rawToken || !looksLikeDeviceToken(rawToken)) {
    return { ok: false, status: 401, error: "invalid_token" };
  }
  const hash = hashSecret(rawToken);
  const { data: token, error } = await admin
    .from("dj_library_device_tokens")
    .select("id, device_id, scopes, expires_at, revoked_at, token_hash")
    .eq("token_hash", hash)
    .maybeSingle();
  if (error || !token) {
    return { ok: false, status: 401, error: "invalid_token" };
  }
  if (!secretsEqual(token.token_hash as string, hash)) {
    return { ok: false, status: 401, error: "invalid_token" };
  }
  if (token.revoked_at) {
    return { ok: false, status: 401, error: "token_revoked" };
  }
  if (token.expires_at && new Date(token.expires_at as string).getTime() <= Date.now()) {
    return { ok: false, status: 401, error: "token_expired" };
  }

  const { data: device } = await admin
    .from("dj_library_devices")
    .select("id, employee_id, revoked_at")
    .eq("id", token.device_id)
    .maybeSingle();
  if (!device || device.revoked_at) {
    return { ok: false, status: 401, error: "device_revoked" };
  }
  const { data: employee } = await admin
    .from("employees")
    .select("id, is_active")
    .eq("id", device.employee_id as string)
    .maybeSingle();
  if (!employee || employee.is_active === false) {
    return { ok: false, status: 401, error: "employee_inactive" };
  }

  await admin
    .from("dj_library_device_tokens")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", token.id);
  await admin
    .from("dj_library_devices")
    .update({ last_seen_at: new Date().toISOString() })
    .eq("id", device.id);

  return {
    ok: true,
    auth: {
      tokenId: token.id as string,
      deviceId: device.id as string,
      employeeId: device.employee_id as string,
      scopes: (token.scopes as LibraryScope[]) ?? [],
    },
  };
}

export function requireScope(
  auth: LibraryDeviceAuth,
  scope: LibraryScope,
): boolean {
  return auth.scopes.includes(scope);
}
