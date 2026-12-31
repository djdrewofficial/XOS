import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CONSENT_SYNC_STALE_MS,
  decideAutomatedSmsDelivery,
  evaluateConsentSyncHealth,
  evaluateDndFreshness,
  resolveSyncEnabledFlag,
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
  });

  it("fails when stale beyond threshold", () => {
    const h = evaluateConsentSyncHealth({
      lastConsentSyncAt: "2026-12-29T12:00:00Z",
      lastConsentSyncOk: true,
      nowMs: Date.parse("2026-12-29T12:20:00Z"),
      staleMs: CONSENT_SYNC_STALE_MS,
    });
    assert.equal(h.ok, false);
    assert.equal(h.stale, true);
  });

  it("passes when recent and ok", () => {
    const h = evaluateConsentSyncHealth({
      lastConsentSyncAt: "2026-12-29T12:00:00Z",
      lastConsentSyncOk: true,
      nowMs: Date.parse("2026-12-29T12:05:00Z"),
    });
    assert.equal(h.ok, true);
  });
});

describe("resolveSyncEnabledFlag", () => {
  it("treats failed read as unverified (not disabled)", () => {
    const f = resolveSyncEnabledFlag({ data: null, error: { message: "Read failed" } });
    assert.equal(f.mode, "unverified");
    assert.equal(f.enabled, false);
  });

  it("treats missing row as unverified", () => {
    const f = resolveSyncEnabledFlag({ data: null, error: null });
    assert.equal(f.mode, "unverified");
  });

  it("detects missing column as migration_pending", () => {
    const f = resolveSyncEnabledFlag({
      data: null,
      error: { message: "column ghl_conversation_sync_enabled does not exist" },
    });
    assert.equal(f.mode, "migration_pending");
  });

  it("recognizes intentional disable", () => {
    const f = resolveSyncEnabledFlag({
      data: { ghl_conversation_sync_enabled: false },
      error: null,
    });
    assert.equal(f.mode, "disabled");
  });

  it("recognizes enabled", () => {
    const f = resolveSyncEnabledFlag({
      data: { ghl_conversation_sync_enabled: true },
      error: null,
    });
    assert.equal(f.mode, "enabled");
    assert.equal(f.enabled, true);
  });
});

describe("decideAutomatedSmsDelivery", () => {
  it("requeues on stale sync (does not suppress/drop)", () => {
    const d = decideAutomatedSmsDelivery({
      channel: "SMS",
      toNumber: "+13055551212",
      isMarketing: false,
      sync: { ok: false, stale: true, lastSuccessAt: null, lastError: null, reason: "stale" },
      suppression: allowedSuppression,
      marketing: marketingOk,
    });
    assert.equal(d.allow, false);
    if (!d.allow) {
      assert.equal(d.kind, "sync_stale");
      assert.equal(d.disposition, "requeue");
    }
  });

  it("suppresses on STOP", () => {
    const d = decideAutomatedSmsDelivery({
      channel: "SMS",
      toNumber: "+13055551212",
      isMarketing: false,
      sync: healthy,
      suppression: { ok: true, blocked: true, phone: "+13055551212", reason: "STOP" },
      marketing: marketingOk,
    });
    assert.equal(d.allow, false);
    if (!d.allow) assert.equal(d.disposition, "suppress");
  });

  it("requeues on consent lookup failure", () => {
    const d = decideAutomatedSmsDelivery({
      channel: "SMS",
      toNumber: "+13055551212",
      isMarketing: false,
      sync: healthy,
      suppression: { ok: false, blocked: true, phone: "+13055551212", reason: "db down" },
      marketing: marketingOk,
    });
    assert.equal(d.allow, false);
    if (!d.allow) assert.equal(d.disposition, "requeue");
  });

  it("suppresses marketing without consent", () => {
    const d = decideAutomatedSmsDelivery({
      channel: "SMS",
      toNumber: "+13055551212",
      isMarketing: true,
      sync: healthy,
      suppression: allowedSuppression,
      marketing: { send: false, error: "no SMS marketing consent on file" },
    });
    assert.equal(d.allow, false);
    if (!d.allow) assert.equal(d.disposition, "suppress");
  });

  it("requeues when DND unavailable", () => {
    const d = decideAutomatedSmsDelivery({
      channel: "SMS",
      toNumber: "+13055551212",
      isMarketing: false,
      sync: healthy,
      suppression: allowedSuppression,
      marketing: marketingOk,
      dnd: { status: "unavailable", reason: "GHL SMS DND status unavailable" },
    });
    assert.equal(d.allow, false);
    if (!d.allow) {
      assert.equal(d.kind, "dnd_unavailable");
      assert.equal(d.disposition, "requeue");
    }
  });

  it("suppresses when DND active", () => {
    const d = decideAutomatedSmsDelivery({
      channel: "SMS",
      toNumber: "+13055551212",
      isMarketing: false,
      sync: healthy,
      suppression: allowedSuppression,
      marketing: marketingOk,
      dnd: { status: "active", checkedAt: "2026-12-29T12:00:00Z", reason: "DND" },
    });
    assert.equal(d.allow, false);
    if (!d.allow) assert.equal(d.kind, "dnd_active");
  });

  it("allows transactional when healthy, clear DND, not suppressed", () => {
    const d = decideAutomatedSmsDelivery({
      channel: "SMS",
      toNumber: "+13055551212",
      isMarketing: false,
      sync: healthy,
      suppression: allowedSuppression,
      marketing: marketingOk,
      dnd: { status: "clear", checkedAt: "2026-12-29T12:00:00Z" },
    });
    assert.equal(d.allow, true);
  });
});

describe("evaluateDndFreshness", () => {
  it("marks missing observation unavailable", () => {
    assert.equal(evaluateDndFreshness({ dndActive: null, checkedAt: null }).status, "unavailable");
  });
  it("marks old observation stale", () => {
    const d = evaluateDndFreshness({
      dndActive: false,
      checkedAt: "2026-12-29T11:00:00Z",
      nowMs: Date.parse("2026-12-29T12:00:00Z"),
      staleMs: 5 * 60 * 1000,
    });
    assert.equal(d.status, "stale");
  });
});
