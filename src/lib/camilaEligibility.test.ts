import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluateCamilaEligibility, isInQuietHours } from "./camilaEligibility.ts";
import { GHL_SYNC_CONTROL_DEFAULTS, resolveGhlSyncControls } from "./ghlSyncControls.ts";

const base = {
  controls: resolveGhlSyncControls({
    ghl_conversation_sync_enabled: true,
    ghl_camila_enabled: true,
  }),
  smsSuppressed: false,
  smsHoldForReview: false,
  marketingConsentGranted: true,
  hasBookedEvent: false,
  hasScheduledConsultation: false,
  humanHandoff: false,
  existingClientWithActiveEvent: false,
  duplicateMessage: false,
  communicationPrefBlocksAi: false,
  languagePreference: "en" as const,
  // Noon ET — outside default quiet hours
  now: new Date("2026-06-15T16:00:00Z"),
};

describe("evaluateCamilaEligibility", () => {
  it("is never eligible while feature flag is OFF", () => {
    const d = evaluateCamilaEligibility({
      ...base,
      controls: { ...GHL_SYNC_CONTROL_DEFAULTS },
    });
    assert.equal(d.eligible, false);
    assert.equal(d.featureEnabled, false);
    assert.ok(d.reasons.includes("camila_feature_disabled"));
  });

  it("blocks booked clients, DND, handoff, duplicates, quiet hours", () => {
    const d = evaluateCamilaEligibility({
      ...base,
      smsSuppressed: true,
      hasBookedEvent: true,
      humanHandoff: true,
      duplicateMessage: true,
      now: new Date("2026-06-16T02:30:00Z"), // late evening ET
    });
    assert.equal(d.eligible, false);
    assert.ok(d.reasons.includes("sms_suppressed_or_dnd"));
    assert.ok(d.reasons.includes("client_booked"));
    assert.ok(d.reasons.includes("human_handoff"));
    assert.ok(d.reasons.includes("duplicate_message"));
    assert.ok(d.reasons.includes("quiet_hours"));
  });

  it("blocks on inbound STOP body even if flags look clear", () => {
    const d = evaluateCamilaEligibility({ ...base, inboundBody: "STOP" });
    assert.equal(d.eligible, false);
    assert.ok(d.reasons.includes("inbound_consent_stop"));
  });

  it("is eligible only when every check passes and Camila is enabled", () => {
    const d = evaluateCamilaEligibility(base);
    assert.equal(d.featureEnabled, true);
    assert.equal(d.eligible, true);
    assert.deepEqual(d.reasons, []);
  });

  it("never implies a Camila send — module has no side-effect exports", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const src = fs.readFileSync(path.join(process.cwd(), "src/lib/camilaEligibility.ts"), "utf8");
    assert.doesNotMatch(src, /fetch\(|processSmsOutbox|dispatchNotification|sendDirectSms|highlevel/i);
  });
});

describe("isInQuietHours", () => {
  it("wraps midnight in America/New_York", () => {
    // 2026-06-16 02:00 UTC = 22:00 EDT previous evening
    assert.equal(isInQuietHours(new Date("2026-06-16T02:00:00Z")), true);
    // 2026-06-15 16:00 UTC = 12:00 EDT
    assert.equal(isInQuietHours(new Date("2026-06-15T16:00:00Z")), false);
  });
});
