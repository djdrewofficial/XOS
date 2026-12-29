/* Pre-delivery consent gate for automated SMS.
   Rechecked immediately before send (not only at queue time).
   Fail closed on lookup errors and stale / failed consent sync. */

import type { SupabaseClient } from "@supabase/supabase-js";
import { checkSmsSuppression } from "@/lib/smsOptOut";
import { smsMarketingDrainDecision, type MarketingHistoryRow } from "@/lib/smsMarketingConsent";

/**
 * Maximum age of a successful HighLevel consent/conversation sync before
 * automated SMS is blocked. 15 minutes matches the intended sync cron cadence
 * (every few minutes) with headroom for transient failures.
 */
export const CONSENT_SYNC_STALE_MS = 15 * 60 * 1000;

export type ConsentSyncHealth = {
  ok: boolean;
  stale: boolean;
  lastSuccessAt: string | null;
  lastError: string | null;
  reason?: string;
};

/** Evaluate whether consent sync is healthy enough to allow automated SMS. */
export function evaluateConsentSyncHealth(input: {
  lastConsentSyncAt: string | null | undefined;
  lastConsentSyncOk: boolean | null | undefined;
  lastConsentSyncError?: string | null;
  nowMs?: number;
  staleMs?: number;
}): ConsentSyncHealth {
  const now = input.nowMs ?? Date.now();
  const staleMs = input.staleMs ?? CONSENT_SYNC_STALE_MS;
  const at = input.lastConsentSyncAt ? Date.parse(input.lastConsentSyncAt) : NaN;
  if (!input.lastConsentSyncAt || isNaN(at)) {
    return {
      ok: false,
      stale: true,
      lastSuccessAt: null,
      lastError: input.lastConsentSyncError ?? null,
      reason: "consent sync has never succeeded",
    };
  }
  if (input.lastConsentSyncOk === false) {
    return {
      ok: false,
      stale: true,
      lastSuccessAt: input.lastConsentSyncAt,
      lastError: input.lastConsentSyncError ?? null,
      reason: "last consent sync failed",
    };
  }
  if (now - at > staleMs) {
    return {
      ok: false,
      stale: true,
      lastSuccessAt: input.lastConsentSyncAt,
      lastError: input.lastConsentSyncError ?? null,
      reason: `consent sync stale (>${Math.round(staleMs / 60000)}m)`,
    };
  }
  return {
    ok: true,
    stale: false,
    lastSuccessAt: input.lastConsentSyncAt,
    lastError: null,
  };
}

export type SmsDeliveryDecision =
  | { allow: true }
  | { allow: false; error: string; kind: "suppression" | "marketing" | "sync_stale" | "lookup_failed" };

/**
 * Pure combine of sync health + suppression + marketing for one outbound SMS.
 * Authentication/OTP traffic should not use this gate (sendDirectSms path).
 */
export function decideAutomatedSmsDelivery(input: {
  channel: string;
  toNumber: string | null | undefined;
  isMarketing: boolean;
  sync: ConsentSyncHealth;
  suppression:
    | { ok: true; blocked: false; phone: string }
    | { ok: true; blocked: true; phone: string; reason: string }
    | { ok: false; blocked: true; phone: string | null; reason: string };
  marketing: ReturnType<typeof smsMarketingDrainDecision>;
}): SmsDeliveryDecision {
  if ((input.channel || "SMS").toUpperCase() !== "SMS") return { allow: true };

  if (!input.sync.ok) {
    return { allow: false, error: input.sync.reason ?? "consent sync not healthy", kind: "sync_stale" };
  }

  if (!input.suppression.ok) {
    return { allow: false, error: input.suppression.reason, kind: "lookup_failed" };
  }
  if (input.suppression.blocked) {
    return { allow: false, error: input.suppression.reason, kind: "suppression" };
  }

  if (input.isMarketing && !input.marketing.send) {
    return { allow: false, error: input.marketing.error, kind: "marketing" };
  }

  return { allow: true };
}

/**
 * Load sync health from hl_sync_state (columns added in proposed 00277).
 * When conversation sync is disabled (or control columns missing), returns
 * healthy so transactional SMS is not frozen before silent sync is turned on.
 * Once sync is enabled, failed/stale sync fails closed.
 */
export async function loadConsentSyncHealth(admin: SupabaseClient): Promise<ConsentSyncHealth> {
  try {
    const { data: settings } = await admin
      .from("company_settings")
      .select("ghl_conversation_sync_enabled")
      .eq("id", true)
      .maybeSingle();

    // Sync not enabled yet (or migration not applied) → do not enforce staleness.
    if (settings?.ghl_conversation_sync_enabled !== true) {
      return { ok: true, stale: false, lastSuccessAt: null, lastError: null };
    }

    const { data, error } = await admin
      .from("hl_sync_state")
      .select("last_consent_sync_at, last_consent_sync_ok, last_consent_sync_error")
      .eq("id", true)
      .maybeSingle();
    if (error) {
      return {
        ok: false,
        stale: true,
        lastSuccessAt: null,
        lastError: error.message,
        reason: "consent sync health unavailable while sync is enabled",
      };
    }
    return evaluateConsentSyncHealth({
      lastConsentSyncAt: (data?.last_consent_sync_at as string | null) ?? null,
      lastConsentSyncOk: data?.last_consent_sync_ok === true ? true : data?.last_consent_sync_ok === false ? false : null,
      lastConsentSyncError: (data?.last_consent_sync_error as string | null) ?? null,
    });
  } catch (err) {
    return {
      ok: false,
      stale: true,
      lastSuccessAt: null,
      lastError: err instanceof Error ? err.message : String(err),
      reason: "consent sync health lookup failed",
    };
  }
}

/** Full async gate used by processSmsOutbox immediately before delivery. */
export async function gateAutomatedSmsDelivery(
  admin: SupabaseClient,
  input: {
    channel: string;
    toNumber: string | null | undefined;
    isMarketing: boolean;
    clientId: string | null;
    legacyOptIn: boolean;
    accountAuthUserId: string | null;
    currentCellPhone: string | null;
    historyReadOk: boolean;
    history: MarketingHistoryRow[];
    /** When true, skip the sync-staleness check (manual staff reply / bypass). */
    bypassSyncStaleness?: boolean;
    syncHealth?: ConsentSyncHealth;
  },
): Promise<SmsDeliveryDecision> {
  const sync =
    input.bypassSyncStaleness
      ? { ok: true, stale: false, lastSuccessAt: null, lastError: null }
      : (input.syncHealth ?? (await loadConsentSyncHealth(admin)));

  const suppression = await checkSmsSuppression(admin, input.toNumber);
  const marketing = smsMarketingDrainDecision({
    isMarketing: input.isMarketing,
    clientId: input.clientId,
    legacyOptIn: input.legacyOptIn,
    accountAuthUserId: input.accountAuthUserId,
    currentCellPhone: input.currentCellPhone,
    toNumber: input.toNumber ?? null,
    historyReadOk: input.historyReadOk,
    history: input.history,
  });

  return decideAutomatedSmsDelivery({
    channel: input.channel,
    toNumber: input.toNumber,
    isMarketing: input.isMarketing,
    sync,
    suppression,
    marketing,
  });
}
