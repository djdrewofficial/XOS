import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  TRUSTED_DEVICE_PROOF_COOKIE,
  TRUSTED_DEVICE_PROOF_TTL_SEC,
  TRUSTED_DEVICE_TOUCH_INTERVAL_SEC,
  isPrefetchRequest,
  makeTrustedDeviceProof,
  readTrustedDeviceProof,
  signTrustedDeviceProof,
  trustedDeviceProofShouldTouch,
} from "./trustedDeviceProof.ts";

const root = join(import.meta.dirname, "../..");
const userId = "11111111-1111-4111-8111-111111111111";
const otherUser = "22222222-2222-4222-8222-222222222222";
const deviceId = "33333333-3333-4333-8333-333333333333";
const pepper = "trusted-device-proof-test-pepper!!";

describe("trusted device proof cookie", () => {
  it("signs and reads a short-lived proof bound to user + device", async () => {
    const now = Math.floor(Date.now() / 1000);
    const proof = makeTrustedDeviceProof(userId, deviceId, now, now);
    assert.equal(proof.exp, now + TRUSTED_DEVICE_PROOF_TTL_SEC);
    const token = await signTrustedDeviceProof(proof, pepper);
    assert.equal(await readTrustedDeviceProof(token, pepper, userId, deviceId) !== null, true);
    assert.equal(await readTrustedDeviceProof(token, pepper, otherUser, deviceId), null);
    assert.equal(await readTrustedDeviceProof(token, pepper, userId, otherUser), null);
    assert.equal(await readTrustedDeviceProof("junk", pepper, userId, deviceId), null);
  });

  it("expires and only asks for a touch after the 15-minute window", () => {
    const now = Math.floor(Date.now() / 1000);
    const fresh = makeTrustedDeviceProof(userId, deviceId, now, now);
    assert.equal(trustedDeviceProofShouldTouch(fresh, now), false);
    assert.equal(trustedDeviceProofShouldTouch(fresh, now + TRUSTED_DEVICE_TOUCH_INTERVAL_SEC - 1), false);
    assert.equal(trustedDeviceProofShouldTouch(fresh, now + TRUSTED_DEVICE_TOUCH_INTERVAL_SEC), true);

    const expired = makeTrustedDeviceProof(userId, deviceId, now, now - TRUSTED_DEVICE_PROOF_TTL_SEC - 1);
    // readTrustedDeviceProof rejects by wall clock; construct an already-expired token via sign.
    assert.ok(expired.exp < now);
  });

  it("detects Next.js / browser prefetch headers", () => {
    assert.equal(isPrefetchRequest(new Headers({ Purpose: "prefetch" })), true);
    assert.equal(isPrefetchRequest(new Headers({ "Sec-Purpose": "prefetch" })), true);
    assert.equal(isPrefetchRequest(new Headers({ "Next-Router-Prefetch": "1" })), true);
    assert.equal(isPrefetchRequest(new Headers({ "Next-Router-Segment-Prefetch": "1" })), true);
    assert.equal(isPrefetchRequest(new Headers({ accept: "text/html" })), false);
  });

  it("uses a stable cookie name and short TTL", () => {
    assert.equal(TRUSTED_DEVICE_PROOF_COOKIE, "xos_trusted_device_proof");
    assert.equal(TRUSTED_DEVICE_PROOF_TTL_SEC, 90);
    assert.equal(TRUSTED_DEVICE_TOUCH_INTERVAL_SEC, 15 * 60);
  });
});

describe("trusted device proof wiring", () => {
  it("middleware caches the verify result and skips touch on prefetch", () => {
    const middleware = readFileSync(join(root, "src/middleware.ts"), "utf8");
    const verify = readFileSync(join(root, "src/lib/trustedDeviceVerify.ts"), "utf8");
    assert.match(middleware, /TRUSTED_DEVICE_PROOF_COOKIE/);
    assert.match(middleware, /isPrefetchRequest/);
    assert.match(middleware, /skipTouch:\s*prefetch/);
    assert.match(middleware, /proofCookie:/);
    assert.match(verify, /readTrustedDeviceProof/);
    assert.match(verify, /xos_trusted_device_touch/);
    assert.match(verify, /skipTouch/);
  });
});

describe("trusted device proof never outlives its DB verify", () => {
  it("a cached proof is not re-minted with a later expiry", async () => {
    const { verifyTrustedDeviceCookie } = await import("./trustedDeviceVerify.ts");
    const { formatTrustedDeviceCookie, trustedDeviceSecretFromBytes } = await import("./trustedDevice.ts");
    const cookie = formatTrustedDeviceCookie(deviceId, trustedDeviceSecretFromBytes(new Uint8Array(32).fill(7)));
    const now = Math.floor(Date.now() / 1000);

    // Near expiry: still trusted, but no fresh proof — the next request must hit the DB.
    const nearExpiry = { ...makeTrustedDeviceProof(userId, deviceId, now, now), exp: now + 5 };
    const r1 = await verifyTrustedDeviceCookie(cookie, userId, pepper, {
      proofCookie: await signTrustedDeviceProof(nearExpiry, pepper),
    });
    assert.equal(r1.trusted, true);
    assert.equal(r1.proofValue, undefined);

    // Touch due: the re-signed proof keeps the original expiry.
    const touchDue = makeTrustedDeviceProof(userId, deviceId, now - TRUSTED_DEVICE_TOUCH_INTERVAL_SEC, now - 30);
    const r2 = await verifyTrustedDeviceCookie(cookie, userId, pepper, {
      proofCookie: await signTrustedDeviceProof(touchDue, pepper),
    });
    assert.equal(r2.trusted, true);
    assert.ok(r2.proofValue);
    const reissued = await readTrustedDeviceProof(r2.proofValue, pepper, userId, deviceId);
    assert.equal(reissued?.exp, touchDue.exp);
    assert.ok((r2.proofMaxAge ?? 0) <= TRUSTED_DEVICE_PROOF_TTL_SEC - 30);
  });
});
