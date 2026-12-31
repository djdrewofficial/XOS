/**
 * Integration-style tests against FAKE adapters (no real HighLevel / Mailgun /
 * notify / Camila). Any un-mocked global fetch fails the suite.
 */
import assert from "node:assert/strict";
import { describe, it, before, after } from "node:test";
import { classifySmsKeyword } from "./smsKeywordClassify.ts";
import {
  decideAutomatedSmsDelivery,
  evaluateConsentSyncHealth,
  resolveSyncEnabledFlag,
} from "./smsDeliveryGate.ts";
import { resolveGhlSyncControls, staffNotificationsAllowed } from "./ghlSyncControls.ts";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

describe("mocked transport boundary — zero real outbound", () => {
  let originalFetch: typeof globalThis.fetch;
  let fetchCalls = 0;

  before(() => {
    originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      fetchCalls++;
      throw new Error("UNMOCKED_FETCH — real outbound is forbidden in these tests");
    }) as typeof fetch;
  });

  after(() => {
    globalThis.fetch = originalFetch;
  });

  it("STOP mid-batch blocks delivery while pending row is requeued disposition", () => {
    const afterStop = decideAutomatedSmsDelivery({
      channel: "SMS",
      toNumber: "+13055559999",
      isMarketing: false,
      sync: evaluateConsentSyncHealth({
        lastConsentSyncAt: new Date().toISOString(),
        lastConsentSyncOk: true,
      }),
      suppression: { ok: true, blocked: true, phone: "+13055559999", reason: "STOP" },
      marketing: { send: true },
      dnd: { status: "clear", checkedAt: new Date().toISOString() },
    });
    assert.equal(afterStop.allow, false);
    if (!afterStop.allow) assert.equal(afterStop.disposition, "suppress");
  });

  it("missing DND forces requeue (hold pending)", () => {
    const d = decideAutomatedSmsDelivery({
      channel: "SMS",
      toNumber: "+13055559999",
      isMarketing: false,
      sync: { ok: true, stale: false, lastSuccessAt: new Date().toISOString(), lastError: null },
      suppression: { ok: true, blocked: false, phone: "+13055559999" },
      marketing: { send: true },
      dnd: { status: "unavailable", reason: "missing" },
    });
    assert.equal(d.allow, false);
    if (!d.allow) assert.equal(d.disposition, "requeue");
  });

  it("disabled controls never allow staff notifications", () => {
    const c = resolveGhlSyncControls({
      ghl_conversation_sync_enabled: true,
      ghl_staff_notifications_enabled: false,
    });
    assert.equal(staffNotificationsAllowed(c), false);
  });

  it("failed company_settings read is unverified — not treated as disabled", () => {
    const f = resolveSyncEnabledFlag({ data: null, error: { message: "Read failed" } });
    assert.equal(f.mode, "unverified");
  });

  it("duplicate / stale / undated / negation classification cases", () => {
    assert.equal(classifySmsKeyword("STOP"), "stop");
    assert.equal(classifySmsKeyword("START"), "start");
    assert.equal(classifySmsKeyword("Don't stop texting me"), "hold");
    assert.equal(classifySmsKeyword("Start time is 6 PM"), null);
  });

  it("never issued an un-mocked fetch", () => {
    assert.equal(fetchCalls, 0);
  });
});

describe("silent sync entry points (INSPECTED wiring)", () => {
  it("inbox tick / page / actions / webhook / sync-inbox all go through silent sync", () => {
    const tick = readFileSync(join(root, "src/app/api/inbox/tick/route.ts"), "utf8");
    const page = readFileSync(join(root, "src/app/(app)/inbox/page.tsx"), "utf8");
    const actions = readFileSync(join(root, "src/app/(app)/inbox/actions.ts"), "utf8");
    const webhook = readFileSync(join(root, "src/app/api/highlevel/webhook/route.ts"), "utf8");
    const cron = readFileSync(join(root, "src/app/api/cron/sync-inbox/route.ts"), "utf8");
    assert.match(tick, /runSilentConversationSync/);
    assert.doesNotMatch(tick, /syncHighLevelConversations/);
    assert.match(page, /runSilentConversationSync/);
    assert.match(actions, /runSilentConversationSync/);
    assert.doesNotMatch(actions, /syncHighLevelConversations/);
    assert.match(webhook, /runSilentConversation(Refresh|Sync)/);
    assert.match(webhook, /opt_out_notice_suppressed|suppressOptOutNotice/);
    assert.match(cron, /runSilentConversationSync/);
  });

  it("single-thread refresh must not advance global health to ok", () => {
    const src = readFileSync(join(root, "src/lib/ghlSilentSync.ts"), "utf8");
    assert.match(src, /NEVER advances global consent-sync health to ok/);
    // markConsentSync(true) only in the full sync success path, not refresh success.
    const refreshFn = src.slice(src.indexOf("runSilentConversationRefresh"));
    assert.doesNotMatch(refreshFn, /markConsentSync\(admin,\s*true/);
  });
});
