import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  GHL_SYNC_CONTROL_DEFAULTS,
  automatedResponsesAllowed,
  camilaAllowed,
  resolveGhlSyncControls,
  staffNotificationsAllowed,
} from "./ghlSyncControls.ts";

describe("ghlSyncControls", () => {
  it("defaults every control OFF", () => {
    assert.deepEqual(resolveGhlSyncControls(null), { ...GHL_SYNC_CONTROL_DEFAULTS });
    assert.deepEqual(resolveGhlSyncControls({}), { ...GHL_SYNC_CONTROL_DEFAULTS });
  });

  it("requires sync enabled before notifications / camila / auto-replies", () => {
    const partial = resolveGhlSyncControls({
      ghl_conversation_sync_enabled: false,
      ghl_staff_notifications_enabled: true,
      ghl_camila_enabled: true,
      ghl_automated_customer_responses_enabled: true,
    });
    assert.equal(staffNotificationsAllowed(partial), false);
    assert.equal(camilaAllowed(partial), false);
    assert.equal(automatedResponsesAllowed(partial), false);
  });

  it("allows staff notifications only when both flags are on", () => {
    const on = resolveGhlSyncControls({
      ghl_conversation_sync_enabled: true,
      ghl_staff_notifications_enabled: true,
    });
    assert.equal(staffNotificationsAllowed(on), true);
    assert.equal(camilaAllowed(on), false);
  });
});
