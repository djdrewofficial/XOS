import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const DEVICE_TOKEN_PREFIX = "xos_lib_";
const PAIR_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function hashSecret(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

export function secretsEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function generateDeviceToken(): { raw: string; hash: string; prefix: string } {
  const raw = DEVICE_TOKEN_PREFIX + randomBytes(32).toString("base64url");
  return { raw, hash: hashSecret(raw), prefix: raw.slice(0, 12) };
}

export function looksLikeDeviceToken(raw: string): boolean {
  return raw.startsWith(DEVICE_TOKEN_PREFIX) && raw.length >= DEVICE_TOKEN_PREFIX.length + 20;
}

/** Human-typable pairing code: XXXX-XXXX */
export function generatePairingCode(): { raw: string; hash: string; prefix: string } {
  let body = "";
  const bytes = randomBytes(8);
  for (let i = 0; i < 8; i++) {
    body += PAIR_CODE_ALPHABET[bytes[i]! % PAIR_CODE_ALPHABET.length];
  }
  const raw = `${body.slice(0, 4)}-${body.slice(4)}`;
  return { raw, hash: hashSecret(raw.toUpperCase()), prefix: raw.slice(0, 4) };
}

export function normalizePairingCode(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, "").toUpperCase().replace(/^(.{4})(.+)$/, "$1-$2");
}

export function sha256Json(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) out[key] = sortValue(obj[key]);
    return out;
  }
  return value;
}
