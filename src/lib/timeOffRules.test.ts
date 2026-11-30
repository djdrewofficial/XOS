import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canEmployeeDeleteTimeOff,
  daysBetween,
  evaluateTimeOffRequest,
  normalizeTimeOffRange,
  resolveTimeOffNotifyEmails,
  type TimeOffSettings,
} from "./timeOffRules.ts";

const baseSettings = (): TimeOffSettings => ({
  feat_time_off: true,
  time_off_mode: "any",
  time_off_advance_days: null,
  time_off_auto_approve: false,
  time_off_allow_delete: true,
  time_off_terminology: "Approved",
});

describe("normalizeTimeOffRange", () => {
  it("fills end from start and rejects inverted ranges", () => {
    assert.deepEqual(normalizeTimeOffRange("2026-07-01", null), {
      startDate: "2026-07-01",
      endDate: "2026-07-01",
    });
    assert.equal("error" in normalizeTimeOffRange("2026-07-05", "2026-07-01"), true);
  });
});

describe("evaluateTimeOffRequest", () => {
  it("requires request then approve when auto-approve is off", () => {
    const d = evaluateTimeOffRequest({
      startDate: "2026-07-10",
      endDate: "2026-07-12",
      today: "2026-07-01",
      settings: baseSettings(),
    });
    assert.deepEqual(d, { ok: true, status: "pending" });
  });

  it("auto-approves when the setting is on", () => {
    const d = evaluateTimeOffRequest({
      startDate: "2026-07-10",
      endDate: "2026-07-10",
      today: "2026-07-01",
      settings: { ...baseSettings(), time_off_auto_approve: true },
    });
    assert.deepEqual(d, { ok: true, status: "approved" });
  });

  it("blocks when the feature flag is off or mode is none", () => {
    assert.equal(
      evaluateTimeOffRequest({
        startDate: "2026-07-10",
        endDate: "2026-07-10",
        today: "2026-07-01",
        settings: { ...baseSettings(), feat_time_off: false },
      }).ok,
      false,
    );
    assert.equal(
      evaluateTimeOffRequest({
        startDate: "2026-07-10",
        endDate: "2026-07-10",
        today: "2026-07-01",
        settings: { ...baseSettings(), time_off_mode: "none" },
      }).ok,
      false,
    );
  });

  it("enforces advance notice days", () => {
    const tooSoon = evaluateTimeOffRequest({
      startDate: "2026-07-03",
      endDate: "2026-07-03",
      today: "2026-07-01",
      settings: {
        ...baseSettings(),
        time_off_mode: "advance_notice",
        time_off_advance_days: 5,
      },
    });
    assert.equal(tooSoon.ok, false);

    const ok = evaluateTimeOffRequest({
      startDate: "2026-07-10",
      endDate: "2026-07-10",
      today: "2026-07-01",
      settings: {
        ...baseSettings(),
        time_off_mode: "advance_notice",
        time_off_advance_days: 5,
      },
    });
    assert.deepEqual(ok, { ok: true, status: "pending" });
    assert.equal(daysBetween("2026-07-01", "2026-07-10"), 9);
  });

  it("rejects past starts for employee requests but lets admin override path through", () => {
    const past = evaluateTimeOffRequest({
      startDate: "2026-06-01",
      endDate: "2026-06-02",
      today: "2026-07-01",
      settings: baseSettings(),
    });
    assert.equal(past.ok, false);

    const admin = evaluateTimeOffRequest({
      startDate: "2026-06-01",
      endDate: "2026-06-02",
      today: "2026-07-01",
      settings: { ...baseSettings(), time_off_mode: "none", feat_time_off: false },
      isAdminOverride: true,
    });
    assert.deepEqual(admin, { ok: true, status: "pending" });
  });
});

describe("canEmployeeDeleteTimeOff", () => {
  it("lets employees delete pending when allowed, not approved", () => {
    const s = baseSettings();
    assert.equal(canEmployeeDeleteTimeOff({ settings: s, rowStatus: "pending", isAdmin: false }), true);
    assert.equal(canEmployeeDeleteTimeOff({ settings: s, rowStatus: "approved", isAdmin: false }), false);
    assert.equal(canEmployeeDeleteTimeOff({ settings: s, rowStatus: "approved", isAdmin: true }), true);
    assert.equal(
      canEmployeeDeleteTimeOff({
        settings: { ...s, time_off_allow_delete: false },
        rowStatus: "pending",
        isAdmin: false,
      }),
      false,
    );
  });
});

describe("resolveTimeOffNotifyEmails", () => {
  it("honors NONE, blank→company, and comma lists", () => {
    assert.deepEqual(resolveTimeOffNotifyEmails("NONE", "office@xpressdjs.com"), []);
    assert.deepEqual(resolveTimeOffNotifyEmails(null, "Office@xpressdjs.com"), [
      "office@xpressdjs.com",
    ]);
    assert.deepEqual(resolveTimeOffNotifyEmails("a@x.com, b@x.com", "office@x.com"), [
      "a@x.com",
      "b@x.com",
    ]);
  });
});
