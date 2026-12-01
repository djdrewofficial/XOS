import "server-only";

import { cookies } from "next/headers";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MFA_EMAIL_COOKIE, sessionIdFromAccessToken } from "@/lib/mfaStepUpCookie";
import { MFA_PASSKEY_COOKIE } from "@/lib/passkeyStepUpCookie";
import { isOwnerEmail } from "@/lib/permissions";
import { permCacheSecret } from "@/lib/permSnapshot";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { sessionIsStrong } from "@/lib/strongAuthServer";
import {
  TRUSTED_DEVICE_COOKIE,
  TRUSTED_DEVICE_MAX_PER_USER,
  TRUSTED_DEVICE_TTL_SEC,
  cleanTrustedDeviceName,
  defaultTrustedDeviceName,
  formatTrustedDeviceCookie,
  hashTrustedDeviceSecret,
  isMissingTrustedDeviceSchema,
  mintTrustedDeviceSecret,
  parseTrustedDeviceCookie,
  truncateUserAgent,
  trustedDeviceCookieOptions,
  type TrustedDeviceSummary,
} from "@/lib/trustedDevice";

export type TrustedDeviceResult = { ok: true } | { ok: false; error: string };

type StaffCtx = {
  admin: SupabaseClient;
  supabase: SupabaseClient;
  userId: string;
  sessionId: string;
};

async function staffContext(): Promise<{ ok: true; ctx: StaffCtx } | { ok: false; error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error || !user?.email) return { ok: false, error: "You need to be signed in again." };
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const sessionId = sessionIdFromAccessToken(session?.access_token);
  if (!sessionId || session?.user.id !== user.id) return { ok: false, error: "You need to be signed in again." };

  let admin: SupabaseClient;
  try {
    admin = createAdminClient();
  } catch {
    return { ok: false, error: "Trusted devices aren't available right now." };
  }

  const { data: emp, error: empErr } = await admin.from("employees").select("id").eq("auth_user_id", user.id).maybeSingle();
  if (empErr) return { ok: false, error: "Couldn't confirm this staff login. Try again." };
  if (!emp && !isOwnerEmail(user.email)) return { ok: false, error: "Trusted devices are for staff sign-in." };

  return { ok: true, ctx: { admin, supabase, userId: user.id, sessionId } };
}

function pepper(): string | undefined {
  return permCacheSecret();
}

/** Create a trusted-device row and set the cookie. Caller must already be strongly verified. */
export async function rememberTrustedDeviceForRequest(request: Request): Promise<TrustedDeviceResult> {
  const { impersonationBlockResult } = await import("@/lib/impersonationServer");
  const blocked = await impersonationBlockResult();
  if (blocked) return blocked;
  const session = await staffContext();
  if (!session.ok) return session;
  const { ctx } = session;

  const strong = await sessionIsStrong({ supabase: ctx.supabase, userId: ctx.userId, sessionId: ctx.sessionId });
  if (!strong) {
    return { ok: false, error: "Verify with your passkey or a code first, then remember this device." };
  }

  const secretPepper = pepper();
  if (!secretPepper) return { ok: false, error: "Trusted devices aren't available right now." };

  const userAgent = request.headers.get("user-agent");
  const name = cleanTrustedDeviceName(null, defaultTrustedDeviceName(userAgent));
  const secret = mintTrustedDeviceSecret();
  let tokenHash: string;
  try {
    tokenHash = await hashTrustedDeviceSecret(secret, secretPepper);
  } catch {
    return { ok: false, error: "Couldn't remember this device. Try again." };
  }

  const expiresAt = new Date(Date.now() + TRUSTED_DEVICE_TTL_SEC * 1000).toISOString();

  // Cap active devices. Revoke the oldest when at the limit.
  const { data: active, error: listErr } = await ctx.admin
    .from("staff_trusted_devices")
    .select("id, created_at")
    .eq("user_id", ctx.userId)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: true });
  if (listErr) {
    if (isMissingTrustedDeviceSchema(listErr.message)) {
      return {
        ok: false,
        error: "Trusted devices need a one-time database setup. Ask an admin to run migration 00243_staff_trusted_devices.sql.",
      };
    }
    console.error("trusted device list:", listErr.code ?? "", listErr.message);
    return { ok: false, error: "Couldn't remember this device. Try again." };
  }
  const rows = active ?? [];
  if (rows.length >= TRUSTED_DEVICE_MAX_PER_USER) {
    const overflow = rows.length - TRUSTED_DEVICE_MAX_PER_USER + 1;
    const toRevoke = rows.slice(0, overflow).map((row) => row.id as string);
    await ctx.admin
      .from("staff_trusted_devices")
      .update({ revoked_at: new Date().toISOString() })
      .eq("user_id", ctx.userId)
      .in("id", toRevoke);
  }

  const { data: inserted, error: insertErr } = await ctx.admin
    .from("staff_trusted_devices")
    .insert({
      user_id: ctx.userId,
      token_hash: tokenHash,
      name,
      user_agent: truncateUserAgent(userAgent),
      expires_at: expiresAt,
      last_used_at: new Date().toISOString(),
    })
    .select("id")
    .maybeSingle();

  if (insertErr || !inserted?.id) {
    if (insertErr && isMissingTrustedDeviceSchema(insertErr.message)) {
      return {
        ok: false,
        error: "Trusted devices need a one-time database setup. Ask an admin to run migration 00243_staff_trusted_devices.sql.",
      };
    }
    if (insertErr) console.error("trusted device insert:", insertErr.code ?? "", insertErr.message);
    return { ok: false, error: "Couldn't remember this device. Try again." };
  }

  const jar = await cookies();
  jar.set(
    TRUSTED_DEVICE_COOKIE,
    formatTrustedDeviceCookie(inserted.id as string, secret),
    trustedDeviceCookieOptions(TRUSTED_DEVICE_TTL_SEC),
  );
  return { ok: true };
}

export async function listTrustedDevicesForCurrentUser(): Promise<{ ready: boolean; devices: TrustedDeviceSummary[] }> {
  const session = await staffContext();
  if (!session.ok) return { ready: true, devices: [] };
  const { ctx } = session;
  const jar = await cookies();
  const current = parseTrustedDeviceCookie(jar.get(TRUSTED_DEVICE_COOKIE)?.value);

  const { data, error } = await ctx.admin
    .from("staff_trusted_devices")
    .select("id, name, created_at, last_used_at, expires_at, revoked_at")
    .eq("user_id", ctx.userId)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("last_used_at", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false });

  if (error) return { ready: !isMissingTrustedDeviceSchema(error.message), devices: [] };

  return {
    ready: true,
    devices: (data ?? []).map((row) => ({
      id: row.id as string,
      name: row.name as string,
      createdAt: row.created_at as string,
      lastUsedAt: (row.last_used_at as string | null) ?? null,
      expiresAt: row.expires_at as string,
      current: current?.deviceId === row.id,
    })),
  };
}

export async function revokeTrustedDeviceForSession(id: string): Promise<TrustedDeviceResult> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, error: "That device isn't on this account." };
  const { impersonationBlockResult } = await import("@/lib/impersonationServer");
  const blocked = await impersonationBlockResult();
  if (blocked) return blocked;
  const session = await staffContext();
  if (!session.ok) return session;
  const { ctx } = session;

  const { data, error } = await ctx.admin
    .from("staff_trusted_devices")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", id)
    .eq("user_id", ctx.userId)
    .is("revoked_at", null)
    .select("id");

  if (error) {
    if (isMissingTrustedDeviceSchema(error.message)) {
      return { ok: false, error: "Trusted devices need a one-time database setup first." };
    }
    console.error("trusted device revoke:", error.code ?? "", error.message);
    return { ok: false, error: "Couldn't revoke that device. Try again." };
  }
  if (!data?.length) return { ok: false, error: "That device isn't on this account." };

  const jar = await cookies();
  const current = parseTrustedDeviceCookie(jar.get(TRUSTED_DEVICE_COOKIE)?.value);
  if (current?.deviceId === id) {
    jar.set(TRUSTED_DEVICE_COOKIE, "", trustedDeviceCookieOptions(0));
  }
  return { ok: true };
}

export async function revokeAllTrustedDevicesForSession(): Promise<TrustedDeviceResult> {
  const session = await staffContext();
  if (!session.ok) return session;
  const { ctx } = session;

  const { error } = await ctx.admin
    .from("staff_trusted_devices")
    .update({ revoked_at: new Date().toISOString() })
    .eq("user_id", ctx.userId)
    .is("revoked_at", null);

  if (error) {
    if (isMissingTrustedDeviceSchema(error.message)) {
      return { ok: false, error: "Trusted devices need a one-time database setup first." };
    }
    console.error("trusted device revoke all:", error.code ?? "", error.message);
    return { ok: false, error: "Couldn't revoke trusted devices. Try again." };
  }

  const jar = await cookies();
  jar.set(TRUSTED_DEVICE_COOKIE, "", trustedDeviceCookieOptions(0));
  return { ok: true };
}

/** Used after a password change so a stolen remembered browser cannot stay trusted. */
export async function revokeAllTrustedDevicesForUser(admin: SupabaseClient, userId: string): Promise<void> {
  const { error } = await admin
    .from("staff_trusted_devices")
    .update({ revoked_at: new Date().toISOString() })
    .eq("user_id", userId)
    .is("revoked_at", null);
  if (error && !isMissingTrustedDeviceSchema(error.message)) {
    console.error("trusted device revoke on password change:", error.code ?? "", error.message);
  }
  try {
    const jar = await cookies();
    jar.set(TRUSTED_DEVICE_COOKIE, "", trustedDeviceCookieOptions(0));
  } catch {
    // Server Components cannot write cookies; the password-change action can.
  }
}

/** Clear only the short-lived MFA proofs. Keep the trusted-device cookie so a
    later Email / Google / Apple sign-in on this browser can skip the passkey
    prompt while trust is still valid. */
export async function clearSessionProofCookiesOnly(): Promise<void> {
  try {
    const jar = await cookies();
    const gone = trustedDeviceCookieOptions(0);
    jar.set(MFA_EMAIL_COOKIE, "", gone);
    jar.set(MFA_PASSKEY_COOKIE, "", gone);
  } catch {
    // ignore
  }
}
