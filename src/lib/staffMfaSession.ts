import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { sessionIdFromAccessToken } from "@/lib/mfaStepUpCookie";
import { TWO_FA_REQUIRED_ROLES, type Role } from "@/lib/permissions";

/** How long a recorded staff MFA proof lasts (matches web email/passkey cookies). */
export const STAFF_MFA_SESSION_TTL_SEC = 12 * 60 * 60;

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
    Existing sessions created before migration 00256 are grandfathered until
    staff_mfa_rollout.grandfather_until so the live staff app keeps working. */
export async function staffSessionHasMfa(input: {
  supabase: SupabaseClient;
  accessToken: string;
  userId: string;
  role: Role;
  admin?: SupabaseClient;
}): Promise<StaffMfaCheck> {
  if (!TWO_FA_REQUIRED_ROLES.has(input.role)) return { ok: true, reason: "not_required" };

  try {
    const { data: aal } = await input.supabase.auth.mfa.getAuthenticatorAssuranceLevel();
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

  const { data: grandpa } = await admin.rpc("xos_staff_session_grandfathered", {
    p_session_id: sessionId,
    p_user_id: input.userId,
  });
  if (grandpa === true) return { ok: true, reason: "grandfathered" };

  return { ok: false, reason: "missing" };
}
