/** Short-lived signed proof that middleware already verified a trusted device
    for this user. Skips the staff_trusted_devices select on the next requests
    until the proof expires. Touch timing is tracked so xos_trusted_device_touch
    runs at most every 15 minutes from the edge, matching the DB write throttle. */

import { trustedDeviceCookieOptions } from "@/lib/trustedDevice";

export const TRUSTED_DEVICE_PROOF_COOKIE = "xos_trusted_device_proof";
/** How long a successful DB verify can be reused without another select. */
export const TRUSTED_DEVICE_PROOF_TTL_SEC = 90;
/** Match the DB function: only bump last_used_at this often. */
export const TRUSTED_DEVICE_TOUCH_INTERVAL_SEC = 15 * 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type TrustedDeviceProof = {
  v: 1;
  uid: string;
  did: string;
  /** Unix seconds when this proof expires. */
  exp: number;
  /** Unix seconds of the last touch RPC (or verify time if touch was skipped). */
  touchAt: number;
};

function bytesToB64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlToBytes(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

export async function signTrustedDeviceProof(proof: TrustedDeviceProof, secret: string): Promise<string> {
  if (proof.v !== 1 || !UUID.test(proof.uid) || !UUID.test(proof.did) || !Number.isFinite(proof.exp) || !Number.isFinite(proof.touchAt)) {
    throw new Error("bad trusted device proof");
  }
  const payload = bytesToB64url(new TextEncoder().encode(JSON.stringify(proof)));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(payload));
  return `${payload}.${bytesToB64url(new Uint8Array(sig))}`;
}

/** Verify signature, expiry, and that the proof belongs to this user + device. */
export async function readTrustedDeviceProof(
  token: string | undefined,
  secret: string | undefined,
  userId: string,
  deviceId: string,
): Promise<TrustedDeviceProof | null> {
  if (!token || !secret || secret.length < 16 || !UUID.test(userId) || !UUID.test(deviceId)) return null;
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!payload || !sig) return null;
  let ok = false;
  try {
    ok = await crypto.subtle.verify(
      "HMAC",
      await hmacKey(secret),
      b64urlToBytes(sig) as BufferSource,
      new TextEncoder().encode(payload),
    );
  } catch {
    return null;
  }
  if (!ok) return null;
  try {
    const json = JSON.parse(new TextDecoder().decode(b64urlToBytes(payload))) as Partial<TrustedDeviceProof>;
    if (json.v !== 1) return null;
    if (typeof json.uid !== "string" || typeof json.did !== "string") return null;
    if (typeof json.exp !== "number" || typeof json.touchAt !== "number") return null;
    if (!UUID.test(json.uid) || !UUID.test(json.did)) return null;
    if (json.uid !== userId || json.did !== deviceId) return null;
    if (json.exp * 1000 <= Date.now()) return null;
    return { v: 1, uid: json.uid, did: json.did, exp: json.exp, touchAt: json.touchAt };
  } catch {
    return null;
  }
}

export function trustedDeviceProofShouldTouch(proof: TrustedDeviceProof, nowSec = Math.floor(Date.now() / 1000)): boolean {
  return nowSec - proof.touchAt >= TRUSTED_DEVICE_TOUCH_INTERVAL_SEC;
}

export function makeTrustedDeviceProof(
  userId: string,
  deviceId: string,
  touchAtSec: number,
  nowSec = Math.floor(Date.now() / 1000),
): TrustedDeviceProof {
  return {
    v: 1,
    uid: userId,
    did: deviceId,
    exp: nowSec + TRUSTED_DEVICE_PROOF_TTL_SEC,
    touchAt: touchAtSec,
  };
}

export function trustedDeviceProofCookieOptions(maxAge = TRUSTED_DEVICE_PROOF_TTL_SEC) {
  return trustedDeviceCookieOptions(maxAge);
}

/** Next.js / browsers mark link prefetches; safe to skip the touch RPC and reuse
    a valid proof cookie. Enforcement on real navigations is unchanged. */
export function isPrefetchRequest(headers: Headers): boolean {
  const purpose = headers.get("purpose") ?? headers.get("Purpose") ?? "";
  const secPurpose = headers.get("sec-purpose") ?? headers.get("Sec-Purpose") ?? "";
  if (/prefetch/i.test(purpose) || /prefetch/i.test(secPurpose)) return true;
  if (headers.get("Next-Router-Prefetch") === "1") return true;
  if (headers.get("next-router-prefetch") === "1") return true;
  // Next.js App Router RSC prefetch often sends this without a document navigation.
  if (headers.get("Next-Router-Segment-Prefetch") === "1") return true;
  if (headers.get("next-router-segment-prefetch") === "1") return true;
  return false;
}
