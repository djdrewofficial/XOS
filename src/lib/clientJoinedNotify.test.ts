import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  clientJoinedDisplayName,
  formatClientJoinedBody,
  safeNotifyClientJoined,
  shouldNotifyClientJoinedApp,
} from "./eventAccess.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const server = readFileSync(join(root, "src/lib/eventAccessServer.ts"), "utf8");
const notify = readFileSync(join(root, "src/lib/notify.ts"), "utf8");
const bell = readFileSync(join(root, "src/components/NotificationBell.tsx"), "utf8");
const migration = readFileSync(join(root, "supabase/migrations/00275_client_joined_app_notification.sql"), "utf8");

describe("shouldNotifyClientJoinedApp", () => {
  it("fires on a new host join-link redemption", () => {
    assert.equal(
      shouldNotifyClientJoinedApp({ kind: "join_link", alreadyMember: false, role: "host" }),
      true,
    );
  });

  it("fires on a new join-code redemption", () => {
    assert.equal(shouldNotifyClientJoinedApp({ kind: "join_code", alreadyMember: false }), true);
  });

  it("fires on a newly claimed invite", () => {
    assert.equal(shouldNotifyClientJoinedApp({ kind: "invite_claim", alreadyMember: false }), true);
  });

  it("does not fire when alreadyMember is true", () => {
    assert.equal(
      shouldNotifyClientJoinedApp({ kind: "join_link", alreadyMember: true, role: "host" }),
      false,
    );
    assert.equal(shouldNotifyClientJoinedApp({ kind: "join_code", alreadyMember: true }), false);
    assert.equal(shouldNotifyClientJoinedApp({ kind: "invite_claim", alreadyMember: true }), false);
  });

  it("does not fire when a guest redeems a guest join link", () => {
    assert.equal(
      shouldNotifyClientJoinedApp({ kind: "join_link", alreadyMember: false, role: "guest" }),
      false,
    );
  });
});

describe("client joined copy", () => {
  it("prefers display name, then CRM fallback, then email, then a generic label", () => {
    assert.equal(clientJoinedDisplayName({ displayName: " Jane Doe ", email: "a@b.com" }), "Jane Doe");
    assert.equal(clientJoinedDisplayName({ inviteName: " Partner ", email: "a@b.com" }), "Partner");
    assert.equal(
      clientJoinedDisplayName({ email: "a@b.com", fallbackName: "Camila Ruiz" }),
      "Camila Ruiz",
    );
    assert.equal(
      clientJoinedDisplayName({ email: "a@b.com", fallbackName: "Someone" }),
      "a@b.com",
      "placeholder Someone must not win over email",
    );
    assert.equal(clientJoinedDisplayName({ email: "a@b.com" }), "a@b.com");
    assert.equal(clientJoinedDisplayName({ fallbackName: "Someone" }), "A client");
    assert.equal(clientJoinedDisplayName({}), "A client");
  });

  it("formats the body with an optional partner role suffix", () => {
    assert.equal(
      formatClientJoinedBody({ clientName: "Jane Doe", eventName: "Smith Wedding" }),
      "Jane Doe joined Smith Wedding",
    );
    assert.equal(
      formatClientJoinedBody({ clientName: "Jane Doe", eventName: "Smith Wedding", roleLabel: "Host" }),
      "Jane Doe joined Smith Wedding",
    );
    assert.equal(
      formatClientJoinedBody({ clientName: "Jane Doe", eventName: "Smith Wedding", roleLabel: "Partner" }),
      "Jane Doe joined Smith Wedding (Partner)",
    );
  });

  it("keeps a real event name in the body (never replaces a present name)", () => {
    assert.equal(
      formatClientJoinedBody({ clientName: "Jane Doe", eventName: "Test & Demo Wedding" }),
      "Jane Doe joined Test & Demo Wedding",
    );
    assert.equal(
      formatClientJoinedBody({ clientName: "Jane Doe", eventName: "  " }),
      "Jane Doe joined an event",
    );
  });
});

describe("safeNotifyClientJoined", () => {
  it("does not throw when dispatchNotification fails", async () => {
    const result = await safeNotifyClientJoined(async () => {
      throw new Error("push down");
    });
    assert.equal(result, "failed");
  });

  it("reports sent when the notify callback resolves", async () => {
    const result = await safeNotifyClientJoined(async () => undefined);
    assert.equal(result, "sent");
  });
});

describe("wiring", () => {
  it("seeds client_joined_app for master_admin and admin", () => {
    assert.match(migration, /'client_joined_app'/);
    assert.match(migration, /'Client joined the app'/);
    assert.match(migration, /'events'/);
    assert.match(migration, /master_admin/);
    assert.match(migration, /'admin'/);
    assert.match(migration, /on conflict \(key\) do nothing/);
    assert.match(migration, /on conflict \(type_key, audience\) do nothing/);
  });

  it("lets callers override title and body on NotifyContext", () => {
    assert.match(notify, /titleOverride/);
    assert.match(notify, /bodyOverride/);
  });

  it("maps client_joined_app in the bell icon table", () => {
    assert.match(bell, /client_joined_app/);
  });

  it("notifies from host join-link and join-code, not guests, via safe notify", () => {
    assert.match(server, /dispatchNotification/);
    assert.match(server, /shouldNotifyClientJoinedApp/);
    assert.match(server, /safeNotifyClientJoined/);
    assert.match(server, /kind: "join_link"/);
    assert.match(server, /kind: "join_code"/);
    assert.match(server, /kind: "invite_claim"/);
    assert.match(server, /notifyClientJoinedApp/);
    // Guest path must go through the role gate, not a bare dispatch.
    assert.match(server, /role: decision\.role/);
  });

  it("resolves client names via CRM fallback for all three join paths", () => {
    assert.match(server, /resolveJoinedClientName/);
    assert.equal((server.match(/resolveJoinedClientName\(/g) ?? []).length, 4); // def + 3 callers
    assert.match(server, /from\("events"\)\.select\("name, client_id"\)/);
  });

  it("covers SQL invite claims that beat /invites/claim", () => {
    assert.match(server, /xos_claim_event_app_invites/);
    assert.match(server, /accepted_by/);
    assert.match(server, /client_joined_app/);
  });
});
