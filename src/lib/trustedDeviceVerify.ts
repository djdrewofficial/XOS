/** Lookup + hash check for a trusted-device cookie. Safe for middleware
    (no next/headers, no server-only). A match means this browser was
    remembered for this user and has not been revoked or expired.

    After a successful DB verify (or a still-valid short proof cookie), middleware
    can skip the select until the proof expires. The touch RPC runs at most
    every 15 minutes — matching the DB write throttle — and is skipped on
    prefetch requests. */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  hashTrustedDeviceSecret,
  isMissingTrustedDeviceSchema,
  parseTrustedDeviceCookie,
  timingSafeEqualHex,
} from "@/lib/trustedDevice";
import {
  TRUSTED_DEVICE_PROOF_TTL_SEC,
  TRUSTED_DEVICE_TOUCH_INTERVAL_SEC,
  makeTrustedDeviceProof,
  readTrustedDeviceProof,
  signTrustedDeviceProof,
  trustedDeviceProofShouldTouch,
  type TrustedDeviceProof,
} from "@/lib/trustedDeviceProof";

function adminClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export type TrustedDeviceVerifyResult = {
  trusted: boolean;
  /** Signed proof cookie to set on the response (httpOnly). */
  proofValue?: string;
  proofMaxAge?: number;
  /** Clear a stale/invalid proof cookie. */
  clearProof?: boolean;
};

export type VerifyTrustedDeviceOptions = {
  /** Existing short-lived proof cookie from a prior verify. */
  proofCookie?: string;
  /** Prefetch / speculative requests: never call the touch RPC. */
  skipTouch?: boolean;
};

/**
 * True when the cookie names an active trusted device for this user.
 * Uses a short-lived signed proof cookie to avoid a DB round-trip on every
 * request; touches last_used_at at most every 15 minutes.
 */
export async function verifyTrustedDeviceCookie(
  cookieValue: string | undefined,
  userId: string,
  pepper: string | undefined,
  opts: VerifyTrustedDeviceOptions = {},
): Promise<TrustedDeviceVerifyResult> {
  if (!pepper || pepper.length < 16 || !userId) return { trusted: false, clearProof: true };
  const parts = parseTrustedDeviceCookie(cookieValue);
  if (!parts) return { trusted: false, clearProof: true };

  const cached = await readTrustedDeviceProof(opts.proofCookie, pepper, userId, parts.deviceId);
  if (cached) {
    return finishWithProof(cached, pepper, opts.skipTouch === true, /*fromCache*/ true);
  }

  let expected: string;
  try {
    expected = await hashTrustedDeviceSecret(parts.secret, pepper);
  } catch {
    return { trusted: false, clearProof: true };
  }

  const admin = adminClient();
  if (!admin) return { trusted: false, clearProof: true };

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
    return { trusted: false, clearProof: true };
  }
  if (!data || data.revoked_at) return { trusted: false, clearProof: true };
  if (typeof data.expires_at !== "string" || Date.parse(data.expires_at) <= Date.now()) {
    return { trusted: false, clearProof: true };
  }
  if (typeof data.token_hash !== "string" || !timingSafeEqualHex(data.token_hash, expected)) {
    return { trusted: false, clearProof: true };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  // Prefetch-only verifies should still trigger a touch on the next real request.
  const touchAt = opts.skipTouch ? nowSec - TRUSTED_DEVICE_TOUCH_INTERVAL_SEC : nowSec;
  const proof = makeTrustedDeviceProof(userId, parts.deviceId, touchAt, nowSec);
  return finishWithProof(proof, pepper, opts.skipTouch === true, /*fromCache*/ false, admin, userId, parts.deviceId);
}

async function finishWithProof(
  proof: TrustedDeviceProof,
  pepper: string,
  skipTouch: boolean,
  fromCache: boolean,
  admin?: SupabaseClient | null,
  userId?: string,
  deviceId?: string,
): Promise<TrustedDeviceVerifyResult> {
  const nowSec = Math.floor(Date.now() / 1000);
  let nextProof = proof;
  // Always touch after a fresh DB hit (unless prefetch); from cache, only every 15 min.
  const shouldTouch = !skipTouch && (!fromCache || trustedDeviceProofShouldTouch(proof, nowSec));

  if (shouldTouch) {
    const client = admin ?? adminClient();
    if (client && (userId || proof.uid) && (deviceId || proof.did)) {
      // Best-effort; a touch failure must not block a valid device.
      await client
        .rpc("xos_trusted_device_touch", {
          p_id: deviceId ?? proof.did,
          p_user_id: userId ?? proof.uid,
        })
        .then(
          () => undefined,
          () => undefined,
        );
    }
    nextProof = makeTrustedDeviceProof(proof.uid, proof.did, nowSec, nowSec);
  } else if (!fromCache || proof.exp - nowSec < TRUSTED_DEVICE_PROOF_TTL_SEC / 3) {
    // Mint/refresh the short proof so the next burst of prefetches stays cached.
    nextProof = makeTrustedDeviceProof(proof.uid, proof.did, proof.touchAt, nowSec);
  } else {
    return { trusted: true };
  }

  try {
    const proofValue = await signTrustedDeviceProof(nextProof, pepper);
    return {
      trusted: true,
      proofValue,
      proofMaxAge: TRUSTED_DEVICE_PROOF_TTL_SEC,
    };
  } catch {
    return { trusted: true };
  }
}
