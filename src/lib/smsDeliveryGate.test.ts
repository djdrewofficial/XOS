import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CONSENT_SYNC_STALE_MS,
  decideAutomatedSmsDelivery,
  evaluateConsentSyncHealth,
} from "./smsDeliveryGate.ts";

const healthy = { ok: true, stale: false, lastSuccessAt: "2026-12-29T00:00:00Z", lastError: null };
const allowedSuppression = { ok: true as const, blocked: false as const, phone: "+13055551212" };
const marketingOk = { send: true as const };

describe("evaluateConsentSyncHealth", () => {
  it("fails when sync never succeeded", () => {
    const h = evaluateConsentSyncHealth({ lastConsentSyncAt: null, lastConsentSyncOk: null });
    assert.equal(h.ok, false);
    assert.match(h.reason ?? "", /never succeeded/);
  });

  it("fails when last sync failed", () => {
    const h = evaluateConsentSyncHealth({
      lastConsentSyncAt: "2026-12-29T12:00:00Z",
      lastConsentSyncOk: false,
      lastConsentSyncError: "boom",
      nowMs: Date.parse("2026-12-29T12:01:00Z"),
    });
    assert.equal(h.ok, false);
    assert.match(h.reason ?? "", /failed/);
  });

  it("fails when stale beyond threshold", () => {
    const now = Date.parse("2026-12-29T12:20:00Z");
    const h = evaluateConsentSyncHealth({
      lastConsentSyncAt: "2026-12-29T12:00:00Z",
      lastConsentSyncOk: true,
      nowMs: now,
      staleMs: CONSENT_SYNC_STALE_MS,
    });
    assert.equal(h.ok, false);
    assert.equal(h.stale, true);
  });

  it("passes when recent and ok", () => {
    const now = Date.parse("2026-12-29T12:05:00Z");
    const h = evaluateConsentSyncHealth({
      lastConsentSyncAt: "2026-12-29T12:00:00Z",
      lastConsentSyncOk: true,
      nowMs: now,
    });
    assert.equal(h.ok, true);
  });
});

describe("decideAutomatedSmsDelivery", () => {
  it("blocks on stale sync before send", () => {
    const d = decideAutomatedSmsDelivery({
      channel: "SMS",
      toNumber: "+13055551212",
      isMarketing: false,
      sync: { ok: false, stale: true, lastSuccessAt: null, lastError: null, reason: "stale" },
      suppression: allowedSuppression,
      marketing: marketingOk,
    });
    assert.equal(d.allow, false);
    if (!d.allow) assert.equal(d.kind, "sync_stale");
  });

  it("blocks on STOP / hold suppression", () => {
    const d = decideAutomatedSmsDelivery({
      channel: "SMS",
      toNumber: "+13055551212",
      isMarketing: false,
      sync: healthy,
      suppression: { ok: true, blocked: true, phone: "+13055551212", reason: "STOP" },
      marketing: marketingOk,
    });
    assert.equal(d.allow, false);
    if (!d.allow) assert.equal(d.kind, "suppression");
  });

  it("fails closed on consent lookup error", () => {
    const d = decideAutomatedSmsDelivery({
      channel: "SMS",
      toNumber: "+13055551212",
      isMarketing: false,
      sync: healthy,
      suppression: { ok: false, blocked: true, phone: "+13055551212", reason: "db down" },
      marketing: marketingOk,
    });
    assert.equal(d.allow, false);
    if (!d.allow) assert.equal(d.kind, "lookup_failed");
  });

  it("blocks marketing without consent", () => {
    const d = decideAutomatedSmsDelivery({
      channel: "SMS",
      toNumber: "+13055551212",
      isMarketing: true,
      sync: healthy,
      suppression: allowedSuppression,
      marketing: { send: false, error: "no SMS marketing consent on file" },
    });
    assert.equal(d.allow, false);
    if (!d.allow) assert.equal(d.kind, "marketing");
  });

  it("allows transactional when healthy and not suppressed", () => {
    const d = decideAutomatedSmsDelivery({
      channel: "SMS",
      toNumber: "+13055551212",
      isMarketing: false,
      sync: healthy,
      suppression: allowedSuppression,
      marketing: marketingOk,
    });
    assert.equal(d.allow, true);
  });

  it("models STOP-before-pending-text: sync ok + suppression blocks delivery", () => {
    // Pending outbox row claimed after silent sync applied STOP.
    const d = decideAutomatedSmsDelivery({
      channel: "SMS",
      toNumber: "+13055551212",
      isMarketing: false,
      sync: healthy,
      suppression: {
        ok: true,
        blocked: true,
        phone: "+13055551212",
        reason: "recipient opted out of SMS (STOP)",
      },
      marketing: marketingOk,
    });
    assert.equal(d.allow, false);
  });
});
