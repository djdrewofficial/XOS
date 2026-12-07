import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { parseIngestRequest } from "../../apps/library-scanner/shared/ingest";
import { hashSecret } from "./library/crypto";
import { authenticateLibraryDevice } from "./library/deviceAuth";
import { createPairingCode, exchangePairingCode, revokeDevice } from "./library/pairing";
import { createMemorySupabase } from "./library/testing/memorySupabase";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const EMP = "a0000000-0000-4000-8000-000000000001";

function seed(active = true) {
  return createMemorySupabase({ employees: [{ id: EMP, is_active: active }] });
}

describe("library pairing", () => {
  it("lets exactly one of two concurrent exchanges of the same code mint a token", async () => {
    const { client, db } = seed();
    const { code } = await createPairingCode(client, EMP, "Studio Mac");
    const [a, b] = await Promise.all([
      exchangePairingCode(client, code),
      exchangePairingCode(client, code),
    ]);
    assert.equal([a, b].filter((r) => r.ok).length, 1);
    assert.equal((db.tables.dj_library_device_tokens ?? []).length, 1);
    assert.equal((db.tables.dj_library_devices ?? []).length, 1);
  });

  it("rejects reuse, expiry, and codes of deactivated staff", async () => {
    const { client, db } = seed();
    const { code } = await createPairingCode(client, EMP, "Mac");
    assert.equal((await exchangePairingCode(client, code)).ok, true);
    const again = await exchangePairingCode(client, code);
    assert.equal(again.ok, false);

    const second = await createPairingCode(client, EMP, "Mac");
    const row = db.tables.dj_library_pairing_codes!.find((r) => r.code_hash === hashSecret(second.code))!;
    row.expires_at = new Date(Date.now() - 1000).toISOString();
    const expired = await exchangePairingCode(client, second.code);
    assert.equal(expired.ok, false);

    const inactive = seed(false);
    const third = await createPairingCode(inactive.client, EMP, "Mac");
    assert.equal((await exchangePairingCode(inactive.client, third.code)).ok, false);
    assert.equal((inactive.db.tables.dj_library_devices ?? []).length, 0);
  });

  it("stores only hashes of codes and tokens, and never a hostname", async () => {
    const { client, db } = seed();
    const { code } = await createPairingCode(client, EMP, "Mac");
    const res = await exchangePairingCode(client, code, { appVersion: "0.1.0" });
    assert.ok(res.ok);
    const dump = JSON.stringify(db.tables);
    assert.ok(!dump.includes(res.token), "raw token persisted");
    assert.ok(!dump.includes(code), "raw pairing code persisted");
    assert.equal(db.tables.dj_library_device_tokens![0]!.token_hash, hashSecret(res.token));
    assert.ok(!("hostname" in db.tables.dj_library_devices![0]!));
  });
});

describe("library device token auth", () => {
  async function paired() {
    const s = seed();
    const { code } = await createPairingCode(s.client, EMP, "Mac");
    const res = await exchangePairingCode(s.client, code);
    assert.ok(res.ok);
    return { ...s, token: res.token, deviceId: res.deviceId };
  }

  it("accepts a live token and binds it to the device owner", async () => {
    const { client, token, deviceId } = await paired();
    const auth = await authenticateLibraryDevice(client, token);
    assert.ok(auth.ok);
    assert.equal(auth.auth.deviceId, deviceId);
    assert.equal(auth.auth.employeeId, EMP);
  });

  it("rejects malformed, unknown, revoked, expired, and deactivated-owner tokens", async () => {
    assert.equal((await authenticateLibraryDevice(seed().client, null)).ok, false);
    assert.equal((await authenticateLibraryDevice(seed().client, "xos_lib_" + "x".repeat(40))).ok, false);

    const r = await paired();
    await revokeDevice(r.client, r.deviceId);
    const revoked = await authenticateLibraryDevice(r.client, r.token);
    assert.ok(!revoked.ok && revoked.status === 401);

    const e = await paired();
    e.db.tables.dj_library_device_tokens![0]!.expires_at = new Date(Date.now() - 1).toISOString();
    assert.equal((await authenticateLibraryDevice(e.client, e.token)).ok, false);

    const d = await paired();
    d.db.tables.employees![0]!.is_active = false;
    const inactive = await authenticateLibraryDevice(d.client, d.token);
    assert.ok(!inactive.ok && inactive.error === "employee_inactive");
  });
});

describe("no computer usernames on the server", () => {
  it("strips a hostname sent by an old scanner build from ingest bodies", () => {
    const parsed = parseIngestRequest({
      idempotencyKey: "scan-1234-0",
      hostname: "Drews-MacBook-Pro.local",
      actions: [{ type: "songRemoval", driveVolumeIdentity: "volume-uuid-abcdefgh", relativePath: "a.mp3" }],
    });
    assert.ok(parsed.ok);
    assert.ok(!("hostname" in parsed.data));
  });

  it("has no hostname column and the scanner never sends one", () => {
    assert.doesNotMatch(read("supabase/migrations/00255_dj_library_and_prep.sql"), /hostname/);
    assert.doesNotMatch(read("apps/library-scanner/src/main/api.ts"), /hostname/i);
    assert.doesNotMatch(read("src/app/api/library/pair/route.ts"), /hostname:\s*z\./);
  });
});
