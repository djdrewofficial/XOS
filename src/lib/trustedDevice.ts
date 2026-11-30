/** Trusted / remembered staff browsers.
 *
 * After a passkey or other strong verification, the person can opt in. The
 * browser keeps an HttpOnly cookie (`deviceId.secret`). The database stores
 * only a peppered SHA-256 of the secret. A stolen cookie alone is not enough
 * without a valid Supabase session for that same user; revoking the row ends
 * trust on the next gate check.
 *
 * Lifetime: 30 days from the moment they choose "Remember this device".
 * Change TRUSTED_DEVICE_TTL_SEC to adjust. */

export const TRUSTED_DEVICE_COOKIE = "xos_trusted_device";
/** How long a remembered browser stays trusted. Drew can change this. */
export const TRUSTED_DEVICE_TTL_SEC = 30 * 24 * 60 * 60;
export const TRUSTED_DEVICE_MAX_PER_USER = 20;
export const TRUSTED_DEVICE_NAME_MAX = 80;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SECRET_B64URL = /^[A-Za-z0-9_-]{32,128}$/;

export type TrustedDeviceSummary = {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  /** True when the cookie on this request matches this row. */
  current: boolean;
};

export type TrustedDeviceCookieParts = {
  deviceId: string;
  secret: string;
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

/** Parse `deviceId.secret` from the cookie. Rejects junk without throwing. */
export function parseTrustedDeviceCookie(value: string | undefined | null): TrustedDeviceCookieParts | null {
  if (!value) return null;
  const dot = value.indexOf(".");
  if (dot <= 0) return null;
  const deviceId = value.slice(0, dot);
  const secret = value.slice(dot + 1);
  if (!UUID.test(deviceId) || !SECRET_B64URL.test(secret)) return null;
  return { deviceId, secret };
}

export function formatTrustedDeviceCookie(deviceId: string, secret: string): string {
  if (!UUID.test(deviceId) || !SECRET_B64URL.test(secret)) {
    throw new Error("bad trusted device cookie");
  }
  return `${deviceId}.${secret}`;
}

/** 32 random bytes as base64url. Safe for cookie + hashing. */
export function mintTrustedDeviceSecret(randomBytes: Uint8Array = crypto.getRandomValues(new Uint8Array(32))): string {
  if (randomBytes.length < 32) throw new Error("trusted device secret too short");
  return bytesToB64url(randomBytes.subarray(0, 32));
}

/** Peppered SHA-256 hex. Needs the same server secret the step-up cookies use. */
export async function hashTrustedDeviceSecret(secret: string, pepper: string): Promise<string> {
  if (!SECRET_B64URL.test(secret) || pepper.length < 16) {
    throw new Error("bad trusted device hash input");
  }
  const data = new TextEncoder().encode(`xos-trust:${pepper}:${secret}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time hex compare. Lengths must match. */
export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function isMissingTrustedDeviceSchema(message: string): boolean {
  return /staff_trusted_devices|xos_trusted_device_/i.test(message);
}

/** Approximate label from a User-Agent. Kept short for the security list. */
export function defaultTrustedDeviceName(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  let browser = "Browser";
  if (/Edg\//.test(ua)) browser = "Edge";
  else if (/Chrome\//.test(ua) && !/Edg\//.test(ua)) browser = "Chrome";
  else if (/Safari\//.test(ua) && !/Chrome\//.test(ua)) browser = "Safari";
  else if (/Firefox\//.test(ua)) browser = "Firefox";

  let device = "computer";
  if (/iPhone/.test(ua)) device = "iPhone";
  else if (/iPad/.test(ua)) device = "iPad";
  else if (/Android/.test(ua)) device = "Android";
  else if (/Macintosh|Mac OS/.test(ua)) device = "Mac";
  else if (/Windows/.test(ua)) device = "Windows";
  else if (/Linux/.test(ua)) device = "Linux";

  const name = `${browser} on ${device}`;
  return name.slice(0, TRUSTED_DEVICE_NAME_MAX);
}

export function cleanTrustedDeviceName(value: unknown, fallback: string): string {
  const base = fallback.trim().slice(0, TRUSTED_DEVICE_NAME_MAX) || "This browser";
  if (typeof value !== "string") return base;
  const trimmed = value.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  if (!trimmed) return base;
  return trimmed.slice(0, TRUSTED_DEVICE_NAME_MAX);
}

export function truncateUserAgent(userAgent: string | null | undefined): string | null {
  if (!userAgent) return null;
  const trimmed = userAgent.replace(/[\r\n]+/g, " ").trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 300);
}

export function trustedDeviceCookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge,
  };
}

/** Exported for tests that need to rebuild a cookie payload without Web Crypto random. */
export function trustedDeviceSecretFromBytes(bytes: Uint8Array): string {
  return bytesToB64url(bytes);
}

export function decodeTrustedDeviceSecretForTest(secret: string): Uint8Array {
  return b64urlToBytes(secret);
}
