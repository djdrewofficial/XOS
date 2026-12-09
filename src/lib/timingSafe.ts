import { timingSafeEqual } from "crypto";

/** Constant-time string compare (false when lengths differ). */
export function timingSafeEqualString(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** `Authorization` header equals `Bearer <secret>`. */
export function bearerMatchesSecret(header: string | null, secret: string | null | undefined): boolean {
  if (!secret || !header) return false;
  return timingSafeEqualString(header, `Bearer ${secret}`);
}

/** Raw header value equals the secret (e.g. `x-xos-key`). */
export function headerMatchesSecret(value: string | null, secret: string | null | undefined): boolean {
  if (!secret || !value) return false;
  return timingSafeEqualString(value, secret);
}
