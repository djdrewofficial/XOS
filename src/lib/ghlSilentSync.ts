import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { refreshConversation, syncHighLevelConversations } from "@/lib/highlevel";
import { resolveGhlSyncControls, type GhlSyncControls } from "@/lib/ghlSyncControls";

/* Silent HighLevel conversation synchronization.
   INTENTIONAL BOUNDARY: this module must never import notify, outbox drain,
   Mailgun, Camila, or any outbound send helper. Architectural tests assert that.
   Side effects allowed: mirror conversations/messages, consent updates (via
   sync internals), unread counts, sync health timestamps.

   Global consent-sync health advances ONLY after a durable multi-page sync
   completes every page needed since the last checkpoint. A single-conversation
   refresh never clears a global failure. */

export type SilentSyncResult = {
  ran: boolean;
  skippedReason?: string;
  controls: GhlSyncControls;
  conversations?: number;
  messages?: number;
  refreshed?: string;
  error?: string;
  /** True only when global last_consent_sync_ok was set true this run. */
  globalHealthAdvanced?: boolean;
};

async function loadControls(admin: SupabaseClient): Promise<GhlSyncControls> {
  const { data, error } = await admin
    .from("company_settings")
    .select(
      "ghl_conversation_sync_enabled, ghl_staff_notifications_enabled, ghl_camila_enabled, ghl_automated_customer_responses_enabled",
    )
    .eq("id", true)
    .maybeSingle();
  if (error && !/ghl_conversation_sync_enabled|column .* does not exist/i.test(error.message)) {
    // Unverified controls → treat as all OFF (fail safe).
    return resolveGhlSyncControls(null);
  }
  return resolveGhlSyncControls(data);
}

/**
 * Persist consent-sync health. Returns false when the write itself fails —
 * callers must surface that so a partial success cannot look healthy.
 */
export async function markConsentSync(
  admin: SupabaseClient,
  ok: boolean,
  error?: string | null,
): Promise<{ written: boolean; error?: string }> {
  const payload: Record<string, unknown> = {
    last_consent_sync_at: new Date().toISOString(),
    last_consent_sync_ok: ok,
    last_consent_sync_error: ok ? null : (error ?? "unknown sync error").slice(0, 500),
  };
  const { error: updErr } = await admin.from("hl_sync_state").update(payload).eq("id", true);
  if (updErr) {
    if (/last_consent_sync/i.test(updErr.message)) {
      // Migration 00277 not applied — cannot record health.
      return { written: false, error: updErr.message };
    }
    return { written: false, error: updErr.message };
  }
  return { written: true };
}

/** Incremental or full conversation pull with no notifications / outbound / Camila. */
export async function runSilentConversationSync(
  admin: SupabaseClient,
  opts?: { full?: boolean; maxPages?: number; claimSeconds?: number; force?: boolean },
): Promise<SilentSyncResult> {
  const controls = await loadControls(admin);
  if (!opts?.force && !controls.conversationSyncEnabled) {
    return { ran: false, skippedReason: "conversation_sync_disabled", controls };
  }

  const result = await syncHighLevelConversations(admin, {
    full: opts?.full,
    maxPages: opts?.maxPages,
    claimSeconds: opts?.claimSeconds,
  });

  if (result.error) {
    const mark = await markConsentSync(admin, false, result.error);
    return {
      ran: true,
      controls,
      conversations: result.conversations,
      messages: result.messages,
      error: mark.written ? result.error : `${result.error}; health write failed: ${mark.error}`,
      globalHealthAdvanced: false,
    };
  }

  if (result.skipped) {
    // Claim lost / already synced moments ago — do not touch global health.
    return {
      ran: true,
      controls,
      conversations: result.conversations,
      messages: result.messages,
      skippedReason: result.skipped,
      globalHealthAdvanced: false,
    };
  }

  if (result.incomplete) {
    // Backlog exceeded page budget or partial batch — record failure, keep cursor.
    const reason = result.incompleteReason ?? "sync incomplete (page budget or partial batch)";
    const mark = await markConsentSync(admin, false, reason);
    return {
      ran: true,
      controls,
      conversations: result.conversations,
      messages: result.messages,
      error: mark.written ? reason : `${reason}; health write failed: ${mark.error}`,
      globalHealthAdvanced: false,
    };
  }

  const mark = await markConsentSync(admin, true, null);
  if (!mark.written) {
    return {
      ran: true,
      controls,
      conversations: result.conversations,
      messages: result.messages,
      error: `sync ok but health write failed: ${mark.error}`,
      globalHealthAdvanced: false,
    };
  }

  return {
    ran: true,
    controls,
    conversations: result.conversations,
    messages: result.messages,
    globalHealthAdvanced: true,
  };
}

/**
 * Refresh one conversation silently.
 * NEVER advances global consent-sync health to ok — a single-thread refresh
 * must not clear a global failure. Failures may mark global unhealthy.
 */
export async function runSilentConversationRefresh(
  admin: SupabaseClient,
  conversationId: string,
  opts?: { force?: boolean },
): Promise<SilentSyncResult> {
  const controls = await loadControls(admin);
  if (!opts?.force && !controls.conversationSyncEnabled) {
    return { ran: false, skippedReason: "conversation_sync_disabled", controls, globalHealthAdvanced: false };
  }

  try {
    const refreshed = await refreshConversation(admin, conversationId);
    if (refreshed.error) {
      await markConsentSync(admin, false, refreshed.error);
      return {
        ran: true,
        controls,
        refreshed: conversationId,
        error: refreshed.error,
        globalHealthAdvanced: false,
      };
    }
    // Success on one thread — do NOT markConsentSync(true).
    return {
      ran: true,
      controls,
      refreshed: conversationId,
      conversations: 1,
      messages: refreshed.messages,
      globalHealthAdvanced: false,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await markConsentSync(admin, false, message);
    return { ran: true, controls, refreshed: conversationId, error: message, globalHealthAdvanced: false };
  }
}

/** Expose controls for callers that gate notifications separately. */
export async function readGhlSyncControls(admin: SupabaseClient): Promise<GhlSyncControls> {
  return loadControls(admin);
}
