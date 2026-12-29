/* Pre-delivery consent gate for automated SMS.
   Rechecked immediately before send (not only at queue time).
   Fail closed on lookup errors and stale / failed / unverified consent sync.

   Disposition:
   - definitive denial (STOP / hold / marketing / DND active) → suppress
   - unverified / transient (sync stale, lookup failed, DND unavailable) → requeue
     so the row can be safely re-evaluated later (never dropped) */

import type { SupabaseClient } from "@supabase/supabase-js";
import { checkSmsSuppression } from "@/lib/smsOptOut";
import { smsMarketingDrainDecision, type MarketingHistoryRow } from "@/lib/smsMarketingConsent";

/**
 * Maximum age of a successful HighLevel consent/conversation sync before
 * automated SMS is blocked. 15 minutes matches the intended sync cron cadence
 * (every few minutes) with headroom for transient failures.
 */
export const CONSENT_SYNC_STALE_MS = 15 * 60 * 1000;

/** Max age of a cached GHL SMS DND observation before re-fetch is required. */
export const GHL_DND_STALE_MS = 5 * 60 * 1000;

export type ConsentSyncHealth = {
  ok: boolean;
  stale: boolean;
  lastSuccessAt: string | null;
  lastError: string | null;
  reason?: string;
  /** How the sync-enabled flag was resolved. */
  syncMode?: "enabled" | "disabled" | "unverified" | "migration_pending";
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
      syncMode: "enabled",
    };
  }
  if (input.lastConsentSyncOk === false) {
    return {
      ok: false,
      stale: true,
      lastSuccessAt: input.lastConsentSyncAt,
      lastError: input.lastConsentSyncError ?? null,
      reason: "last consent sync failed",
      syncMode: "enabled",
    };
  }
  if (now - at > staleMs) {
    return {
      ok: false,
      stale: true,
      lastSuccessAt: input.lastConsentSyncAt,
      lastError: input.lastConsentSyncError ?? null,
      reason: `consent sync stale (>${Math.round(staleMs / 60000)}m)`,
      syncMode: "enabled",
    };
  }
  return {
    ok: true,
    stale: false,
    lastSuccessAt: input.lastConsentSyncAt,
    lastError: null,
    syncMode: "enabled",
  };
}

/**
 * Resolve company_settings.ghl_conversation_sync_enabled without treating
 * failed reads as "disabled". Distinguishes:
 * - enabled / disabled (verified)
 * - migration_pending (column missing)
 * - unverified (query error or missing settings row)
 */
export function resolveSyncEnabledFlag(input: {
  data: { ghl_conversation_sync_enabled?: boolean | null } | null | undefined;
  error: { message?: string } | null | undefined;
}): { mode: ConsentSyncHealth["syncMode"]; enabled: boolean; reason?: string } {
  if (input.error) {
    const msg = input.error.message ?? "";
    if (/ghl_conversation_sync_enabled|column .* does not exist/i.test(msg)) {
      return { mode: "migration_pending", enabled: false, reason: "sync control column missing (migration pending)" };
    }
    return { mode: "unverified", enabled: false, reason: `company_settings read failed: ${msg}` };
  }
  if (input.data == null) {
    return { mode: "unverified", enabled: false, reason: "company_settings row missing" };
  }
  if (input.data.ghl_conversation_sync_enabled === true) {
    return { mode: "enabled", enabled: true };
  }
  return { mode: "disabled", enabled: false };
}

export type SmsDeliveryDecision =
  | { allow: true }
  | {
      allow: false;
      error: string;
      kind: "suppression" | "marketing" | "sync_stale" | "lookup_failed" | "dnd_active" | "dnd_unavailable";
      /** suppress = definitive denial; requeue = hold pending for later re-eval */
      disposition: "suppress" | "requeue";
    };

export type DndFreshness =
  | { status: "clear"; checkedAt: string }
  | { status: "active"; checkedAt: string; reason: string }
  | { status: "unavailable"; reason: string }
  | { status: "stale"; checkedAt: string | null; reason: string };

/** Pure combine of sync health + suppression + marketing + DND for one outbound SMS. */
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
  dnd?: DndFreshness | null;
}): SmsDeliveryDecision {
  if ((input.channel || "SMS").toUpperCase() !== "SMS") return { allow: true };

  if (!input.sync.ok) {
    return {
      allow: false,
      error: input.sync.reason ?? "consent sync not healthy",
      kind: "sync_stale",
      disposition: "requeue",
    };
  }

  if (!input.suppression.ok) {
    return { allow: false, error: input.suppression.reason, kind: "lookup_failed", disposition: "requeue" };
  }
  if (input.suppression.blocked) {
    return { allow: false, error: input.suppression.reason, kind: "suppression", disposition: "suppress" };
  }

  if (input.isMarketing && !input.marketing.send) {
    return { allow: false, error: input.marketing.error, kind: "marketing", disposition: "suppress" };
  }

  if (input.dnd) {
    if (input.dnd.status === "active") {
      return { allow: false, error: input.dnd.reason, kind: "dnd_active", disposition: "suppress" };
    }
    if (input.dnd.status === "unavailable" || input.dnd.status === "stale") {
      return { allow: false, error: input.dnd.reason, kind: "dnd_unavailable", disposition: "requeue" };
    }
  }

  return { allow: true };
}

/**
 * Load sync health from hl_sync_state (columns added in proposed 00277).
 * - Intentionally disabled OR migration pending → skip staleness (sync not source of truth yet)
 * - Unverified settings read → fail closed (requeue)
 * - Enabled → enforce last successful full sync freshness
 */
export async function loadConsentSyncHealth(admin: SupabaseClient): Promise<ConsentSyncHealth> {
  try {
    const settingsRes = await admin
      .from("company_settings")
      .select("ghl_conversation_sync_enabled")
      .eq("id", true)
      .maybeSingle();

    const flag = resolveSyncEnabledFlag({
      data: settingsRes.data as { ghl_conversation_sync_enabled?: boolean | null } | null,
      error: settingsRes.error,
    });

    if (flag.mode === "unverified") {
      return {
        ok: false,
        stale: true,
        lastSuccessAt: null,
        lastError: flag.reason ?? null,
        reason: flag.reason ?? "sync enablement unverified",
        syncMode: "unverified",
      };
    }

    if (flag.mode === "disabled" || flag.mode === "migration_pending") {
      // Sync not the source of truth yet — do not enforce staleness.
      // STOP/hold/marketing/DND gates still apply at send time.
      return {
        ok: true,
        stale: false,
        lastSuccessAt: null,
        lastError: null,
        syncMode: flag.mode,
        reason: flag.reason,
      };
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
        syncMode: "enabled",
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
      syncMode: "unverified",
    };
  }
}

/** Evaluate a cached DND observation for freshness. */
export function evaluateDndFreshness(input: {
  dndActive: boolean | null | undefined;
  checkedAt: string | null | undefined;
  nowMs?: number;
  staleMs?: number;
}): DndFreshness {
  if (input.dndActive == null || !input.checkedAt) {
    return { status: "unavailable", reason: "GHL SMS DND status unavailable" };
  }
  const at = Date.parse(input.checkedAt);
  if (isNaN(at)) return { status: "unavailable", reason: "GHL SMS DND timestamp invalid" };
  const now = input.nowMs ?? Date.now();
  const staleMs = input.staleMs ?? GHL_DND_STALE_MS;
  if (now - at > staleMs) {
    return { status: "stale", checkedAt: input.checkedAt, reason: "GHL SMS DND observation stale" };
  }
  if (input.dndActive) {
    return { status: "active", checkedAt: input.checkedAt, reason: "GHL SMS DND is active" };
  }
  return { status: "clear", checkedAt: input.checkedAt };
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
    dnd?: DndFreshness | null;
  },
): Promise<SmsDeliveryDecision> {
  const sync =
    input.bypassSyncStaleness
      ? { ok: true, stale: false, lastSuccessAt: null, lastError: null, syncMode: "disabled" as const }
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
    dnd: input.dnd ?? null,
  });
}
