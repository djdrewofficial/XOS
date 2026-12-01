/** Pure helpers for staff "Log in as" (impersonation).
    Cookie payload is HMAC-signed; actor session tokens are AES-GCM sealed in the
    audit row (service_role). No employee password, passkey, or 2FA is involved. */

import { createCipheriv, createDecipheriv, createHash, randomBytes, type CipherKey } from "node:crypto";

export const IMPERSONATION_COOKIE = "xos_impersonation";
/** How long a login-as session may last before Exit is required. */
export const IMPERSONATION_TTL_SEC = 2 * 60 * 60;

export const IMPERSONATION_BLOCKED_MESSAGE =
  "You're viewing XOS as another employee. Return to your account to send messages, contracts, or change login settings.";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type ImpersonationSnap = {
  v: 1;
  /** staff_impersonation_sessions.id */
  sid: string;
  actorUid: string;
  targetUid: string;
  actorEmpId: string | null;
  targetEmpId: string;
  actorLabel: string;
  targetLabel: string;
  exp: number;
};

export type ActorSessionTokens = {
  access_token: string;
  refresh_token: string;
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

function aesKey(secret: string): CipherKey {
  return createHash("sha256").update(`xos-impersonation-v1:${secret}`).digest();
}

export function impersonationCookieOptions(maxAge: number) {
  return {
    path: "/",
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    maxAge,
  };
}

export function employeeDisplayLabel(input: {
  first_name?: string | null;
  last_name?: string | null;
  stage_name?: string | null;
  email?: string | null;
}): string {
  const stage = (input.stage_name ?? "").trim();
  if (stage) return stage.slice(0, 200);
  const name = `${(input.first_name ?? "").trim()} ${(input.last_name ?? "").trim()}`.trim();
  if (name) return name.slice(0, 200);
  const email = (input.email ?? "").trim();
  if (email) return email.slice(0, 200);
  return "Employee";
}

/** Suffix for notes / logs written while viewing as someone else. */
export function impersonationAuditTag(actorLabel: string): string {
  const who = actorLabel.trim() || "an office admin";
  return `[via Log in as — ${who}]`;
}

export function loginAsUnavailableReason(input: {
  authUserId: string | null | undefined;
  isActive?: boolean | null;
  isSelf?: boolean;
}): string | null {
  if (input.isSelf) return "You're already signed in as this employee.";
  if (input.isActive === false) return "This employee is inactive — reactivate them before logging in as them.";
  if (!input.authUserId) return "No staff login yet — send an invite first.";
  return null;
}

export async function signImpersonationSnap(snap: ImpersonationSnap, secret: string): Promise<string> {
  if (snap.v !== 1) throw new Error("bad impersonation snap");
  if (!UUID.test(snap.sid) || !UUID.test(snap.actorUid) || !UUID.test(snap.targetUid) || !UUID.test(snap.targetEmpId)) {
    throw new Error("bad impersonation snap");
  }
  if (snap.actorEmpId && !UUID.test(snap.actorEmpId)) throw new Error("bad impersonation snap");
  if (!Number.isFinite(snap.exp)) throw new Error("bad impersonation snap");
  const payload = bytesToB64url(new TextEncoder().encode(JSON.stringify(snap)));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(payload));
  return `${payload}.${bytesToB64url(new Uint8Array(sig))}`;
}

export async function readImpersonationSnap(
  token: string | undefined,
  secret: string | undefined,
  currentUserId?: string,
): Promise<ImpersonationSnap | null> {
  if (!token || !secret || secret.length < 16) return null;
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
  let snap: ImpersonationSnap;
  try {
    snap = JSON.parse(new TextDecoder().decode(b64urlToBytes(payload))) as ImpersonationSnap;
  } catch {
    return null;
  }
  if (snap.v !== 1) return null;
  if (!UUID.test(snap.sid) || !UUID.test(snap.actorUid) || !UUID.test(snap.targetUid) || !UUID.test(snap.targetEmpId)) {
    return null;
  }
  if (snap.actorEmpId && !UUID.test(snap.actorEmpId)) return null;
  if (!Number.isFinite(snap.exp) || snap.exp * 1000 <= Date.now()) return null;
  if (typeof snap.actorLabel !== "string" || typeof snap.targetLabel !== "string") return null;
  if (currentUserId && snap.targetUid !== currentUserId) return null;
  return snap;
}

export function sealActorSession(tokens: ActorSessionTokens, secret: string): string {
  if (!tokens.access_token || !tokens.refresh_token) throw new Error("missing tokens");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", aesKey(secret), iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(tokens), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64")}.${tag.toString("base64")}.${enc.toString("base64")}`;
}

export function openActorSession(payload: string, secret: string): ActorSessionTokens | null {
  try {
    const [ivB, tagB, dataB] = String(payload ?? "").split(".");
    if (!ivB || !tagB || !dataB) return null;
    const decipher = createDecipheriv("aes-256-gcm", aesKey(secret), Buffer.from(ivB, "base64"));
    decipher.setAuthTag(Buffer.from(tagB, "base64"));
    const json = Buffer.concat([decipher.update(Buffer.from(dataB, "base64")), decipher.final()]).toString("utf8");
    const parsed = JSON.parse(json) as ActorSessionTokens;
    if (typeof parsed.access_token !== "string" || typeof parsed.refresh_token !== "string") return null;
    if (!parsed.access_token || !parsed.refresh_token) return null;
    return parsed;
  } catch {
    return null;
  }
}
