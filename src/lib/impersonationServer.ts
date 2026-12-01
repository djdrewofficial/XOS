import "server-only";

import { cookies } from "next/headers";
import { cache } from "react";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import {
  IMPERSONATION_BLOCKED_MESSAGE,
  IMPERSONATION_COOKIE,
  IMPERSONATION_TTL_SEC,
  employeeDisplayLabel,
  impersonationAuditTag,
  impersonationCookieOptions,
  loginAsUnavailableReason,
  readImpersonationSnap,
  signImpersonationSnap,
  type ImpersonationSnap,
} from "@/lib/impersonation";
import { openActorSession, sealActorSession } from "@/lib/impersonationSeal";
import { MFA_EMAIL_COOKIE } from "@/lib/mfaStepUpCookie";
import { MFA_PASSKEY_COOKIE } from "@/lib/passkeyStepUpCookie";
import { PERM_COOKIE, permCacheSecret } from "@/lib/permSnapshot";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export type ImpersonationResult = { ok: true } | { ok: false; error: string };

export type ActiveImpersonation = {
  sessionId: string;
  actorLabel: string;
  targetLabel: string;
  actorEmpId: string | null;
  targetEmpId: string;
  actorUid: string;
  targetUid: string;
  auditTag: string;
};

function cookieGone() {
  return impersonationCookieOptions(0);
}

async function clearGateCookies(): Promise<void> {
  try {
    const jar = await cookies();
    const gone = cookieGone();
    jar.set(MFA_EMAIL_COOKIE, "", gone);
    jar.set(MFA_PASSKEY_COOKIE, "", gone);
    jar.set(PERM_COOKIE, "", gone);
  } catch {
    // Server Components cannot write cookies.
  }
}

async function clearImpersonationCookie(): Promise<void> {
  try {
    const jar = await cookies();
    jar.set(IMPERSONATION_COOKIE, "", cookieGone());
  } catch {
    // Server Components cannot write cookies.
  }
}

async function expireSupabaseAuthCookies(): Promise<void> {
  try {
    const jar = await cookies();
    for (const cookie of jar.getAll()) {
      if (!cookie.name.startsWith("sb-") || !cookie.name.includes("-auth-token")) continue;
      jar.set(cookie.name, "", { path: "/", maxAge: 0, sameSite: "lax", httpOnly: false });
    }
  } catch {
    // ignore
  }
}

async function signOutLocalSession(supabase: SupabaseClient): Promise<void> {
  try {
    await supabase.auth.signOut({ scope: "local" });
  } catch {
    // Still drop cookies below.
  }
  await expireSupabaseAuthCookies();
  await clearGateCookies();
}

/** Open a real Supabase session for the target without using their password,
    passkey, or 2FA. Magic-link token is created and consumed on the server only. */
async function mintTargetSession(
  admin: SupabaseClient,
  user: User,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!user.email) return { ok: false, error: "That employee login has no email." };
  const { data: link, error: linkErr } = await admin.auth.admin.generateLink({
    type: "magiclink",
    email: user.email,
  });
  const tokenHash = link?.properties?.hashed_token ?? "";
  if (linkErr || !tokenHash) {
    return { ok: false, error: "Couldn't open that staff session. Try again." };
  }

  const supabase = await createClient();
  const { data: verified, error: verifyErr } = await supabase.auth.verifyOtp({
    token_hash: tokenHash,
    type: "magiclink",
  });
  if (verifyErr || !verified.session || verified.user?.id !== user.id) {
    await signOutLocalSession(supabase);
    return { ok: false, error: "Couldn't open that staff session. Try again." };
  }
  return { ok: true };
}

/** Current login-as state for this browser (cookie + matching auth user). */
export const getActiveImpersonation = cache(async function getActiveImpersonation(): Promise<ActiveImpersonation | null> {
  const secret = permCacheSecret();
  if (!secret) return null;
  let raw: string | undefined;
  try {
    const jar = await cookies();
    raw = jar.get(IMPERSONATION_COOKIE)?.value;
  } catch {
    // No request cookie store (cron / background) → not impersonating.
    return null;
  }
  const snap = await readImpersonationSnap(raw, secret);
  if (!snap) return null;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || user.id !== snap.targetUid) return null;

  return {
    sessionId: snap.sid,
    actorLabel: snap.actorLabel,
    targetLabel: snap.targetLabel,
    actorEmpId: snap.actorEmpId,
    targetEmpId: snap.targetEmpId,
    actorUid: snap.actorUid,
    targetUid: snap.targetUid,
    auditTag: impersonationAuditTag(snap.actorLabel),
  };
});

/** Throws when the browser is in a login-as session. Use before outbound / auth mutations. */
export async function assertNotImpersonating(): Promise<void> {
  const active = await getActiveImpersonation();
  if (active) throw new Error(IMPERSONATION_BLOCKED_MESSAGE);
}

/** Soft form for Result-returning helpers. */
export async function impersonationBlockResult(): Promise<{ ok: false; error: string } | null> {
  const active = await getActiveImpersonation();
  if (!active) return null;
  return { ok: false, error: IMPERSONATION_BLOCKED_MESSAGE };
}

export async function isImpersonating(): Promise<boolean> {
  return (await getActiveImpersonation()) != null;
}

/** Middleware helper: valid cookie bound to this auth user means MFA is already
    satisfied by the admin who started login-as (do not stamp trusted-device / passkey). */
export async function impersonationSatisfiesMfa(
  cookieValue: string | undefined,
  userId: string,
): Promise<boolean> {
  const snap = await readImpersonationSnap(cookieValue, permCacheSecret(), userId);
  return snap != null;
}

export async function startImpersonation(targetEmployeeId: string): Promise<ImpersonationResult> {
  const secret = permCacheSecret();
  if (!secret) return { ok: false, error: "Log in as isn't available right now." };

  // Lazy-load auth helpers so unit tests that exercise booking helpers / outbox
  // blocks do not pull next/navigation through getMe at module load time.
  const { getMe } = await import("@/lib/auth");
  const { requireOffice } = await import("@/lib/fieldStaff");
  const { accessAtLeast } = await import("@/lib/permissions");

  const supabase = await createClient();
  const me = await getMe(supabase);
  if (!me || me.accountType !== "staff") return { ok: false, error: "Not authorized." };
  try {
    requireOffice(me);
  } catch {
    return { ok: false, error: "Not authorized." };
  }
  // Same gate as invite / reset / deactivate: employees module edit.
  if (!accessAtLeast(me.can["employees"] ?? "none", "edit")) {
    return { ok: false, error: "Not authorized." };
  }

  if (await getActiveImpersonation()) {
    return { ok: false, error: "You're already viewing as another employee. Return to your account first." };
  }

  const {
    data: { user: actorUser },
  } = await supabase.auth.getUser();
  const {
    data: { session: actorSession },
  } = await supabase.auth.getSession();
  if (!actorUser || !actorSession?.access_token || !actorSession.refresh_token) {
    return { ok: false, error: "You need to be signed in again." };
  }

  let admin: SupabaseClient;
  try {
    admin = createAdminClient();
  } catch {
    return { ok: false, error: "Log in as isn't available right now." };
  }

  const { data: target, error: targetErr } = await admin
    .from("employees")
    .select("id, first_name, last_name, stage_name, email, auth_user_id, is_active")
    .eq("id", targetEmployeeId)
    .maybeSingle();
  if (targetErr || !target) return { ok: false, error: "Employee not found." };

  const unavailable = loginAsUnavailableReason({
    authUserId: target.auth_user_id,
    isActive: target.is_active,
    isSelf: Boolean(me.employeeId && me.employeeId === target.id) || actorUser.id === target.auth_user_id,
  });
  if (unavailable) return { ok: false, error: unavailable };

  const { data: targetAuth, error: authErr } = await admin.auth.admin.getUserById(target.auth_user_id as string);
  if (authErr || !targetAuth.user?.email) {
    return { ok: false, error: "That staff login isn't available." };
  }

  const { data: actorEmp } = me.employeeId
    ? await admin.from("employees").select("id, first_name, last_name, stage_name, email").eq("id", me.employeeId).maybeSingle()
    : { data: null };

  const actorLabel = actorEmp
    ? employeeDisplayLabel(actorEmp)
    : (actorUser.email ?? "Office admin").slice(0, 200);
  const targetLabel = employeeDisplayLabel(target);

  // Close any prior open rows for this actor (crashed browser / abandoned session).
  await admin
    .from("staff_impersonation_sessions")
    .update({ ended_at: new Date().toISOString(), end_reason: "replaced", actor_session_cipher: null })
    .eq("actor_auth_user_id", actorUser.id)
    .is("ended_at", null);

  let cipher: string;
  try {
    cipher = sealActorSession(
      { access_token: actorSession.access_token, refresh_token: actorSession.refresh_token },
      secret,
    );
  } catch {
    return { ok: false, error: "Couldn't prepare the return session. Try again." };
  }

  const { data: row, error: insertErr } = await admin
    .from("staff_impersonation_sessions")
    .insert({
      actor_employee_id: me.employeeId,
      actor_auth_user_id: actorUser.id,
      target_employee_id: target.id,
      target_auth_user_id: target.auth_user_id,
      actor_label: actorLabel,
      target_label: targetLabel,
      actor_session_cipher: cipher,
    })
    .select("id")
    .single();
  if (insertErr || !row?.id) {
    console.error("impersonation insert error:", insertErr?.code ?? "", insertErr?.message ?? "");
    return { ok: false, error: "Couldn't start Log in as. Apply migration 00245 if it isn't live yet." };
  }

  // Drop the actor's short MFA/perm proofs for this browser, then mint the target.
  // Trusted-device cookie stays (bound to actor uid; ignored while target session is active).
  await clearGateCookies();
  const minted = await mintTargetSession(admin, targetAuth.user);
  if (!minted.ok) {
    await admin
      .from("staff_impersonation_sessions")
      .update({ ended_at: new Date().toISOString(), end_reason: "failed_restore", actor_session_cipher: null })
      .eq("id", row.id);
    return minted;
  }

  const snap: ImpersonationSnap = {
    v: 1,
    sid: row.id as string,
    actorUid: actorUser.id,
    targetUid: target.auth_user_id as string,
    actorEmpId: me.employeeId,
    targetEmpId: target.id as string,
    actorLabel,
    targetLabel,
    exp: Math.floor(Date.now() / 1000) + IMPERSONATION_TTL_SEC,
  };

  try {
    const jar = await cookies();
    jar.set(IMPERSONATION_COOKIE, await signImpersonationSnap(snap, secret), impersonationCookieOptions(IMPERSONATION_TTL_SEC));
    // Ensure we did not leave an actor passkey/email proof that could confuse the gate.
    jar.set(MFA_EMAIL_COOKIE, "", cookieGone());
    jar.set(MFA_PASSKEY_COOKIE, "", cookieGone());
    jar.set(PERM_COOKIE, "", cookieGone());
  } catch {
    await signOutLocalSession(await createClient());
    await admin
      .from("staff_impersonation_sessions")
      .update({ ended_at: new Date().toISOString(), end_reason: "failed_restore", actor_session_cipher: null })
      .eq("id", row.id);
    return { ok: false, error: "Couldn't finish Log in as. Try again." };
  }

  return { ok: true };
}

export async function endImpersonation(opts?: { reason?: "returned" | "signed_out" }): Promise<ImpersonationResult> {
  const secret = permCacheSecret();
  if (!secret) return { ok: false, error: "Couldn't return to your account right now." };

  const jar = await cookies();
  const snap = await readImpersonationSnap(jar.get(IMPERSONATION_COOKIE)?.value, secret);
  if (!snap) {
    await clearImpersonationCookie();
    return { ok: false, error: "You're not viewing as another employee." };
  }

  let admin: SupabaseClient;
  try {
    admin = createAdminClient();
  } catch {
    return { ok: false, error: "Couldn't return to your account right now." };
  }

  const { data: row } = await admin
    .from("staff_impersonation_sessions")
    .select("id, actor_session_cipher, ended_at, actor_auth_user_id, target_auth_user_id")
    .eq("id", snap.sid)
    .maybeSingle();

  const supabase = await createClient();
  const {
    data: { user: current },
  } = await supabase.auth.getUser();

  // End only this browser's target session (local). Never global-sign-out the employee.
  await signOutLocalSession(supabase);
  await clearImpersonationCookie();

  const reason = opts?.reason ?? "returned";
  if (!row || row.ended_at) {
    return { ok: false, error: "That Log in as session already ended. Sign in again if needed." };
  }
  if (current && current.id !== row.target_auth_user_id && current.id !== row.actor_auth_user_id) {
    await admin
      .from("staff_impersonation_sessions")
      .update({ ended_at: new Date().toISOString(), end_reason: reason, actor_session_cipher: null })
      .eq("id", row.id);
    return { ok: false, error: "Couldn't restore your account from this browser." };
  }

  const tokens = row.actor_session_cipher ? openActorSession(row.actor_session_cipher as string, secret) : null;
  await admin
    .from("staff_impersonation_sessions")
    .update({ ended_at: new Date().toISOString(), end_reason: reason, actor_session_cipher: null })
    .eq("id", row.id);

  if (!tokens) {
    return { ok: false, error: "Couldn't restore your account. Sign in again." };
  }

  const restoreClient = await createClient();
  const { data: restored, error: restoreErr } = await restoreClient.auth.setSession({
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
  });
  if (restoreErr || !restored.session || restored.user?.id !== snap.actorUid) {
    await signOutLocalSession(restoreClient);
    await admin
      .from("staff_impersonation_sessions")
      .update({ end_reason: "failed_restore" })
      .eq("id", row.id);
    return { ok: false, error: "Couldn't restore your account. Sign in again." };
  }

  // Admin already passed MFA before Log in as. Re-stamp a short user-bound
  // proof so Exit does not bounce them through /2fa. Does not enroll factors
  // or write a trusted device for anyone.
  try {
    const { MFA_PASSKEY_STEPUP_TTL_SEC, signMfaPasskeyStepUp } = await import("@/lib/passkeyStepUpCookie");
    const jar = await cookies();
    jar.set(
      MFA_PASSKEY_COOKIE,
      await signMfaPasskeyStepUp(
        {
          uid: snap.actorUid,
          exp: Math.floor(Date.now() / 1000) + MFA_PASSKEY_STEPUP_TTL_SEC,
        },
        secret,
      ),
      impersonationCookieOptions(MFA_PASSKEY_STEPUP_TTL_SEC),
    );
    jar.set(PERM_COOKIE, "", cookieGone());
  } catch {
    // Restore already succeeded; a missing proof only means a /2fa prompt.
  }
  return { ok: true };
}
