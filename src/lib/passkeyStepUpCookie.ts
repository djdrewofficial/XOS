/** HttpOnly proof that this staff browser finished a passkey ceremony.
    A passkey sign-in is fully verified on its own, including when the account
    also has an authenticator or a text code.

    v2 binds to the Supabase user id only (not the session id). Access-token
    refresh and a new session on the same day no longer drop a still-valid
    12-hour proof. The person must still hold a live Supabase session cookie.
    The same server secret as the email second factor signs the payload. */

export const MFA_PASSKEY_COOKIE = "xos_mfa_passkey";
export const MFA_PASSKEY_STEPUP_TTL_SEC = 12 * 60 * 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type StepUpPayloadV2 = {
  v: 2;
  method: "passkey";
  uid: string;
  exp: number;
};

/** Legacy shape. Still accepted so an in-flight 12-hour cookie keeps working. */
type StepUpPayloadV1 = {
  v: 1;
  method: "passkey";
  uid: string;
  sid: string;
  exp: number;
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

/** `sid` is accepted for call-site compatibility and ignored in the v2 payload. */
export async function signMfaPasskeyStepUp(
  input: { uid: string; sid?: string; exp: number },
  secret: string,
): Promise<string> {
  if (!UUID.test(input.uid) || !Number.isFinite(input.exp)) {
    throw new Error("bad step-up");
  }
  const payload = bytesToB64url(
    new TextEncoder().encode(JSON.stringify({ v: 2, method: "passkey", uid: input.uid, exp: input.exp } satisfies StepUpPayloadV2)),
  );
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(payload));
  return `${payload}.${bytesToB64url(new Uint8Array(sig))}`;
}

/** True when the cookie is signed, unexpired, and bound to this user.
    `sessionId` is unused for v2; kept so call sites stay stable. v1 cookies
    still require a matching session id. */
export async function readMfaPasskeyStepUp(
  token: string | undefined,
  secret: string | undefined,
  userId: string,
  sessionId?: string | null,
): Promise<boolean> {
  if (!token || !secret || secret.length < 16 || !UUID.test(userId)) return false;
  const dot = token.indexOf(".");
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!payload || !sig) return false;
  let ok = false;
  try {
    ok = await crypto.subtle.verify(
      "HMAC",
      await hmacKey(secret),
      b64urlToBytes(sig) as BufferSource,
      new TextEncoder().encode(payload),
    );
  } catch {
    return false;
  }
  if (!ok) return false;
  try {
    const body = JSON.parse(new TextDecoder().decode(b64urlToBytes(payload))) as {
      v?: number;
      method?: string;
      uid?: string;
      sid?: string;
      exp?: number;
    };
    if (body.method !== "passkey") return false;
    if (typeof body.exp !== "number" || body.exp < Date.now() / 1000) return false;
    if (body.uid !== userId) return false;
    if (body.v === 2) return true;
    if (body.v === 1) {
      if (!sessionId || body.sid !== sessionId) return false;
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
