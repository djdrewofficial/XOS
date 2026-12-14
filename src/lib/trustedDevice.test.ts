import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { decideMfaGate } from "./mfaGate.ts";
import {
  TRUSTED_DEVICE_COOKIE,
  TRUSTED_DEVICE_TTL_SEC,
  cleanTrustedDeviceName,
  defaultTrustedDeviceName,
  formatTrustedDeviceCookie,
  hashTrustedDeviceSecret,
  isMissingTrustedDeviceSchema,
  mintTrustedDeviceSecret,
  parseTrustedDeviceCookie,
  timingSafeEqualHex,
  truncateUserAgent,
} from "./trustedDevice.ts";
import { signMfaPasskeyStepUp, readMfaPasskeyStepUp } from "./passkeyStepUpCookie.ts";
import { signMfaEmailStepUp, readMfaEmailStepUp } from "./mfaStepUpCookie.ts";

const root = join(import.meta.dirname, "../..");
const userId = "11111111-1111-4111-8111-111111111111";
const otherUser = "22222222-2222-4222-8222-222222222222";
const deviceId = "33333333-3333-4333-8333-333333333333";
const pepper = "trusted-device-test-pepper-value";

describe("trusted device cookie format", () => {
  it("parses and formats deviceId.secret, and rejects junk", () => {
    const secret = mintTrustedDeviceSecret();
    const cookie = formatTrustedDeviceCookie(deviceId, secret);
    assert.equal(cookie.startsWith(`${deviceId}.`), true);
    assert.deepEqual(parseTrustedDeviceCookie(cookie), { deviceId, secret });
    assert.equal(parseTrustedDeviceCookie(undefined), null);
    assert.equal(parseTrustedDeviceCookie("not-a-cookie"), null);
    assert.equal(parseTrustedDeviceCookie(`${deviceId}.short`), null);
    assert.equal(parseTrustedDeviceCookie(`bad-id.${secret}`), null);
  });

  it("hashes with pepper and compares in constant time", async () => {
    const secret = mintTrustedDeviceSecret();
    const hash = await hashTrustedDeviceSecret(secret, pepper);
    assert.match(hash, /^[0-9a-f]{64}$/);
    assert.equal(timingSafeEqualHex(hash, hash), true);
    assert.equal(timingSafeEqualHex(hash, "0".repeat(64)), false);
    const other = await hashTrustedDeviceSecret(mintTrustedDeviceSecret(), pepper);
    assert.equal(timingSafeEqualHex(hash, other), false);
    await assert.rejects(() => hashTrustedDeviceSecret(secret, "short"), /bad trusted device hash/);
  });

  it("names a browser from the user agent and keeps custom names short", () => {
    assert.equal(defaultTrustedDeviceName("Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/120.0"), "Chrome on Mac");
    assert.equal(defaultTrustedDeviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 17) Safari/605"), "Safari on iPhone");
    assert.equal(defaultTrustedDeviceName("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:120) Firefox/120"), "Firefox on Windows");
    assert.equal(cleanTrustedDeviceName("  Drew's laptop \n", "Browser"), "Drew's laptop");
    assert.equal(cleanTrustedDeviceName("", "Chrome on Mac"), "Chrome on Mac");
    assert.equal(cleanTrustedDeviceName("x".repeat(200), "Browser").length, 80);
    assert.equal(truncateUserAgent("a".repeat(500))?.length, 300);
    assert.equal(truncateUserAgent(null), null);
  });

  it("uses a 30-day lifetime and a stable cookie name", () => {
    assert.equal(TRUSTED_DEVICE_COOKIE, "xos_trusted_device");
    assert.equal(TRUSTED_DEVICE_TTL_SEC, 30 * 24 * 60 * 60);
  });
});

describe("trusted device gate", () => {
  const base = {
    aalKnown: true,
    currentLevel: "aal1" as const,
    nextLevel: "aal1" as const,
    emailEnrolled: false,
    emailStepUp: false,
    passkeyEnrolled: true,
    passkeyStepUp: false,
    roleRequiresMfa: true,
  };

  it("allows a remembered device the same way a passkey proof does", () => {
    assert.equal(decideMfaGate({ ...base }), "challenge");
    assert.equal(decideMfaGate({ ...base, trustedDevice: true }), "allow");
    assert.equal(decideMfaGate({ ...base, passkeyStepUp: true, trustedDevice: false }), "allow");
    assert.equal(
      decideMfaGate({
        ...base,
        nextLevel: "aal2",
        emailEnrolled: true,
        trustedDevice: true,
      }),
      "allow",
    );
  });

  it("still challenges unknown browsers that have no short proof", () => {
    assert.equal(decideMfaGate({ ...base, trustedDevice: false }), "challenge");
    assert.equal(decideMfaGate({ ...base, passkeyEnrolled: false, emailEnrolled: true, emailStepUp: false }), "challenge");
  });
});

describe("v2 step-up cookies survive a new session id", () => {
  const secret = "step-up-cookie-test-secret!!";
  const sessionA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const sessionB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

  it("accepts a fresh passkey proof for the same user on a different session", async () => {
    const exp = Math.floor(Date.now() / 1000) + 60;
    const token = await signMfaPasskeyStepUp({ uid: userId, sid: sessionA, exp }, secret);
    assert.equal(await readMfaPasskeyStepUp(token, secret, userId, sessionA), true);
    assert.equal(await readMfaPasskeyStepUp(token, secret, userId, sessionB), true);
    assert.equal(await readMfaPasskeyStepUp(token, secret, otherUser, sessionA), false);
  });

  it("accepts a fresh email proof for the same user on a different session", async () => {
    const exp = Math.floor(Date.now() / 1000) + 60;
    const token = await signMfaEmailStepUp({ uid: userId, sid: sessionA, exp }, secret);
    assert.equal(await readMfaEmailStepUp(token, secret, userId, sessionB), true);
    assert.equal(await readMfaEmailStepUp(token, secret, otherUser, sessionA), false);
  });
});

describe("trusted device migration and wiring", () => {
  const sql = readFileSync(join(root, "supabase/migrations/00243_staff_trusted_devices.sql"), "utf8");

  it("stores a hash, not the secret, and keeps the table off the browser", () => {
    assert.match(sql, /token_hash text not null/);
    assert.doesNotMatch(sql, /\bsecret text\b/);
    assert.match(sql, /enable row level security/);
    assert.match(sql, /revoke all on table public\.staff_trusted_devices from public, anon, authenticated/);
    assert.match(sql, /grant select, insert, update, delete on table public\.staff_trusted_devices to service_role/);
    assert.match(sql, /xos_trusted_device_touch/);
    assert.match(sql, /interval '15 minutes'/);
    assert.doesNotMatch(sql, /grant execute on function public\.xos_trusted_device_touch[\s\S]*to authenticated/);
  });

  it("is wired through the gate, challenge screen, security page, and password change", () => {
    const middleware = readFileSync(join(root, "src/middleware.ts"), "utf8");
    const challenge = readFileSync(join(root, "src/app/2fa/page.tsx"), "utf8");
    const security = readFileSync(join(root, "src/app/(app)/account/security/page.tsx"), "utf8");
    const account = readFileSync(join(root, "src/app/(app)/account/actions.ts"), "utf8");
    const server = readFileSync(join(root, "src/lib/trustedDeviceServer.ts"), "utf8");
    assert.match(middleware, /verifyTrustedDeviceCookie/);
    assert.match(middleware, /TRUSTED_DEVICE_COOKIE/);
    assert.match(middleware, /TRUSTED_DEVICE_PROOF_COOKIE/);
    assert.match(middleware, /skipTouch:\s*prefetch/);
    assert.match(challenge, /Remember this device/);
    assert.match(challenge, /rememberThisDevice/);
    assert.match(security, /TrustedDevicesManager/);
    const manager = readFileSync(join(root, "src/components/TrustedDevicesManager.tsx"), "utf8");
    assert.match(manager, /00243_staff_trusted_devices/);
    assert.match(account, /revokeAllTrustedDevicesForUser/);
    assert.match(server, /TRUSTED_DEVICE_TTL_SEC/);
    assert.equal(isMissingTrustedDeviceSchema("Could not find the table public.staff_trusted_devices"), true);
    assert.equal(isMissingTrustedDeviceSchema("Could not find the user"), false);
  });

  it("keeps the trusted-device cookie on local sign-out of short proofs", () => {
    const passkeyServer = readFileSync(join(root, "src/lib/passkeyServer.ts"), "utf8");
    assert.match(passkeyServer, /jar\.set\(MFA_PASSKEY_COOKIE,\s*""/);
    assert.doesNotMatch(passkeyServer, /jar\.set\(TRUSTED_DEVICE_COOKIE,\s*""/);
    const clearOnly = readFileSync(join(root, "src/lib/trustedDeviceServer.ts"), "utf8");
    assert.match(clearOnly, /Keep the trusted-device cookie/);
  });
});
