import "server-only";

import { cookies } from "next/headers";
import { cache } from "react";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import {
  IMPERSONATION_BLOCKED_MESSAGE,
  IMPERSONATION_COOKIE,
  IMPERSONATION_MARK_COOKIE,
  IMPERSONATION_MARK_TTL_SEC,
  IMPERSONATION_TTL_SEC,
  employeeDisplayLabel,
  impersonationAuditTag,
  impersonationCookieOptions,
  loginAsUnavailableReason,
  readImpersonationMark,
  readImpersonationSnap,
  signImpersonationMark,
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

type EndReason = "returned" | "replaced" | "expired" | "failed_restore" | "signed_out";

type AuditRow = {
  id: string;
  actor_session_cipher: string | null;
  ended_at: string | null;
  actor_auth_user_id: string;
  target_auth_user_id: string;
  actor_label?: string | null;
  target_label?: string | null;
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

async function clearImpersonationCookies(): Promise<void> {
  try {
    const jar = await cookies();
    const gone = cookieGone();
    jar.set(IMPERSONATION_COOKIE, "", gone);
    jar.set(IMPERSONATION_MARK_COOKIE, "", gone);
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

async function stampActorMfaProof(actorUid: string, secret: string): Promise<void> {
  try {
    const { MFA_PASSKEY_STEPUP_TTL_SEC, signMfaPasskeyStepUp } = await import("@/lib/passkeyStepUpCookie");
    const jar = await cookies();
    jar.set(
      MFA_PASSKEY_COOKIE,
      await signMfaPasskeyStepUp(
        {
          uid: actorUid,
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
}

/**
 * Open a real Supabase session for the target without using their password,
 * passkey, or 2FA. `auth.admin.generateLink({ type: "magiclink" })` only
 * mints properties (including hashed_token) for a custom sender — Supabase
 * does not email the employee. The hashed token is consumed here with
 * verifyOtp and is never emailed, SMS'd, logged, or returned to the browser.
 */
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

/** Current login-as state for this browser (short snap cookie + matching auth user). */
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
  await reconcileStaleImpersonation();
  const active = await getActiveImpersonation();
  if (active) throw new Error(IMPERSONATION_BLOCKED_MESSAGE);
}

/** Soft form for Result-returning helpers. */
export async function impersonationBlockResult(): Promise<{ ok: false; error: string } | null> {
  await reconcileStaleImpersonation();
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

async function restoreFromAuditRow(
  admin: SupabaseClient,
  row: AuditRow,
  secret: string,
  reason: EndReason,
  expectedActorUid?: string,
): Promise<ImpersonationResult> {
  const supabase = await createClient();
  // End only this browser's target session (local). Never global-sign-out the employee.
  await signOutLocalSession(supabase);
  await clearImpersonationCookies();

  if (row.ended_at) {
    return { ok: false, error: "That Log in as session already ended. Sign in again if needed." };
  }

  const actorUid = expectedActorUid ?? row.actor_auth_user_id;
  const tokens = row.actor_session_cipher ? openActorSession(row.actor_session_cipher, secret) : null;

  await admin
    .from("staff_impersonation_sessions")
    .update({
      ended_at: new Date().toISOString(),
      end_reason: tokens ? reason : "failed_restore",
      actor_session_cipher: null,
    })
    .eq("id", row.id);

  if (!tokens) {
    return { ok: false, error: "Couldn't restore your account. Sign in again." };
  }

  const restoreClient = await createClient();
  const { data: restored, error: restoreErr } = await restoreClient.auth.setSession({
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
  });
  if (restoreErr || !restored.session || restored.user?.id !== actorUid) {
    await signOutLocalSession(restoreClient);
    await admin.from("staff_impersonation_sessions").update({ end_reason: "failed_restore" }).eq("id", row.id);
    return { ok: false, error: "Couldn't restore your account. Sign in again." };
  }

  await stampActorMfaProof(actorUid, secret);
  return { ok: true };
}

/**
 * If this browser is still the open audit row's target but the short snap is
 * gone/expired/invalid, restore the admin (or local-sign-out). Never leave an
 * unbannered employee session from a stale login-as.
 */
export async function reconcileStaleImpersonation(): Promise<ImpersonationResult | null> {
  const secret = permCacheSecret();
  if (!secret) return null;

  let snapRaw: string | undefined;
  let markRaw: string | undefined;
  try {
    const jar = await cookies();
    snapRaw = jar.get(IMPERSONATION_COOKIE)?.value;
    markRaw = jar.get(IMPERSONATION_MARK_COOKIE)?.value;
  } catch {
    return null;
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    if (snapRaw || markRaw) await clearImpersonationCookies();
    return null;
  }

  const snap = await readImpersonationSnap(snapRaw, secret, user.id);
  if (snap) return null; // healthy login-as

  let admin: SupabaseClient;
  try {
    admin = createAdminClient();
  } catch {
    return null;
  }

  const mark = await readImpersonationMark(markRaw, secret, user.id);
  if (!mark) {
    // No browser-bound mark → treat as a normal session. Never restore admin
    // tokens from an open audit row alone (that would hijack a real employee
    // login on another device).
    if (snapRaw) await clearImpersonationCookies();
    return null;
  }

  const { data } = await admin
    .from("staff_impersonation_sessions")
    .select("id, actor_session_cipher, ended_at, actor_auth_user_id, target_auth_user_id")
    .eq("id", mark.sid)
    .maybeSingle();
  const row = (data as AuditRow | null) ?? null;

  if (!row || row.ended_at || row.target_auth_user_id !== user.id) {
    await clearImpersonationCookies();
    // Mark said we were in login-as, but the audit row is gone/wrong — do not
    // keep acting as the employee without a banner. Local sign-out only.
    await signOutLocalSession(supabase);
    return { ok: false, error: "That Log in as session already ended. Sign in again." };
  }

  return restoreFromAuditRow(admin, row, secret, "expired", mark.actorUid);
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

  await reconcileStaleImpersonation();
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
    jar.set(
      IMPERSONATION_MARK_COOKIE,
      await signImpersonationMark(
        {
          v: 1,
          sid: snap.sid,
          actorUid: snap.actorUid,
          targetUid: snap.targetUid,
          exp: Math.floor(Date.now() / 1000) + IMPERSONATION_MARK_TTL_SEC,
        },
        secret,
      ),
      impersonationCookieOptions(IMPERSONATION_MARK_TTL_SEC),
    );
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
    // Snap already expired — reconcile from mark / open audit row.
    const reconciled = await reconcileStaleImpersonation();
    if (reconciled) return reconciled;
    await clearImpersonationCookies();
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

  if (!row) {
    await clearImpersonationCookies();
    await signOutLocalSession(await createClient());
    return { ok: false, error: "That Log in as session already ended. Sign in again if needed." };
  }

  const reason = opts?.reason ?? "returned";
  return restoreFromAuditRow(admin, row as AuditRow, secret, reason, snap.actorUid);
}
