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
     (documented exception — owner must review before changing)
   - Transactional: blocked by opted_out or hold_for_review
   - Marketing: also requires smsMarketingConsent (START never grants it)

   Consent writes go ONLY through apply_sms_opt_signal RPC (migration 00276).
   There is no non-atomic client fallback — RPC failure returns ok:false so the
   caller can retry and delivery stays blocked while unresolved. */

export type SmsOptSignalResult = {
  ok: boolean;
  phone?: string;
  applied?: boolean;
  skippedReason?: string;
  error?: string;
};

export type RecordSmsOptSignalOpts = {
  /** true = opt out, false = clear opt-out (START). Ignored when holdForReview. */
  optedOut: boolean;
  source: string;
  reason?: string | null;
  /** Provider event time. Required for START. Missing STOP/hold → hold until resolved. */
  signalAt?: Date | null;
  /** Provider message id for idempotency / audit. */
  providerMessageId?: string | null;
  /** Ambiguous language — hold automation without claiming a definitive STOP. */
  holdForReview?: boolean;
};

/** Is this phone currently opted out of SMS? Unknown/invalid → blocked via gate.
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
 * Record an opt-out / opt-in / hold signal via atomic RPC only.
 * - Monotonic on signal_at (stale / out-of-order ignored); STOP wins equal timestamps
 * - Duplicate provider_message_id ignored
 * - Missing timestamp: START never applies; STOP/ambiguous → hold_for_review
 * - START clears opted_out / hold only — never grants marketing permission
 * - RPC failure → ok:false (no non-atomic fallback); caller must retry
 */
export async function recordSmsOptSignal(
  admin: SupabaseClient,
  rawPhone: string | null | undefined,
  opts: RecordSmsOptSignalOpts,
): Promise<SmsOptSignalResult> {
  const phone = toE164(rawPhone ?? "");
  if (!phone) return { ok: false, error: "invalid_phone" };

  let hold = opts.holdForReview === true;
  let optedOut = hold ? true : opts.optedOut;
  let signalAt = opts.signalAt ?? null;
  let source = opts.source;
  let reason = opts.reason ?? null;

  if (!signalAt || isNaN(signalAt.getTime())) {
    if (!opts.optedOut && !hold) {
      // Undated START must never restore permission.
      return { ok: true, phone, applied: false, skippedReason: "missing_timestamp" };
    }
    // Undated STOP / ambiguous → hold until a human or dated signal resolves it.
    // Use received time only for ordering among other undated holds; never as permission.
    hold = true;
    optedOut = true;
    signalAt = new Date();
    source = source.includes("hold") ? source : `${source}_undated_hold`;
    reason = reason ? `${reason} [undated→hold]` : "undated signal held for review";
  }

  const payload = {
    p_phone: phone,
    p_opted_out: optedOut,
    p_hold_for_review: hold,
    p_source: source,
    p_reason: reason,
    p_signal_at: signalAt.toISOString(),
    p_provider_message_id: opts.providerMessageId ?? null,
  };

  const rpc = await admin.rpc("apply_sms_opt_signal", payload);
  if (rpc.error) {
    // No client-side fallback — keep failure visible for retry; delivery stays blocked
    // while consent state is unresolved (checkSmsSuppression / sync health fail closed).
    return {
      ok: false,
      phone,
      applied: false,
      skippedReason: "rpc_unavailable",
      error: rpc.error.message,
    };
  }

  const row = rpc.data as { applied?: boolean; skipped_reason?: string } | null;
  return {
    ok: true,
    phone,
    applied: row?.applied !== false,
    skippedReason: row?.skipped_reason ?? undefined,
  };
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
