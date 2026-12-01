import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  IMPERSONATION_BLOCKED_MESSAGE,
  IMPERSONATION_COOKIE,
  IMPERSONATION_TTL_SEC,
  employeeDisplayLabel,
  impersonationAuditTag,
  loginAsUnavailableReason,
  readImpersonationSnap,
  signImpersonationSnap,
  type ImpersonationSnap,
} from "./impersonation.ts";
import { openActorSession, sealActorSession } from "./impersonationSeal.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

const SECRET = "test-secret-at-least-16-chars";

describe("impersonation pure helpers", () => {
  it("explains when Log in as is unavailable", () => {
    assert.equal(loginAsUnavailableReason({ authUserId: null }), "No staff login yet — send an invite first.");
    assert.equal(
      loginAsUnavailableReason({ authUserId: "a", isActive: false }),
      "This employee is inactive — reactivate them before logging in as them.",
    );
    assert.equal(loginAsUnavailableReason({ authUserId: "a", isSelf: true }), "You're already signed in as this employee.");
    assert.equal(loginAsUnavailableReason({ authUserId: "11111111-1111-4111-8111-111111111111" }), null);
  });

  it("labels audit notes so they cannot look like the employee alone", () => {
    assert.match(impersonationAuditTag("Drew"), /via Log in as/);
    assert.match(impersonationAuditTag("Drew"), /Drew/);
  });

  it("builds a readable employee label", () => {
    assert.equal(employeeDisplayLabel({ stage_name: "DJ Drew", first_name: "Andrew" }), "DJ Drew");
    assert.equal(employeeDisplayLabel({ first_name: "Sam", last_name: "Lee" }), "Sam Lee");
    assert.equal(employeeDisplayLabel({ email: "sam@xpressdjs.com" }), "sam@xpressdjs.com");
  });

  it("round-trips the signed cookie and rejects the wrong user / expired / tampered", async () => {
    const snap: ImpersonationSnap = {
      v: 1,
      sid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      actorUid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      targetUid: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      actorEmpId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      targetEmpId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      actorLabel: "Admin",
      targetLabel: "Field Staff",
      exp: Math.floor(Date.now() / 1000) + 3600,
    };
    const token = await signImpersonationSnap(snap, SECRET);
    const ok = await readImpersonationSnap(token, SECRET, snap.targetUid);
    assert.equal(ok?.sid, snap.sid);
    assert.equal(await readImpersonationSnap(token, SECRET, snap.actorUid), null);
    assert.equal(await readImpersonationSnap(token + "x", SECRET, snap.targetUid), null);

    const expired = await signImpersonationSnap({ ...snap, exp: Math.floor(Date.now() / 1000) - 10 }, SECRET);
    assert.equal(await readImpersonationSnap(expired, SECRET, snap.targetUid), null);
  });

  it("seals and opens the actor session tokens", () => {
    const sealed = sealActorSession(
      { access_token: "access-token-value", refresh_token: "refresh-token-value" },
      SECRET,
    );
    const opened = openActorSession(sealed, SECRET);
    assert.deepEqual(opened, { access_token: "access-token-value", refresh_token: "refresh-token-value" });
    assert.equal(openActorSession(sealed, "other-secret-16chars"), null);
    assert.equal(openActorSession("not.a.blob", SECRET), null);
  });
});

describe("impersonation wiring", () => {
  const mig = read("supabase/migrations/00245_staff_impersonation_sessions.sql");
  const server = read("src/lib/impersonationServer.ts");
  const middleware = read("src/middleware.ts");
  const page = read("src/app/(app)/staff/employees/[id]/page.tsx");
  const layout = read("src/app/(app)/layout.tsx");

  it("ships migration 00245 as service-role-only audit storage", () => {
    assert.match(mig, /create table if not exists public\.staff_impersonation_sessions/);
    assert.match(mig, /actor_session_cipher/);
    assert.match(mig, /enable row level security/);
    assert.match(mig, /revoke all on table public\.staff_impersonation_sessions from public, anon, authenticated/);
    assert.match(mig, /grant select, insert, update, delete on table public\.staff_impersonation_sessions to service_role/);
    assert.match(mig, /end_reason in \('returned', 'replaced', 'expired', 'failed_restore', 'signed_out'\)/);
  });

  it("gates Log in as with employees:edit + office, and mints via magiclink without trusted devices", () => {
    assert.match(server, /accessAtLeast\(me\.can\["employees"\]/);
    assert.match(server, /requireOffice\(me\)/);
    assert.match(server, /type:\s*"magiclink"/);
    assert.match(server, /verifyOtp\(\{\s*token_hash:\s*tokenHash,\s*type:\s*"magiclink"/);
    assert.match(server, /signOut\(\{\s*scope:\s*"local"\s*\}\)/);
    assert.doesNotMatch(server, /rememberTrustedDevice/);
    assert.doesNotMatch(server, /TRUSTED_DEVICE_COOKIE/);
    assert.doesNotMatch(server, /staff_trusted_devices/);
    assert.doesNotMatch(server, /staff_passkeys/);
    assert.match(server, /setSession\(\{\s*access_token:\s*tokens\.access_token/);
  });

  it("satisfies MFA only via the impersonation cookie while viewing as someone else", () => {
    assert.match(middleware, /IMPERSONATION_COOKIE/);
    assert.match(middleware, /readImpersonationSnap/);
    assert.match(middleware, /impersonating/);
    assert.match(middleware, /does not write trusted devices or passkey/);
    // Edge middleware must not pull node:crypto (Netlify edge bundle fails).
    const edgeSafe = read("src/lib/impersonation.ts");
    assert.doesNotMatch(edgeSafe, /node:crypto/);
    assert.doesNotMatch(middleware, /impersonationSeal/);
    assert.match(read("src/lib/impersonationSeal.ts"), /node:crypto/);
  });

  it("shows the button on the employee profile and a persistent banner in the app layout", () => {
    assert.match(page, /LoginAsButton/);
    assert.match(page, /loginAsUnavailableReason/);
    assert.match(page, /canManageEmployees/);
    assert.match(layout, /ImpersonationBanner/);
    assert.match(layout, /getActiveImpersonation/);
    assert.equal(IMPERSONATION_COOKIE, "xos_impersonation");
    assert.equal(IMPERSONATION_TTL_SEC, 2 * 60 * 60);
    assert.match(IMPERSONATION_BLOCKED_MESSAGE, /Return to your account/);
  });

  it("blocks outbound client/staff sends and auth mutations while impersonating", () => {
    const files = [
      "src/app/(app)/staff/employees/actions.ts",
      "src/app/(app)/staff/actions.ts",
      "src/app/(app)/inbox/actions.ts",
      "src/app/(app)/documents/actions.ts",
      "src/app/(app)/events/actions.ts",
      "src/lib/sendForSignature.ts",
      "src/lib/staffScheduleSend.ts",
      "src/lib/bookingHelperRun.ts",
      "src/lib/queueTemplateSend.ts",
      "src/lib/accounts.ts",
      "src/lib/passkeyServer.ts",
      "src/lib/trustedDeviceServer.ts",
      "src/lib/emailMfaServer.ts",
      "src/app/(app)/account/actions.ts",
    ];
    for (const file of files) {
      const text = read(file);
      assert.match(
        text,
        /assertNotImpersonating|impersonationBlockResult|blockIfImpersonating/,
        `${file} should refuse while impersonating`,
      );
    }
    assert.match(read("src/app/(app)/events/actions.ts"), /active\.auditTag/);
  });

  it("does not notify the employee that someone logged in as them", () => {
    assert.doesNotMatch(server, /create_notification|notifications|processOutbox|processSmsOutbox|Mailgun|sendDirectSms/);
    assert.doesNotMatch(mig, /notify|notification/);
  });
});
