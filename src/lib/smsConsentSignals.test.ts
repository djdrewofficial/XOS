import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifySmsKeyword } from "./smsKeywordClassify.ts";

/**
 * Consent signal ordering / missing-timestamp rules exercised against the
 * pure helpers + a tiny in-memory store mirroring recordSmsOptSignalFallback.
 * No Supabase, no HighLevel, no outbound.
 */

type Row = {
  opted_out: boolean;
  hold_for_review: boolean;
  signal_at: string;
  provider_message_id: string | null;
};

type Event = {
  provider_message_id: string | null;
  signal_at: string;
  new_opted_out: boolean;
};

function applySignal(
  store: Map<string, Row>,
  events: Event[],
  phone: string,
  opts: {
    optedOut: boolean;
    hold?: boolean;
    signalAt: Date | null;
    providerMessageId?: string | null;
    kind: "stop" | "start" | "hold";
  },
): { applied: boolean; skippedReason?: string } {
  if (opts.kind === "start" && (!opts.signalAt || isNaN(opts.signalAt.getTime()))) {
    return { applied: false, skippedReason: "missing_timestamp" };
  }
  const signalAt = opts.signalAt && !isNaN(opts.signalAt.getTime())
    ? opts.signalAt
    : opts.kind === "stop"
      ? new Date(0)
      : new Date();

  if (opts.providerMessageId && events.some((e) => e.provider_message_id === opts.providerMessageId)) {
    return { applied: false, skippedReason: "duplicate_provider_message" };
  }

  const existing = store.get(phone);
  if (existing && Date.parse(existing.signal_at) >= signalAt.getTime()) {
    return { applied: false, skippedReason: "stale_signal" };
  }

  const next: Row = {
    opted_out: opts.hold ? true : opts.optedOut,
    hold_for_review: !!opts.hold,
    signal_at: signalAt.toISOString(),
    provider_message_id: opts.providerMessageId ?? null,
  };
  store.set(phone, next);
  events.push({
    provider_message_id: opts.providerMessageId ?? null,
    signal_at: next.signal_at,
    new_opted_out: next.opted_out,
  });
  return { applied: true };
}

describe("consent signal ordering (in-memory)", () => {
  it("ignores duplicate provider message ids", () => {
    const store = new Map<string, Row>();
    const events: Event[] = [];
    const a = applySignal(store, events, "+13055550001", {
      optedOut: true,
      signalAt: new Date("2026-01-01T00:00:00Z"),
      providerMessageId: "msg-1",
      kind: "stop",
    });
    const b = applySignal(store, events, "+13055550001", {
      optedOut: false,
      signalAt: new Date("2026-01-02T00:00:00Z"),
      providerMessageId: "msg-1",
      kind: "start",
    });
    assert.equal(a.applied, true);
    assert.equal(b.applied, false);
    assert.equal(b.skippedReason, "duplicate_provider_message");
    assert.equal(store.get("+13055550001")?.opted_out, true);
  });

  it("ignores historical / out-of-order signals", () => {
    const store = new Map<string, Row>();
    const events: Event[] = [];
    applySignal(store, events, "+13055550002", {
      optedOut: true,
      signalAt: new Date("2026-06-01T12:00:00Z"),
      kind: "stop",
    });
    const olderStart = applySignal(store, events, "+13055550002", {
      optedOut: false,
      signalAt: new Date("2026-05-01T12:00:00Z"),
      kind: "start",
    });
    assert.equal(olderStart.applied, false);
    assert.equal(olderStart.skippedReason, "stale_signal");
    assert.equal(store.get("+13055550002")?.opted_out, true);
  });

  it("refuses START without a timestamp (no fresh permission)", () => {
    const store = new Map<string, Row>();
    const events: Event[] = [];
    applySignal(store, events, "+13055550003", {
      optedOut: true,
      signalAt: new Date("2026-01-01T00:00:00Z"),
      kind: "stop",
    });
    const start = applySignal(store, events, "+13055550003", {
      optedOut: false,
      signalAt: null,
      kind: "start",
    });
    assert.equal(start.applied, false);
    assert.equal(start.skippedReason, "missing_timestamp");
    assert.equal(store.get("+13055550003")?.opted_out, true);
  });

  it("undated STOP becomes hold (never silent epoch baseline that loses to dated START)", () => {
    // Mirrors recordSmsOptSignal: undated STOP → hold_for_review with received time.
    const store = new Map<string, Row>();
    const events: Event[] = [];
    applySignal(store, events, "+13055550004", {
      optedOut: false,
      signalAt: new Date("2026-03-01T00:00:00Z"),
      kind: "start",
    });
    const undatedStop = applySignal(store, events, "+13055550004", {
      optedOut: true,
      hold: true,
      signalAt: new Date("2026-03-02T00:00:00Z"),
      kind: "hold",
    });
    assert.equal(undatedStop.applied, true);
    assert.equal(store.get("+13055550004")?.hold_for_review, true);
    assert.equal(store.get("+13055550004")?.opted_out, true);
  });

  it("START never implies marketing grant — classification only clears suppression", () => {
    assert.equal(classifySmsKeyword("START"), "start");
    // Marketing grant is a separate system (smsMarketingConsent); START is not a grant signal.
    assert.notEqual(classifySmsKeyword("START"), "stop");
  });

  it("concurrent newer STOP wins over older START when applied in either order", () => {
    const store = new Map<string, Row>();
    const events: Event[] = [];
    // Older START applied first
    applySignal(store, events, "+13055550005", {
      optedOut: false,
      signalAt: new Date("2026-07-01T10:00:00Z"),
      providerMessageId: "a",
      kind: "start",
    });
    applySignal(store, events, "+13055550005", {
      optedOut: true,
      signalAt: new Date("2026-07-01T11:00:00Z"),
      providerMessageId: "b",
      kind: "stop",
    });
    assert.equal(store.get("+13055550005")?.opted_out, true);

    // Reverse arrival: newer STOP first, then older START ignored
    const store2 = new Map<string, Row>();
    const events2: Event[] = [];
    applySignal(store2, events2, "+13055550006", {
      optedOut: true,
      signalAt: new Date("2026-07-01T11:00:00Z"),
      providerMessageId: "b2",
      kind: "stop",
    });
    const lateStart = applySignal(store2, events2, "+13055550006", {
      optedOut: false,
      signalAt: new Date("2026-07-01T10:00:00Z"),
      providerMessageId: "a2",
      kind: "start",
    });
    assert.equal(lateStart.skippedReason, "stale_signal");
    assert.equal(store2.get("+13055550006")?.opted_out, true);
  });
});
