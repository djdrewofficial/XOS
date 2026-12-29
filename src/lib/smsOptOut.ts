import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { toE164 } from "@/lib/phone";
import {
  classifySmsKeyword,
  START_KEYWORDS,
  STOP_KEYWORDS,
  type SmsKeywordClass,
} from "@/lib/smsKeywordClassify";

export { classifySmsKeyword, START_KEYWORDS, STOP_KEYWORDS };
export type { SmsKeywordClass };

/* XOS-owned SMS opt-out (STOP) list — TCPA suppression checked before every
   queued SMS is sent (processSmsOutbox). Populated from inbound STOP/START/HOLD
   during HighLevel conversation sync and by staff on the client page.
   Keyed by E.164 phone.

   Consent layers (kept separate):
   - Authentication (OTP/login): sendDirectSms — not gated by this list
   - Transactional: blocked by opted_out or hold_for_review
   - Marketing: also requires smsMarketingConsent (START never grants it) */

export type SmsOptSignalResult = {
  ok: boolean;
  phone?: string;
  applied?: boolean;
  skippedReason?: string;
};

export type RecordSmsOptSignalOpts = {
  /** true = opt out, false = clear opt-out (START). Ignored when holdForReview. */
  optedOut: boolean;
  source: string;
  reason?: string | null;
  /** Provider event time. Required for START. Missing STOP uses epoch baseline. */
  signalAt?: Date | null;
  /** Provider message id for idempotency / audit. */
  providerMessageId?: string | null;
  /** Ambiguous language — hold automation without claiming a definitive STOP. */
  holdForReview?: boolean;
};

const EPOCH = new Date(0);

/** Is this phone currently opted out of SMS? Unknown/invalid number → false.
    Prefer checkSmsSuppression() at automated send time (fails closed). */
export async function isPhoneOptedOut(admin: SupabaseClient, rawPhone: string | null | undefined): Promise<boolean> {
  const gate = await checkSmsSuppression(admin, rawPhone);
  return gate.blocked;
}

export type SmsSuppressionGate =
  | { ok: true; blocked: false; phone: string }
  | { ok: true; blocked: true; phone: string; reason: string }
  | { ok: false; blocked: true; phone: string | null; reason: string };

/**
 * Fail-closed suppression check for automated SMS delivery.
 * Blocks on opted_out, hold_for_review, or any lookup error.
 * Missing row = not opted out (transactional default); marketing is separate.
 */
export async function checkSmsSuppression(
  admin: SupabaseClient,
  rawPhone: string | null | undefined,
): Promise<SmsSuppressionGate> {
  const phone = toE164(rawPhone ?? "");
  if (!phone) return { ok: false, blocked: true, phone: null, reason: "invalid phone number" };
  try {
    const { data, error } = await admin
      .from("sms_opt_outs")
      .select("opted_out, hold_for_review")
      .eq("phone", phone)
      .maybeSingle();
    if (error) {
      // Column may not exist until 00276 — fall back to opted_out only.
      if (/hold_for_review/i.test(error.message)) {
        const fallback = await admin.from("sms_opt_outs").select("opted_out").eq("phone", phone).maybeSingle();
        if (fallback.error) {
          return { ok: false, blocked: true, phone, reason: `consent lookup failed: ${fallback.error.message}` };
        }
        if (fallback.data?.opted_out === true) {
          return { ok: true, blocked: true, phone, reason: "recipient opted out of SMS (STOP)" };
        }
        return { ok: true, blocked: false, phone };
      }
      return { ok: false, blocked: true, phone, reason: `consent lookup failed: ${error.message}` };
    }
    if (data?.hold_for_review === true) {
      return { ok: true, blocked: true, phone, reason: "SMS held for human review (ambiguous consent signal)" };
    }
    if (data?.opted_out === true) {
      return { ok: true, blocked: true, phone, reason: "recipient opted out of SMS (STOP)" };
    }
    return { ok: true, blocked: false, phone };
  } catch (err) {
    return {
      ok: false,
      blocked: true,
      phone,
      reason: `consent lookup failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Record an opt-out / opt-in / hold signal.
 * - Monotonic on signal_at (stale / out-of-order ignored)
 * - Duplicate provider_message_id ignored
 * - Missing timestamp: START never applies; STOP applies only as epoch baseline
 * - START clears opted_out / hold only — never grants marketing permission
 * Prefers atomic RPC apply_sms_opt_signal when migration 00276 is applied.
 */
export async function recordSmsOptSignal(
  admin: SupabaseClient,
  rawPhone: string | null | undefined,
  opts: RecordSmsOptSignalOpts,
): Promise<SmsOptSignalResult> {
  const phone = toE164(rawPhone ?? "");
  if (!phone) return { ok: false };

  const hold = opts.holdForReview === true;
  let signalAt = opts.signalAt ?? null;

  if (!signalAt || isNaN(signalAt.getTime())) {
    if (hold) {
      // Hold without a provider time: use now for received ordering only via RPC received_at.
      signalAt = new Date();
    } else if (opts.optedOut) {
      // Undated STOP: baseline suppression that never beats a dated decision.
      signalAt = EPOCH;
    } else {
      // Undated START must never create fresh permission.
      return { ok: true, phone, applied: false, skippedReason: "missing_timestamp" };
    }
  }

  const payload = {
    p_phone: phone,
    p_opted_out: hold ? true : opts.optedOut, // hold also blocks delivery
    p_hold_for_review: hold,
    p_source: opts.source,
    p_reason: opts.reason ?? null,
    p_signal_at: signalAt.toISOString(),
    p_provider_message_id: opts.providerMessageId ?? null,
  };

  // Atomic path (migration 00276).
  const rpc = await admin.rpc("apply_sms_opt_signal", payload);
  if (!rpc.error) {
    const row = rpc.data as { applied?: boolean; skipped_reason?: string } | null;
    return {
      ok: true,
      phone,
      applied: row?.applied !== false,
      skippedReason: row?.skipped_reason ?? undefined,
    };
  }

  // Fallback when RPC is not yet applied: conditional client-side upsert + best-effort audit.
  return recordSmsOptSignalFallback(admin, phone, {
    optedOut: hold ? true : opts.optedOut,
    holdForReview: hold,
    source: opts.source,
    reason: opts.reason ?? null,
    signalAt,
    providerMessageId: opts.providerMessageId ?? null,
  });
}

async function recordSmsOptSignalFallback(
  admin: SupabaseClient,
  phone: string,
  opts: {
    optedOut: boolean;
    holdForReview: boolean;
    source: string;
    reason: string | null;
    signalAt: Date;
    providerMessageId: string | null;
  },
): Promise<SmsOptSignalResult> {
  if (opts.providerMessageId) {
    const { data: prior } = await admin
      .from("sms_consent_events")
      .select("id")
      .eq("provider_message_id", opts.providerMessageId)
      .maybeSingle();
    if (prior) return { ok: true, phone, applied: false, skippedReason: "duplicate_provider_message" };
  }

  const { data: existing, error: readErr } = await admin
    .from("sms_opt_outs")
    .select("opted_out, hold_for_review, signal_at, source, reason")
    .eq("phone", phone)
    .maybeSingle();

  // If hold_for_review column missing, retry without it.
  let row = existing as {
    opted_out?: boolean;
    hold_for_review?: boolean;
    signal_at?: string;
    source?: string | null;
    reason?: string | null;
  } | null;
  if (readErr && /hold_for_review/i.test(readErr.message)) {
    const fb = await admin.from("sms_opt_outs").select("opted_out, signal_at, source, reason").eq("phone", phone).maybeSingle();
    if (fb.error) return { ok: false };
    row = fb.data;
  } else if (readErr) {
    return { ok: false };
  }

  if (row?.signal_at && new Date(row.signal_at).getTime() >= opts.signalAt.getTime()) {
    return { ok: true, phone, applied: false, skippedReason: "stale_signal" };
  }

  const nowIso = new Date().toISOString();
  const next = {
    phone,
    opted_out: opts.optedOut,
    hold_for_review: opts.holdForReview,
    source: opts.source,
    reason: opts.reason,
    signal_at: opts.signalAt.toISOString(),
    provider_message_id: opts.providerMessageId,
    updated_at: nowIso,
  };

  const { error } = await admin.from("sms_opt_outs").upsert(next, { onConflict: "phone" });
  if (error) {
    // Retry without new columns if migration not applied.
    if (/hold_for_review|provider_message_id/i.test(error.message)) {
      const { error: e2 } = await admin.from("sms_opt_outs").upsert(
        {
          phone,
          opted_out: opts.optedOut,
          source: opts.source,
          reason: opts.reason,
          signal_at: opts.signalAt.toISOString(),
          updated_at: nowIso,
        },
        { onConflict: "phone" },
      );
      if (e2) return { ok: false };
    } else {
      return { ok: false };
    }
  }

  // Best-effort audit trail (table may not exist yet).
  await admin.from("sms_consent_events").insert({
    phone,
    old_opted_out: row?.opted_out ?? null,
    old_hold_for_review: row?.hold_for_review ?? null,
    new_opted_out: opts.optedOut,
    new_hold_for_review: opts.holdForReview,
    source: opts.source,
    reason: opts.reason,
    provider_message_id: opts.providerMessageId,
    signal_at: opts.signalAt.toISOString(),
    received_at: nowIso,
  });

  return { ok: true, phone, applied: true };
}

/**
 * Apply classification from an inbound message body to the suppression list.
 * START never grants marketing consent — only clears STOP / hold.
 */
export async function applyInboundSmsConsent(
  admin: SupabaseClient,
  opts: {
    phone: string | null | undefined;
    body: string | null | undefined;
    signalAt?: Date | null;
    providerMessageId?: string | null;
    sourcePrefix?: string;
  },
): Promise<{ kind: SmsKeywordClass; result?: SmsOptSignalResult }> {
  const kind = classifySmsKeyword(opts.body);
  if (!kind) return { kind: null };
  const sourcePrefix = opts.sourcePrefix ?? "inbound";
  if (kind === "hold") {
    const result = await recordSmsOptSignal(admin, opts.phone, {
      optedOut: true,
      holdForReview: true,
      source: `${sourcePrefix}_hold`,
      reason: (opts.body ?? "").slice(0, 120),
      signalAt: opts.signalAt,
      providerMessageId: opts.providerMessageId,
    });
    return { kind, result };
  }
  if (kind === "stop") {
    const result = await recordSmsOptSignal(admin, opts.phone, {
      optedOut: true,
      source: `${sourcePrefix}_stop`,
      reason: (opts.body ?? "").slice(0, 120),
      signalAt: opts.signalAt,
      providerMessageId: opts.providerMessageId,
    });
    return { kind, result };
  }
  // start — clear suppression only; marketing consent is unchanged
  const result = await recordSmsOptSignal(admin, opts.phone, {
    optedOut: false,
    holdForReview: false,
    source: `${sourcePrefix}_start`,
    reason: (opts.body ?? "").slice(0, 120),
    signalAt: opts.signalAt,
    providerMessageId: opts.providerMessageId,
  });
  return { kind, result };
}

export type SmsOptStatus = {
  phone: string | null;
  optedOut: boolean;
  holdForReview: boolean;
  source: string | null;
  reason: string | null;
  updatedAt: string | null;
};

/** Current opt-out status for a phone, for display in the UI. */
export async function getSmsOptStatus(admin: SupabaseClient, rawPhone: string | null | undefined): Promise<SmsOptStatus> {
  const phone = toE164(rawPhone ?? "");
  if (!phone) return { phone: null, optedOut: false, holdForReview: false, source: null, reason: null, updatedAt: null };
  const { data, error } = await admin
    .from("sms_opt_outs")
    .select("opted_out, hold_for_review, source, reason, updated_at")
    .eq("phone", phone)
    .maybeSingle();
  if (error && /hold_for_review/i.test(error.message)) {
    const fb = await admin.from("sms_opt_outs").select("opted_out, source, reason, updated_at").eq("phone", phone).maybeSingle();
    return {
      phone,
      optedOut: fb.data?.opted_out === true,
      holdForReview: false,
      source: (fb.data?.source as string | null) ?? null,
      reason: (fb.data?.reason as string | null) ?? null,
      updatedAt: (fb.data?.updated_at as string | null) ?? null,
    };
  }
  return {
    phone,
    optedOut: data?.opted_out === true,
    holdForReview: data?.hold_for_review === true,
    source: (data?.source as string | null) ?? null,
    reason: (data?.reason as string | null) ?? null,
    updatedAt: (data?.updated_at as string | null) ?? null,
  };
}
