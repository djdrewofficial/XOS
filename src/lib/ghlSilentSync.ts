import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { refreshConversation, syncHighLevelConversations } from "@/lib/highlevel";
import { resolveGhlSyncControls, type GhlSyncControls } from "@/lib/ghlSyncControls";

/* Silent HighLevel conversation synchronization.
   INTENTIONAL BOUNDARY: this module must never import notify, outbox drain,
   Mailgun, Camila, or any outbound send helper. Architectural tests assert that.
   Side effects allowed: mirror conversations/messages, consent updates (via
   sync internals), unread counts, sync health timestamps. */

export type SilentSyncResult = {
  ran: boolean;
  skippedReason?: string;
  controls: GhlSyncControls;
  conversations?: number;
  messages?: number;
  refreshed?: string;
  error?: string;
};

async function loadControls(admin: SupabaseClient): Promise<GhlSyncControls> {
  const { data } = await admin
    .from("company_settings")
    .select(
      "ghl_conversation_sync_enabled, ghl_staff_notifications_enabled, ghl_camila_enabled, ghl_automated_customer_responses_enabled",
    )
    .eq("id", true)
    .maybeSingle();
  return resolveGhlSyncControls(data);
}

async function markConsentSync(
  admin: SupabaseClient,
  ok: boolean,
  error?: string | null,
): Promise<void> {
  const payload: Record<string, unknown> = {
    last_consent_sync_at: new Date().toISOString(),
    last_consent_sync_ok: ok,
    last_consent_sync_error: ok ? null : (error ?? "unknown sync error").slice(0, 500),
  };
  const { error: updErr } = await admin.from("hl_sync_state").update(payload).eq("id", true);
  if (updErr && /last_consent_sync/i.test(updErr.message)) {
    // Migration 00277 not applied — sync still ran; health columns absent.
    return;
  }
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
    await markConsentSync(admin, false, result.error);
    return {
      ran: true,
      controls,
      conversations: result.conversations,
      messages: result.messages,
      error: result.error,
    };
  }

  if (!result.skipped) {
    await markConsentSync(admin, true, null);
  }

  return {
    ran: true,
    controls,
    conversations: result.conversations,
    messages: result.messages,
    skippedReason: result.skipped ?? undefined,
  };
}

/** Refresh one conversation silently (webhook path when conversation id is known). */
export async function runSilentConversationRefresh(
  admin: SupabaseClient,
  conversationId: string,
  opts?: { force?: boolean },
): Promise<SilentSyncResult> {
  const controls = await loadControls(admin);
  if (!opts?.force && !controls.conversationSyncEnabled) {
    return { ran: false, skippedReason: "conversation_sync_disabled", controls };
  }

  try {
    await refreshConversation(admin, conversationId);
    await markConsentSync(admin, true, null);
    return { ran: true, controls, refreshed: conversationId, conversations: 1 };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await markConsentSync(admin, false, message);
    return { ran: true, controls, refreshed: conversationId, error: message };
  }
}

/** Expose controls for callers that gate notifications separately. */
export async function readGhlSyncControls(admin: SupabaseClient): Promise<GhlSyncControls> {
  return loadControls(admin);
}
