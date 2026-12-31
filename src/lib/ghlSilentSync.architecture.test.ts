import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("silent GHL sync architecture", () => {
  it("ghlSilentSync has no notify / outbox / Camila / Mailgun imports", () => {
    const src = read("src/lib/ghlSilentSync.ts");
    const imports = src.split("\n").filter((l) => /^\s*import\b/.test(l)).join("\n");
    assert.doesNotMatch(imports, /notify|processSmsOutbox|processOutbox|sendDirectSms|camila|mailgun/i);
    assert.match(src, /syncHighLevelConversations|refreshConversation/);
  });

  it("webhook gates notifications behind flags and defaults sync OFF", () => {
    const src = read("src/app/api/highlevel/webhook/route.ts");
    assert.match(src, /runSilentConversation(Refresh|Sync)/);
    assert.match(src, /staffNotificationsAllowed/);
    assert.match(src, /conversation_sync_disabled|conversationSyncEnabled/);
    // notify only via dynamic import inside the gated branch
    assert.match(src, /await import\(\"@\/lib\/notify\"\)/);
    assert.doesNotMatch(src, /from \"@\/lib\/notify\"/);
  });

  it("send-outbox no longer syncs conversations before/after drain", () => {
    const src = read("src/app/api/cron/send-outbox/route.ts");
    assert.doesNotMatch(src, /syncHighLevelConversations/);
    assert.match(src, /sync-inbox/);
  });

  it("inbox tick/page/actions use silent sync switches", () => {
    assert.match(read("src/app/api/inbox/tick/route.ts"), /runSilentConversationSync/);
    assert.match(read("src/app/(app)/inbox/page.tsx"), /runSilentConversationSync/);
    assert.match(read("src/app/(app)/inbox/actions.ts"), /runSilentConversationSync/);
    assert.doesNotMatch(read("src/app/api/inbox/tick/route.ts"), /syncHighLevelConversations/);
  });

  it("dedicated sync-inbox cron exists and does not drain outboxes", () => {
    const path = "src/app/api/cron/sync-inbox/route.ts";
    assert.equal(existsSync(join(root, path)), true);
    const src = read(path);
    const imports = src.split("\n").filter((l) => /^\s*import\b/.test(l)).join("\n");
    assert.match(src, /runSilentConversationSync/);
    assert.doesNotMatch(imports, /processSmsOutbox|processOutbox|dispatchNotification|camila|mailgun|notify/i);
  });

  it("proposed migrations are present and marked unapplied", () => {
    const a = read("supabase/migrations/00276_sms_consent_hardening.sql");
    const b = read("supabase/migrations/00277_ghl_sync_controls.sql");
    assert.match(a, /PROPOSED \/ UNAPPLIED/);
    assert.match(b, /PROPOSED \/ UNAPPLIED/);
    assert.match(a, /apply_sms_opt_signal/);
    assert.match(a, /sms_consent_events/);
    assert.match(b, /ghl_conversation_sync_enabled/);
    assert.match(b, /last_consent_sync_at/);
    assert.match(b, /default false/);
  });
});
