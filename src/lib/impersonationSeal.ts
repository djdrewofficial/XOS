/** Node-only AES seal for the admin return-session blob.
    Keep this out of modules imported by Edge middleware (`src/middleware.ts`). */

import { createCipheriv, createDecipheriv, createHash, randomBytes, type CipherKey } from "node:crypto";
import type { ActorSessionTokens } from "@/lib/impersonation";

function aesKey(secret: string): CipherKey {
  return createHash("sha256").update(`xos-impersonation-v1:${secret}`).digest();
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
