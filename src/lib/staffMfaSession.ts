import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { sessionIdFromAccessToken } from "@/lib/mfaStepUpCookie";
import { TWO_FA_REQUIRED_ROLES, type Role } from "@/lib/permissions";

/** A proof is bound to one Supabase session id, so it ends when that session
    does (sign-out / revocation). The apps can't re-prompt mid-session the way
    the web /2fa redirect does, so a short TTL would 403 a signed-in DJ hours
    later. The cap only bounds abandoned rows. */
export const STAFF_MFA_SESSION_TTL_SEC = 400 * 24 * 60 * 60;

/** PostgREST / Postgres codes for "00256 not applied yet" (missing table or function). */
const MISSING_OBJECT_CODES = new Set(["PGRST202", "PGRST205", "42883", "42P01"]);

export type StaffMfaMethod = "sso" | "email" | "passkey" | "totp";

/** Record that this Supabase session finished a second factor (or SSO that
    already passed the web MFA gate). service_role only — the table has no
    authenticated policies. */
export async function recordStaffMfaSession(input: {
  userId: string;
  sessionId: string;
  method: StaffMfaMethod;
  ttlSec?: number;
  admin?: SupabaseClient;
}): Promise<void> {
  const admin = input.admin ?? createAdminClient();
  const ttl = input.ttlSec ?? STAFF_MFA_SESSION_TTL_SEC;
  const expires = new Date(Date.now() + ttl * 1000).toISOString();
  await admin.from("staff_mfa_sessions").upsert(
    {
      session_id: input.sessionId,
      user_id: input.userId,
      method: input.method,
      verified_at: new Date().toISOString(),
      expires_at: expires,
    },
    { onConflict: "session_id" },
  );
}

export type StaffMfaCheck =
  | { ok: true; reason: "aal2" | "recorded" | "grandfathered" | "not_required" }
  | { ok: false; reason: "missing" | "unknown_session" };

/** True when this Bearer session may call staff /api/mobile/* endpoints.
    Couples never hit this helper (requireMobileStaffModule rejects them first).
    Until staff_mfa_rollout.grandfather_until every staff session is accepted,
    so the live apps (the couple app's staff mode has no MFA step yet) keep
    working while they ship one. */
export async function staffSessionHasMfa(input: {
  supabase: SupabaseClient;
  accessToken: string;
  userId: string;
  role: Role;
  admin?: SupabaseClient;
}): Promise<StaffMfaCheck> {
  if (!TWO_FA_REQUIRED_ROLES.has(input.role)) return { ok: true, reason: "not_required" };

  // Bearer clients hold no stored session, so the JWT must be passed in or
  // supabase-js reports currentLevel null and TOTP (aal2) sessions look bare.
  try {
    const { data: aal } = await input.supabase.auth.mfa.getAuthenticatorAssuranceLevel(input.accessToken);
    if (aal?.currentLevel === "aal2") return { ok: true, reason: "aal2" };
  } catch {
    /* fall through to recorded / grandfathered proofs */
  }

  const sessionId = sessionIdFromAccessToken(input.accessToken);
  if (!sessionId) return { ok: false, reason: "unknown_session" };

  const admin = input.admin ?? createAdminClient();
  const now = new Date().toISOString();
  const { data: row } = await admin
    .from("staff_mfa_sessions")
    .select("session_id")
    .eq("session_id", sessionId)
    .eq("user_id", input.userId)
    .gt("expires_at", now)
    .maybeSingle();
  if (row) return { ok: true, reason: "recorded" };

  const { data: grandpa, error: grandpaError } = await admin.rpc("xos_staff_session_grandfathered", {
    p_session_id: sessionId,
    p_user_id: input.userId,
  });
  if (grandpa === true) return { ok: true, reason: "grandfathered" };
  // Code deployed before the migration: nothing is enforced yet, same as before 00256.
  if (grandpaError?.code && MISSING_OBJECT_CODES.has(grandpaError.code)) return { ok: true, reason: "grandfathered" };

  return { ok: false, reason: "missing" };
}
