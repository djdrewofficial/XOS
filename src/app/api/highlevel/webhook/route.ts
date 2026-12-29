import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  readGhlSyncControls,
  runSilentConversationRefresh,
  runSilentConversationSync,
} from "@/lib/ghlSilentSync";
import { staffNotificationsAllowed, automatedResponsesAllowed, camilaAllowed } from "@/lib/ghlSyncControls";
import { classifySmsKeyword } from "@/lib/smsKeywordClassify";
import { headerMatchesSecret } from "@/lib/timingSafe";

/* Real-time inbound push from HighLevel (PUBLIC route — exempted in middleware).
   Auth: header x-xos-key must match CRON_SECRET (same as before).

   SILENT BY DEFAULT: conversation sync is gated by
   company_settings.ghl_conversation_sync_enabled (default OFF). Staff
   notifications, Camila, and automated customer responses each have their own
   flag (also default OFF). Opt-out / hold inbound bodies never trigger staff
   alerts. Provider message ids dedupe notification attempts. */

export const dynamic = "force-dynamic";

function findString(obj: unknown, keys: string[]): string | null {
  if (!obj || typeof obj !== "object") return null;
  const record = obj as Record<string, unknown>;
  for (const key of keys) {
    const v = record[key];
    if (typeof v === "string" && v) return v;
  }
  for (const v of Object.values(record)) {
    if (v && typeof v === "object") {
      const found = findString(v, keys);
      if (found) return found;
    }
  }
  return null;
}

export async function POST(req: Request) {
  if (!headerMatchesSecret(req.headers.get("x-xos-key"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let payload: unknown = null;
  try {
    payload = await req.json();
  } catch {
    /* empty/non-JSON body still triggers a sync below when enabled */
  }

  const supabase = createAdminClient();
  const controls = await readGhlSyncControls(supabase);

  if (!controls.conversationSyncEnabled) {
    return NextResponse.json({
      ok: true,
      synced: false,
      reason: "conversation_sync_disabled",
      controls,
    });
  }

  const conversationId = findString(payload, ["conversationId", "conversation_id"]);
  const contactId = findString(payload, ["contactId", "contact_id"]);
  const providerMessageId = findString(payload, ["messageId", "message_id", "id"]);
  const bodyText = findString(payload, ["body", "message", "text"]);

  let target: string | null = conversationId;
  if (!target && contactId) {
    const { data } = await supabase
      .from("hl_conversations")
      .select("id")
      .eq("hl_contact_id", contactId)
      .maybeSingle();
    target = data?.id ?? null;
  }

  let syncResult;
  if (target) {
    syncResult = await runSilentConversationRefresh(supabase, target);
  } else {
    syncResult = await runSilentConversationSync(supabase, { maxPages: 1, claimSeconds: 5 });
  }

  // Retryable: surface sync errors so the caller / scheduler can retry.
  if (syncResult.error) {
    return NextResponse.json(
      { ok: false, sync: syncResult, controls, retryable: true },
      { status: 503 },
    );
  }

  const sideEffects = {
    staffNotification: false as boolean | string,
    automatedResponse: false as boolean | string,
    camila: false as boolean | string,
  };

  // Never alert staff about opt-out / hold inbound bodies (no external delivery).
  const inboundClass = classifySmsKeyword(bodyText);
  const suppressOptOutNotice = inboundClass === "stop" || inboundClass === "hold";

  if (
    staffNotificationsAllowed(controls) &&
    target &&
    syncResult.ran &&
    !syncResult.error &&
    !suppressOptOutNotice
  ) {
    try {
      // Dedupe by provider message id via rate-limit table (no new migration).
      if (providerMessageId) {
        const { isRateLimited, recordRateHit } = await import("@/lib/rateLimit");
        const key = `inbound_notice:${providerMessageId}`;
        if (await isRateLimited(supabase, key, "ghl_webhook", 1, 30 * 24 * 60 * 60 * 1000)) {
          sideEffects.staffNotification = "duplicate_suppressed";
        } else {
          await recordRateHit(supabase, key, "ghl_webhook", 30 * 24 * 60 * 60 * 1000);
        }
      }
      if (sideEffects.staffNotification !== "duplicate_suppressed") {
        const { dispatchNotification } = await import("@/lib/notify");
        const { data: conv } = await supabase.from("hl_conversations").select("client_id").eq("id", target).maybeSingle();
        let eventId: string | null = null;
        if (conv?.client_id) {
          const { data: ev } = await supabase
            .from("events")
            .select("id")
            .eq("client_id", conv.client_id)
            .is("archived_at", null)
            .order("event_date", { ascending: false })
            .limit(1)
            .maybeSingle();
          eventId = (ev?.id as string | null) ?? null;
        }
        await dispatchNotification(supabase, "inbound_message", { eventId });
        sideEffects.staffNotification = true;
      }
    } catch (err) {
      sideEffects.staffNotification = err instanceof Error ? err.message : "failed";
    }
  } else if (suppressOptOutNotice) {
    sideEffects.staffNotification = "opt_out_notice_suppressed";
  }

  if (automatedResponsesAllowed(controls)) {
    sideEffects.automatedResponse = "disabled_noop";
  }

  if (camilaAllowed(controls)) {
    sideEffects.camila = "disabled_noop";
  }

  return NextResponse.json({
    ok: true,
    sync: syncResult,
    sideEffects,
    controls,
  });
}
