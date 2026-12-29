import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isSuppressedByCommsPause, pausedEventIdSet } from "@/lib/commsPause";
import {
  recordOutboundEmailComms,
  type EmailCommsLogDeps,
  type EmailCommsLogInput,
} from "@/lib/emailCommsLog";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
// toE164 lives in lib/phone (neutral module) so lib/smsOptOut can use it without a
// circular import back to this file. Re-exported below for existing importers.
import { toE164 } from "@/lib/phone";
import { applyInboundSmsConsent } from "@/lib/smsOptOut";
import { type MarketingHistoryRow } from "@/lib/smsMarketingConsent";
import {
  evaluateDndFreshness,
  gateAutomatedSmsDelivery,
  loadConsentSyncHealth,
  type DndFreshness,
} from "@/lib/smsDeliveryGate";
import { fetchWithTimeout } from "@/lib/fetchTimeout";

/* ============ HighLevel (LeadConnector API v2) config ============
   Set in .env.local (and Netlify env for prod):
     HIGHLEVEL_PI_TOKEN    — sub-account Settings → Private Integrations
                             (scopes: Contacts read/write, Conversations/Messages write)
     HIGHLEVEL_LOCATION_ID — the sub-account id
   SMS goes through a GHL contact, so sending is: upsert contact by phone →
   POST the message. Replies thread into the GHL Conversations inbox. */

const API_BASE = "https://services.leadconnectorhq.com";

function highlevelConfig() {
  return {
    token: process.env.HIGHLEVEL_PI_TOKEN,
    locationId: process.env.HIGHLEVEL_LOCATION_ID,
  };
}

export function isHighLevelConfigured(): boolean {
  const { token, locationId } = highlevelConfig();
  return !!(token && locationId);
}

/** US-centric E.164 normalization — GHL matches/creates contacts by phone. */
export { toE164 };

async function hlFetch(
  path: string,
  version: string,
  body?: Record<string, unknown>
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: string }> {
  const { token } = highlevelConfig();
  try {
    const res = await fetchWithTimeout(`${API_BASE}${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Version: version,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, error: `${res.status}: ${text.slice(0, 300)}` };
    return { ok: true, data: text ? JSON.parse(text) : {} };
  } catch (err) {
    return { ok: false, error: String(err).slice(0, 300) };
  }
}

/** Find-or-create the GHL contact for this phone number. */
async function upsertContact(opts: {
  phone: string;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
}): Promise<{ ok: true; contactId: string } | { ok: false; error: string }> {
  const { locationId } = highlevelConfig();
  const result = await hlFetch("/contacts/upsert", "2021-07-28", {
    locationId,
    phone: opts.phone,
    ...(opts.firstName ? { firstName: opts.firstName } : {}),
    ...(opts.lastName ? { lastName: opts.lastName } : {}),
    ...(opts.email ? { email: opts.email } : {}),
  });
  if (!result.ok) return result;
  const contact = result.data.contact as { id?: string } | undefined;
  if (!contact?.id) return { ok: false, error: "upsert returned no contact id" };
  return { ok: true, contactId: contact.id };
}

export type CommChannel = "SMS" | "Email" | "WhatsApp" | "IG" | "FB" | "GMB";

/** Plain text → simple email HTML (line breaks preserved, links clickable by clients). */
function textToEmailHtml(text: string): string {
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "<br>");
  return `<div style="font-family:ui-sans-serif,system-ui,'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.6;color:#2c2c33;">${escaped}</div>`;
}

/** Low-level send to an existing GHL contact on any conversation channel.
    attachments = publicly fetchable URLs (the sms-media bucket / GHL CDN). */
async function sendConversationMessage(
  contactId: string,
  opts: {
    channel: CommChannel;
    body: string;
    subject?: string | null;
    toEmail?: string | null;
    attachments?: string[];
    replyMessageId?: string | null;
  }
): Promise<{ ok: true; messageId: string | null } | { ok: false; error: string }> {
  const payload: Record<string, unknown> = {
    type: opts.channel,
    contactId,
    ...(opts.attachments?.length ? { attachments: opts.attachments } : {}),
  };
  if (opts.channel === "Email") {
    payload.html = textToEmailHtml(opts.body);
    if (opts.replyMessageId) {
      // continue the existing email chain — GHL threads it and handles "Re:"
      payload.replyMessageId = opts.replyMessageId;
      if (opts.subject) payload.subject = opts.subject;
    } else {
      payload.subject = opts.subject || "Message from Xpress Entertainment";
    }
    if (opts.toEmail) payload.emailTo = opts.toEmail;
  } else {
    payload.message = opts.body;
  }
  const result = await hlFetch("/conversations/messages", "2021-04-15", payload);
  if (!result.ok) return result;
  const id = (result.data.messageId ?? result.data.msg ?? null) as string | null;
  return { ok: true, messageId: typeof id === "string" ? id : null };
}

/** Find-or-create the GHL contact for this email address (email is the match
    key). Used by the email outbox so a sent email threads into the contact's
    conversation. */
async function upsertContactByEmail(opts: {
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
}): Promise<{ ok: true; contactId: string } | { ok: false; error: string }> {
  const { locationId } = highlevelConfig();
  const result = await hlFetch("/contacts/upsert", "2021-07-28", {
    locationId,
    email: opts.email,
    ...(opts.firstName ? { firstName: opts.firstName } : {}),
    ...(opts.lastName ? { lastName: opts.lastName } : {}),
    ...(opts.phone ? { phone: opts.phone } : {}),
  });
  if (!result.ok) return result;
  const contact = result.data.contact as { id?: string } | undefined;
  if (!contact?.id) return { ok: false, error: "upsert returned no contact id" };
  return { ok: true, contactId: contact.id };
}

/** Sends a fully-rendered HTML email through HighLevel so it threads into the
    recipient's conversation (visible in the event Comms tab and HighLevel).
    Unlike sendConversationMessage's plain-text Email path, this passes the
    branded HTML through untouched. attachmentUrls must be publicly fetchable
    (GHL downloads them at send time) — the outbox hands it signed storage URLs. */
export async function sendEmailViaHighLevel(opts: {
  toEmail: string;
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
  /** Company/salesperson From identity. Without it GHL sends from its own
      sub-account address; passing it keeps the sender consistent with the rest
      of XOS. GHL uses this address as the reply target too, so replies come back
      to the company. Must be a verified sender in GHL. */
  fromEmail?: string | null;
  /** Accepted for forward-compatibility; GHL's email send currently derives the
      reply target from emailFrom rather than a separate reply-to field, so we
      don't send an unrecognized field that could get the request rejected. */
  replyTo?: string | null;
  subject: string;
  html: string;
  attachmentUrls?: string[];
}): Promise<{ ok: true; messageId: string | null; contactId: string } | { ok: false; error: string }> {
  if (!isHighLevelConfigured()) return { ok: false, error: "HighLevel not configured" };
  const contact = await upsertContactByEmail({
    email: opts.toEmail,
    firstName: opts.firstName,
    lastName: opts.lastName,
    phone: opts.phone,
  });
  if (!contact.ok) return { ok: false, error: `contact upsert: ${contact.error}` };

  const payload: Record<string, unknown> = {
    type: "Email",
    contactId: contact.contactId,
    emailTo: opts.toEmail,
    ...(opts.fromEmail ? { emailFrom: opts.fromEmail } : {}),
    subject: opts.subject || "Message from Xpress Entertainment",
    html: opts.html,
    ...(opts.attachmentUrls?.length ? { attachments: opts.attachmentUrls } : {}),
  };
  const result = await hlFetch("/conversations/messages", "2021-04-15", payload);
  if (!result.ok) return { ok: false, error: result.error };
  const id = (result.data.messageId ?? result.data.msg ?? null) as string | null;
  return { ok: true, messageId: typeof id === "string" ? id : null, contactId: contact.contactId };
}

/* Native outbound-email threading (logging a Mailgun-sent email into a GHL
   conversation without re-sending) lives in lib/highlevelOAuth.ts — it needs the
   Marketplace-App OAuth token + a Conversation Provider, which the Private
   Integration Token used here cannot do. */

/* ============ Conversation sync (Communications Hub) ============
   Polls GHL conversations into hl_conversations / hl_messages, keyed by GHL
   ids (idempotent upserts). A watermark in hl_sync_state keeps incremental
   runs cheap; conversations link to XOS clients by cell phone / email. */

type HlConversation = {
  id: string;
  contactId?: string;
  contactName?: string;
  fullName?: string;
  phone?: string;
  email?: string;
  lastMessageDate?: number; // epoch ms
  lastMessageType?: string;
  lastMessageDirection?: string;
  lastMessageBody?: string;
  unreadCount?: number;
};

type HlMessage = {
  id: string;
  direction?: string;
  messageType?: string;
  status?: string;
  body?: string;
  from?: string;
  to?: string;
  dateAdded?: string;
  conversationId?: string;
  meta?: Record<string, unknown>;
  attachments?: unknown[];
  callDuration?: number;
  callStatus?: string;
};

/** last-10-digits key for matching GHL contacts to XOS clients by phone */
function phoneKey(raw: string | null | undefined): string | null {
  const digits = (raw ?? "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : null;
}

/** GHL stores full email content at a dedicated endpoint; the messages list
    only carries a stub. The email-record id hides in meta.email.messageIds. */
function emailIdOf(meta: Record<string, unknown> | undefined, fallback: string): string {
  const ids = (meta as { email?: { messageIds?: string[] } } | undefined)?.email?.messageIds;
  return ids?.[ids.length - 1] ?? fallback;
}

function stripHtml(html: string): string {
  // Keep in sync with stripHtmlForComms (emailCommsLog) — Comms previews and
  // GHL email bodyText both need &middot; → · and the usual entities.
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&nbsp;/gi, " ")
    .replace(/&middot;/gi, "·")
    .replace(/&#0*183;/g, "·")
    .replace(/&#x0*[bB]7;/g, "·")
    .replace(/&bull;/gi, "•")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#39;/g, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function fetchEmailContent(
  emailMessageId: string
): Promise<{ subject: string | null; bodyText: string | null; bodyHtml: string | null } | null> {
  const result = await hlFetch(`/conversations/messages/email/${emailMessageId}`, "2021-04-15");
  if (!result.ok) return null;
  const d = result.data as { subject?: string; body?: string };
  const html = d.body ?? null;
  return {
    subject: d.subject ?? null,
    bodyHtml: html ? html.slice(0, 100_000) : null,
    bodyText: html ? stripHtml(html) : null,
  };
}

async function fetchConversationMessages(
  conversationId: string,
): Promise<{ ok: true; messages: HlMessage[] } | { ok: false; error: string }> {
  const result = await hlFetch(
    `/conversations/${conversationId}/messages?limit=100`,
    "2021-04-15"
  );
  if (!result.ok) return { ok: false, error: result.error };
  const wrapper = result.data.messages as { messages?: HlMessage[] } | HlMessage[] | undefined;
  const messages = Array.isArray(wrapper) ? wrapper : (wrapper?.messages ?? []);
  return { ok: true, messages };
}

/**
 * Fetch live GHL contact SMS DND. Used immediately before automated delivery.
 * Unavailable / parse failure → caller must requeue (never send).
 */
export async function fetchContactSmsDnd(contactId: string): Promise<DndFreshness> {
  const result = await hlFetch(`/contacts/${contactId}`, "2021-07-28");
  if (!result.ok) return { status: "unavailable", reason: `GHL contact DND fetch failed: ${result.error}` };
  const contact = (result.data.contact ?? result.data) as {
    dnd?: boolean;
    dndSettings?: { SMS?: { status?: string; message?: string } };
  };
  const smsStatus = (contact.dndSettings?.SMS?.status ?? "").toLowerCase();
  const active =
    contact.dnd === true ||
    smsStatus === "active" ||
    smsStatus === "permanent" ||
    smsStatus === "yes";
  const checkedAt = new Date().toISOString();
  if (active) {
    return {
      status: "active",
      checkedAt,
      reason: contact.dndSettings?.SMS?.message || "GHL SMS DND is active",
    };
  }
  return evaluateDndFreshness({ dndActive: false, checkedAt });
}

async function upsertConversationMessages(
  supabase: SupabaseClient,
  conversationId: string
): Promise<{ count: number; error?: string }> {
  const fetched = await fetchConversationMessages(conversationId);
  if (!fetched.ok) return { count: 0, error: fetched.error };
  const messages = fetched.messages;
  if (!messages.length) return { count: 0 };
  // Skip GHL copies we already mirrored locally as xos-email-<email_log id>
  // (inbound/outbound log uses altId = email_log.id). Avoids duplicate bubbles.
  const candidateAltIds = messages
    .map((m) => {
      const meta = (m.meta ?? {}) as { altId?: string; emailLogId?: string };
      const alt = (m as { altId?: string }).altId ?? meta.altId ?? meta.emailLogId;
      return typeof alt === "string" && /^[0-9a-f-]{36}$/i.test(alt) ? alt : null;
    })
    .filter((id): id is string => !!id);
  const localMirrorIds = candidateAltIds.map((id) => `xos-email-${id}`);
  const knownLocal = new Set<string>();
  if (localMirrorIds.length) {
    const { data: locals } = await supabase.from("hl_messages").select("id").in("id", localMirrorIds);
    for (const row of locals ?? []) knownLocal.add(row.id as string);
  }

  const rows = messages
    .filter((m) => {
      const meta = (m.meta ?? {}) as { altId?: string; emailLogId?: string };
      const alt = (m as { altId?: string }).altId ?? meta.altId ?? meta.emailLogId;
      if (typeof alt === "string" && knownLocal.has(`xos-email-${alt}`)) return false;
      return true;
    })
    .map((m) => ({
      id: m.id,
      conversation_id: conversationId,
      direction: m.direction ?? null,
      message_type: m.messageType ?? null,
      status: m.status ?? null,
      body: m.body ?? null,
      from_number: m.from ?? null,
      to_number: m.to ?? null,
      date_added: m.dateAdded ?? null,
      meta: {
        ...(m.meta ?? {}),
        ...(m.callDuration != null ? { callDuration: m.callDuration } : {}),
        ...(m.callStatus ? { callStatus: m.callStatus } : {}),
        ...(m.attachments?.length ? { attachments: m.attachments } : {}),
      } as Record<string, unknown>,
      synced_at: new Date().toISOString(),
    }));

  if (!rows.length) return { count: 0 };

  // emails arrive as stubs — pull full content (subject + body) for the ones
  // we haven't enriched yet, and never clobber bodies fetched earlier
  const emailStubs = rows.filter((r) => r.message_type === "TYPE_EMAIL" && !r.body);
  if (emailStubs.length) {
    const { data: existing } = await supabase
      .from("hl_messages")
      .select("id, body, meta")
      .in("id", emailStubs.map((r) => r.id));
    const known = new Map((existing ?? []).map((e) => [e.id as string, e]));
    let fetched = 0;
    for (const row of emailStubs) {
      const prev = known.get(row.id);
      if (prev?.body) {
        row.body = prev.body as string;
        row.meta = { ...((prev.meta ?? {}) as Record<string, unknown>), ...row.meta };
        continue;
      }
      if (fetched >= 10) continue; // cap per call — older ones fill in on later opens
      fetched++;
      const content = await fetchEmailContent(emailIdOf(row.meta, row.id));
      if (content?.bodyText) {
        row.body = content.bodyText;
        row.meta = { ...row.meta, subject: content.subject, emailHtml: content.bodyHtml };
      }
    }
  }

  const { error: upsertErr } = await supabase.from("hl_messages").upsert(rows, { onConflict: "id" });
  if (upsertErr) return { count: 0, error: `hl_messages upsert failed: ${upsertErr.message}` };

  // Maintain the TCPA opt-out / hold list from inbound SMS. Classification is
  // whole-message (never first-word). Monotonic signal_at + provider message id
  // make re-syncing old or duplicate messages a no-op. Any consent write failure
  // fails the whole conversation upsert so health cannot advance.
  for (const r of rows) {
    if ((r.direction ?? "").toLowerCase() !== "inbound") continue;
    if (!(r.message_type ?? "").toUpperCase().includes("SMS")) continue;
    if (!r.from_number) continue;
    const parsed = r.date_added ? new Date(r.date_added as string | number) : null;
    const signalAt = parsed && !isNaN(parsed.getTime()) ? parsed : null;
    const applied = await applyInboundSmsConsent(supabase, {
      phone: r.from_number,
      body: r.body,
      signalAt,
      providerMessageId: typeof r.id === "string" ? r.id : null,
      sourcePrefix: "inbound",
    });
    if (applied.result && !applied.result.ok) {
      return {
        count: 0,
        error: `consent update failed for ${r.from_number}: ${applied.result.error ?? "unknown"}`,
      };
    }
  }

  return { count: rows.length };
}

/** The GHL conversation for a contact — used right after the first outbound
    text creates one, so the new thread can be mirrored and opened. */
export async function findConversationIdByContact(contactId: string): Promise<string | null> {
  const { locationId } = highlevelConfig();
  const result = await hlFetch(
    `/conversations/search?locationId=${locationId}&contactId=${contactId}`,
    "2021-04-15"
  );
  if (!result.ok) return null;
  const convs = (result.data.conversations ?? []) as { id?: string }[];
  return convs[0]?.id ?? null;
}

/** Refreshes a single conversation (used right after sending an inbox reply).
    Propagates fetch/write/consent failures. Does NOT advance global sync health. */
export async function refreshConversation(
  supabase: SupabaseClient,
  conversationId: string
): Promise<{ messages: number; error?: string }> {
  const upserted = await upsertConversationMessages(supabase, conversationId);
  if (upserted.error) return { messages: 0, error: upserted.error };
  const { data: latest, error: latestErr } = await supabase
    .from("hl_messages")
    .select("message_type, direction, body, date_added")
    .eq("conversation_id", conversationId)
    .order("date_added", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (latestErr) return { messages: upserted.count, error: latestErr.message };
  if (latest) {
    const { error: updErr } = await supabase
      .from("hl_conversations")
      .update({
        last_message_at: latest.date_added,
        last_message_type: latest.message_type,
        last_message_direction: latest.direction,
        last_message_body: latest.body?.slice(0, 500) ?? null,
        synced_at: new Date().toISOString(),
      })
      .eq("id", conversationId);
    if (updErr) return { messages: upserted.count, error: updErr.message };
  }
  return { messages: upserted.count };
}

/** Incremental (or full) pull of GHL conversations into XOS.
    Walks newest-first and stops once it's past the watermark.
    Watermark advances only when every needed page was durably handled.
    incomplete=true when the page budget ran out before the watermark. */
export async function syncHighLevelConversations(
  client?: SupabaseClient,
  opts?: { full?: boolean; maxPages?: number; claimSeconds?: number }
): Promise<{
  conversations: number;
  messages: number;
  skipped: string | null;
  error?: string;
  incomplete?: boolean;
  incompleteReason?: string;
}> {
  if (!isHighLevelConfigured()) {
    return { conversations: 0, messages: 0, skipped: "HighLevel not configured" };
  }
  const supabase = client ?? (await createClient());
  const { locationId } = highlevelConfig();

  const { data: state } = await supabase
    .from("hl_sync_state")
    .select("last_message_watermark, last_synced_at")
    .eq("id", true)
    .maybeSingle();

  // Atomic run-claim: skip if another sync started moments ago (page loads stack;
  // the realtime tick uses a short window so the inbox stays near-live). A plain
  // read-then-write let two near-simultaneous triggers both pass and both walk the
  // whole GHL API. Instead, claim the row with a CONDITIONAL update that only
  // matches when it's actually stale, and proceed only if a row came back — so of
  // two racing runs, exactly one wins (the loser's WHERE no longer matches after
  // the winner commits).
  const claimSeconds = opts?.claimSeconds ?? 90;
  if (opts?.full || !state) {
    // full runs bypass the claim; first-ever run has no row to claim — seed + proceed
    await supabase.from("hl_sync_state").upsert({ id: true, last_synced_at: new Date().toISOString() });
  } else {
    const cutoffIso = new Date(Date.now() - claimSeconds * 1000).toISOString();
    const { data: claimed } = await supabase
      .from("hl_sync_state")
      .update({ last_synced_at: new Date().toISOString() })
      .eq("id", true)
      .or(`last_synced_at.is.null,last_synced_at.lt.${cutoffIso}`)
      .select("id");
    if (!claimed || claimed.length === 0) {
      return { conversations: 0, messages: 0, skipped: "synced moments ago" };
    }
  }
  // 1h overlap so late status updates (delivered/read) on recent messages get re-pulled
  const watermarkMs =
    !opts?.full && state?.last_message_watermark
      ? new Date(state.last_message_watermark).getTime() - 60 * 60 * 1000
      : 0;

  // clients lookup for phone/email matching (single-tenant scale: load once)
  const { data: clientRows } = await supabase.from("clients").select("id, cell_phone, email");
  const byPhone = new Map<string, string>();
  const byEmail = new Map<string, string>();
  for (const c of clientRows ?? []) {
    const key = phoneKey(c.cell_phone);
    if (key && !byPhone.has(key)) byPhone.set(key, c.id);
    const em = (c.email ?? "").trim().toLowerCase();
    if (em && !byEmail.has(em)) byEmail.set(em, c.id);
  }

  let conversations = 0;
  let messages = 0;
  let newestSeen = watermarkMs;
  let startAfterDate: number | null = null;
  const maxPages = opts?.full ? 30 : (opts?.maxPages ?? 5);
  let reachedWatermark = false;
  let exhaustedPages = false;
  let emptyBatch = false;

  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams({
      locationId: locationId!,
      limit: "100",
      sortBy: "last_message_date",
      sort: "desc",
    });
    if (startAfterDate != null) params.set("startAfterDate", String(startAfterDate));
    const result = await hlFetch(`/conversations/search?${params}`, "2021-04-15");
    if (!result.ok) {
      // Do not advance watermark on provider failure.
      return { conversations, messages, skipped: null, error: result.error, incomplete: true, incompleteReason: result.error };
    }
    const batch = (result.data.conversations ?? []) as HlConversation[];
    if (!batch.length) {
      emptyBatch = true;
      break;
    }

    for (const conv of batch) {
      const lastMs = conv.lastMessageDate ?? 0;
      if (lastMs > newestSeen) newestSeen = lastMs;
      if (lastMs <= watermarkMs) {
        reachedWatermark = true;
        break;
      }
      const clientId =
        (phoneKey(conv.phone) ? byPhone.get(phoneKey(conv.phone)!) : undefined) ??
        byEmail.get((conv.email ?? "").trim().toLowerCase()) ??
        null;
      const { error: convErr } = await supabase.from("hl_conversations").upsert(
        {
          id: conv.id,
          hl_contact_id: conv.contactId ?? null,
          client_id: clientId,
          contact_name: conv.contactName ?? conv.fullName ?? null,
          phone: conv.phone ?? null,
          email: conv.email ?? null,
          last_message_at: lastMs ? new Date(lastMs).toISOString() : null,
          last_message_type: conv.lastMessageType ?? null,
          last_message_direction: conv.lastMessageDirection ?? null,
          last_message_body: conv.lastMessageBody?.slice(0, 500) ?? null,
          unread_count: conv.unreadCount ?? 0,
          synced_at: new Date().toISOString(),
        },
        { onConflict: "id" }
      );
      if (convErr) {
        return {
          conversations,
          messages,
          skipped: null,
          error: `hl_conversations upsert failed: ${convErr.message}`,
          incomplete: true,
          incompleteReason: convErr.message,
        };
      }
      const upserted = await upsertConversationMessages(supabase, conv.id);
      if (upserted.error) {
        return {
          conversations,
          messages,
          skipped: null,
          error: upserted.error,
          incomplete: true,
          incompleteReason: upserted.error,
        };
      }
      messages += upserted.count;
      conversations++;
    }
    if (reachedWatermark || batch.length < 100) break;
    if (page === maxPages - 1) {
      exhaustedPages = true;
      break;
    }
    startAfterDate = batch[batch.length - 1].lastMessageDate ?? null;
    if (startAfterDate == null) break;
  }

  const incomplete = exhaustedPages && !reachedWatermark && !emptyBatch && !opts?.full;
  if (incomplete) {
    // Keep prior watermark — backlog exceeds page budget; retry on next cron.
    await supabase
      .from("hl_sync_state")
      .update({
        last_synced_at: new Date().toISOString(),
        last_result: { conversations, messages, incomplete: true },
      })
      .eq("id", true);
    return {
      conversations,
      messages,
      skipped: null,
      incomplete: true,
      incompleteReason: `backlog exceeds page budget (${maxPages}); watermark not advanced`,
    };
  }

  const { error: stateErr } = await supabase
    .from("hl_sync_state")
    .update({
      last_message_watermark: newestSeen ? new Date(newestSeen).toISOString() : null,
      last_synced_at: new Date().toISOString(),
      last_result: { conversations, messages },
    })
    .eq("id", true);
  if (stateErr) {
    return {
      conversations,
      messages,
      skipped: null,
      error: `hl_sync_state update failed: ${stateErr.message}`,
      incomplete: true,
      incompleteReason: stateErr.message,
    };
  }

  return { conversations, messages, skipped: null };
}

/** Find-or-create the HighLevel contact for a staff member (tagged "XOS Staff")
    and remember it on employees.hl_contact_id, so staff have a GHL record and
    their texts/emails thread into a conversation like clients do. */
export async function syncStaffToHighLevel(
  supabase: SupabaseClient,
  employeeId: string
): Promise<{ ok: true; contactId: string } | { ok: false; error: string }> {
  if (!isHighLevelConfigured()) return { ok: false, error: "HighLevel not configured" };
  const { data: e } = await supabase
    .from("employees")
    .select("first_name, last_name, email, phone")
    .eq("id", employeeId)
    .maybeSingle();
  if (!e) return { ok: false, error: "employee not found" };
  const email = (e.email as string | null)?.trim().toLowerCase() || null;
  const phone = e.phone ? toE164(e.phone as string) : null;
  if (!email && !phone) return { ok: false, error: "no email or phone on file" };
  const { locationId } = highlevelConfig();
  const result = await hlFetch("/contacts/upsert", "2021-07-28", {
    locationId,
    ...(email ? { email } : {}),
    ...(phone ? { phone } : {}),
    ...(e.first_name ? { firstName: e.first_name } : {}),
    ...(e.last_name ? { lastName: e.last_name } : {}),
    tags: ["XOS Staff"],
  });
  if (!result.ok) return result;
  const contact = result.data.contact as { id?: string } | undefined;
  if (!contact?.id) return { ok: false, error: "upsert returned no contact id" };
  await supabase.from("employees").update({ hl_contact_id: contact.id }).eq("id", employeeId);
  return { ok: true, contactId: contact.id };
}

/* ============ XOS-sent email → Comms + HighLevel ============
   Booking agreements / scheduled templates / booking helpers deliver through
   Mailgun, so they would not appear in Comms (hl_messages) or on the GHL
   contact conversation. After delivery, recordXosEmailInComms runs the shared
   logger (emailCommsLog): mirrors into every event_clients conversation chip,
   posts a log-without-send Email onto the GHL contact (inbound API; note
   fallback), and records ghl_sync_* on email_log for retries.
   Best-effort: never throws, never affects sending. */

/** Log an already-delivered email into a GHL conversation WITHOUT re-sending.
    Uses POST /conversations/messages/inbound with direction=outbound (PIT). */
export async function logEmailInGhlConversation(opts: {
  contactId: string;
  toEmail: string;
  fromName?: string | null;
  fromEmail?: string | null;
  subject: string;
  html: string;
  sentAt: string;
  altId: string;
  attachmentUrls?: string[];
}): Promise<{ ok: true; messageId: string | null } | { ok: false; error: string }> {
  if (!isHighLevelConfigured()) return { ok: false, error: "HighLevel not configured" };
  const emailFrom = opts.fromEmail
    ? opts.fromName
      ? `${opts.fromName} <${opts.fromEmail}>`
      : opts.fromEmail
    : undefined;
  const payload: Record<string, unknown> = {
    type: "Email",
    direction: "outbound",
    contactId: opts.contactId,
    emailTo: opts.toEmail,
    ...(emailFrom ? { emailFrom } : {}),
    subject: opts.subject || "Message from Xpress Entertainment",
    html: opts.html,
    message: stripHtml(opts.html).slice(0, 20_000),
    altId: opts.altId,
    date: opts.sentAt,
    ...(opts.attachmentUrls?.length ? { attachments: opts.attachmentUrls } : {}),
  };
  const result = await hlFetch("/conversations/messages/inbound", "2021-04-15", payload);
  if (!result.ok) return { ok: false, error: result.error };
  const id = (result.data.messageId ?? result.data.emailMessageId ?? result.data.msg ?? null) as string | null;
  return { ok: true, messageId: typeof id === "string" ? id : null };
}

function emailCommsDeps(supabase: SupabaseClient): EmailCommsLogDeps {
  return {
    isHighLevelConfigured,
    listEventClients: async (eventId) => {
      const { data } = await supabase
        .from("event_clients")
        .select("client_id, is_primary, role, client:clients(id, email, first_name, last_name, cell_phone)")
        .eq("event_id", eventId);
      return (data ?? []).map((row) => {
        const c = row.client as
          | { id: string; email: string | null; first_name: string | null; last_name: string | null; cell_phone: string | null }
          | { id: string; email: string | null; first_name: string | null; last_name: string | null; cell_phone: string | null }[]
          | null;
        const client = Array.isArray(c) ? c[0] ?? null : c;
        return {
          clientId: (client?.id ?? row.client_id) as string,
          email: client?.email ?? null,
          firstName: client?.first_name ?? null,
          lastName: client?.last_name ?? null,
          phone: client?.cell_phone ? toE164(client.cell_phone) : null,
          isPrimary: !!row.is_primary,
          role: (row.role as string | null) ?? null,
        };
      });
    },
    findConversationByClientId: async (clientId) => {
      const { data } = await supabase
        .from("hl_conversations")
        .select("id, hl_contact_id, last_message_at, client_id, email")
        .eq("client_id", clientId)
        .order("last_message_at", { ascending: false, nullsFirst: false })
        .limit(1)
        .maybeSingle();
      return data;
    },
    findConversationByEmail: async (email) => {
      const { data } = await supabase
        .from("hl_conversations")
        .select("id, hl_contact_id, last_message_at, client_id, email")
        .ilike("email", email)
        .order("last_message_at", { ascending: false, nullsFirst: false })
        .limit(1)
        .maybeSingle();
      return data;
    },
    findEmployeeByEmail: async (email) => {
      const { data } = await supabase
        .from("employees")
        .select("id, first_name, last_name, phone, email")
        .ilike("email", email)
        .limit(1)
        .maybeSingle();
      if (!data) return null;
      return {
        id: data.id as string,
        firstName: (data.first_name as string | null) ?? null,
        lastName: (data.last_name as string | null) ?? null,
        phone: data.phone ? toE164(data.phone as string) : null,
      };
    },
    upsertGhlContact: async ({ email, firstName, lastName, phone }) => {
      const staff = await supabase
        .from("employees")
        .select("id")
        .ilike("email", email)
        .limit(1)
        .maybeSingle();
      if (staff.data?.id) return syncStaffToHighLevel(supabase, staff.data.id as string);
      return upsertContactByEmail({ email, firstName, lastName, phone });
    },
    findGhlConversationId: findConversationIdByContact,
    createGhlConversation: async (contactId) => {
      const { locationId } = highlevelConfig();
      const created = await hlFetch("/conversations/", "2021-04-15", { locationId, contactId });
      const cv = created.ok ? (created.data.conversation as { id?: string } | undefined) : undefined;
      return cv?.id ?? ((created.ok ? created.data.id : null) as string | null) ?? null;
    },
    upsertHlConversation: async (row) => {
      await supabase.from("hl_conversations").upsert(
        {
          id: row.id,
          hl_contact_id: row.hl_contact_id,
          client_id: row.client_id,
          contact_name: row.contact_name,
          email: row.email,
          unread_count: 0,
          synced_at: new Date().toISOString(),
        },
        { onConflict: "id" },
      );
    },
    upsertHlMessage: async (row) => {
      await supabase.from("hl_messages").upsert(
        {
          ...row,
          synced_at: new Date().toISOString(),
        },
        { onConflict: "id" },
      );
    },
    updateConversationPreview: async (conversationId, patch) => {
      await supabase.from("hl_conversations").update(patch).eq("id", conversationId);
    },
    logEmailInGhl: logEmailInGhlConversation,
    leaveGhlNote: async (contactId, body) => {
      const result = await hlFetch(`/contacts/${contactId}/notes`, "2021-07-28", { body });
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    },
    updateEmailLog: async (emailLogId, patch) => {
      // Columns from migration 00236; ignore unknown-column errors until applied.
      const { error } = await supabase.from("email_log").update(patch).eq("id", emailLogId);
      if (error && /column|schema cache/i.test(error.message)) {
        const legacy: Record<string, unknown> = {};
        if ("client_id" in patch) legacy.client_id = patch.client_id;
        if (Object.keys(legacy).length) {
          await supabase.from("email_log").update(legacy).eq("id", emailLogId);
        }
        return;
      }
      if (error) console.warn("email_log sync update failed:", error.message);
    },
  };
}

export async function recordXosEmailInComms(
  supabase: SupabaseClient,
  opts: {
    emailLogId: string;
    toEmail: string;
    clientId: string | null;
    subject: string;
    html: string;
    sentAt: string;
    /** GHL already holds a real copy (OAuth threading / HL send) — skip re-post. */
    threadedInHl: boolean;
    eventId?: string | null;
    fromName?: string | null;
    fromEmail?: string | null;
    helperId?: string | null;
    templateId?: string | null;
    templateName?: string | null;
    sourceKind?: EmailCommsLogInput["sourceKind"];
    sourceLabel?: string | null;
    attachments?: { filename?: string; url?: string }[];
    ghlMessageId?: string | null;
  },
): Promise<void> {
  try {
    // Load event_id / helper / template from the log row when the caller omitted them.
    let eventId = opts.eventId ?? null;
    let helperId = opts.helperId ?? null;
    let templateId = opts.templateId ?? null;
    let templateName = opts.templateName ?? null;
    let sourceKind = opts.sourceKind ?? null;
    let sourceLabel = opts.sourceLabel ?? null;
    let fromName = opts.fromName ?? null;
    let fromEmail = opts.fromEmail ?? null;

    if (!eventId || !templateId || !helperId || !fromEmail) {
      // Prefer the richer select (migration 00236). Fall back if columns aren't live yet.
      let row: Record<string, unknown> | null = null;
      const rich = await supabase
        .from("email_log")
        .select(
          "event_id, client_id, template_id, helper_id, from_name, from_address, comms_source, comms_source_label, bypass_comms_pause",
        )
        .eq("id", opts.emailLogId)
        .maybeSingle();
      if (rich.error && /column|schema cache/i.test(rich.error.message)) {
        const legacy = await supabase
          .from("email_log")
          .select("event_id, client_id, template_id, from_name, from_address, bypass_comms_pause")
          .eq("id", opts.emailLogId)
          .maybeSingle();
        row = (legacy.data as Record<string, unknown> | null) ?? null;
      } else {
        row = (rich.data as Record<string, unknown> | null) ?? null;
      }
      if (row) {
        eventId = eventId ?? ((row.event_id as string | null) ?? null);
        helperId = helperId ?? ((row.helper_id as string | null) ?? null);
        templateId = templateId ?? ((row.template_id as string | null) ?? null);
        fromName = fromName ?? ((row.from_name as string | null) ?? null);
        fromEmail = fromEmail ?? ((row.from_address as string | null) ?? null);
        sourceKind =
          sourceKind ?? ((row.comms_source as EmailCommsLogInput["sourceKind"] | null) ?? null);
        sourceLabel = sourceLabel ?? ((row.comms_source_label as string | null) ?? null);
        if (!sourceKind && row.bypass_comms_pause) sourceKind = "booking_helper";
      }
    }

    if (templateId && (!templateName || !sourceKind)) {
      const { data: tpl } = await supabase
        .from("email_templates")
        .select("name, schedule_enabled")
        .eq("id", templateId)
        .maybeSingle();
      if (tpl) {
        templateName = templateName ?? (tpl.name as string | null);
        if (!sourceKind) {
          const { deriveCommsSource } = await import("@/lib/emailCommsLog");
          sourceKind = deriveCommsSource({
            helperId,
            scheduleEnabled: !!tpl.schedule_enabled,
          });
        }
      }
    }

    if (!sourceKind && helperId) sourceKind = "booking_helper";

    await recordOutboundEmailComms(
      {
        emailLogId: opts.emailLogId,
        eventId,
        clientId: opts.clientId,
        toEmail: opts.toEmail,
        fromName,
        fromEmail,
        subject: opts.subject,
        html: opts.html,
        sentAt: opts.sentAt,
        attachments: opts.attachments,
        sourceKind,
        sourceLabel,
        helperId,
        templateId,
        templateName,
        alreadyInGhl: opts.threadedInHl,
        ghlMessageId: opts.ghlMessageId ?? null,
      },
      emailCommsDeps(supabase),
    );
  } catch (err) {
    console.error("recordXosEmailInComms failed:", err);
  }
}

/** Immediate one-off SMS through the same HighLevel path as the outbox:
    find-or-create the contact by phone, then POST /conversations/messages.
    There is no from-number argument — GHL sends from the SMS number already
    attached to HIGHLEVEL_LOCATION_ID. Used by the Supabase Auth Send SMS hook
    so a login code is not queued, not written to sms_log, and not copied into
    the Comms thread (the code would sit in the staff-visible conversation). */
export async function sendDirectSms(opts: {
  phone: string;
  body: string;
}): Promise<{ ok: true; messageId: string | null; contactId: string } | { ok: false; error: string }> {
  if (!isHighLevelConfigured()) return { ok: false, error: "HighLevel not configured" };
  const phone = toE164(opts.phone);
  if (!phone) return { ok: false, error: "invalid phone number" };
  const contact = await upsertContact({ phone });
  if (!contact.ok) return { ok: false, error: `contact upsert: ${contact.error}` };
  const sent = await sendConversationMessage(contact.contactId, { channel: "SMS", body: opts.body });
  if (!sent.ok) return sent;
  return { ok: true, messageId: sent.messageId, contactId: contact.contactId };
}

/** Drains queued rows from sms_log through HighLevel.
    Pass a service-role client when running without a user session (cron, sign flow). */
export async function processSmsOutbox(
  client?: SupabaseClient,
  opts?: { onlyIds?: string[]; fromStatus?: "queued" | "sending"; bodySha256?: Record<string, string> },
): Promise<{ sent: number; failed: number; suppressed: number; skipped: string | null; error?: string }> {
  if (!isHighLevelConfigured()) {
    return {
      sent: 0,
      failed: 0,
      suppressed: 0,
      skipped: "HighLevel not configured (set HIGHLEVEL_PI_TOKEN and HIGHLEVEL_LOCATION_ID)",
    };
  }

  const supabase = client ?? (await createClient());
  const admin = createAdminClient();
  // Atomically claim queued rows (queued -> sending) before sending. This drain
  // fires from many inline call sites + the 10-min cron + the mobile drain, so a
  // plain `where status='queued'` select left every row claimable for the whole
  // provider round-trip — two overlapping drains would text the same client
  // twice. claim_sms_outbox flips each row under FOR UPDATE SKIP LOCKED so a row
  // is only ever handed to the one caller that owns it. service_role-only (00256).
  const onlyIds = opts?.onlyIds;
  if (onlyIds && onlyIds.length === 0) return { sent: 0, failed: 0, suppressed: 0, skipped: null };
  const fromStatus = opts?.fromStatus ?? "queued";
  const { data: claimed, error: queueError } = onlyIds
    ? fromStatus === "sending"
      ? await admin.from("sms_log").select("*").in("id", onlyIds).eq("status", "sending")
      : await admin
        .from("sms_log")
        .update({ status: "sending", claimed_at: new Date().toISOString() })
        .in("id", onlyIds)
        .eq("status", "queued")
        .select("*")
    : await admin.rpc("claim_sms_outbox", { p_limit: 50 });

  // A failed claim must NOT masquerade as an empty queue ("sent 0, healthy") —
  // surface it so the cron reports failure instead of silently sending nothing.
  if (queueError) {
    console.error("processSmsOutbox: sms_log claim failed:", queueError);
    return { sent: 0, failed: 0, suppressed: 0, skipped: null, error: `sms_log claim failed: ${queueError.message}` };
  }

  // The claim RPC returns bare sms_log rows (no join), so pull the sender-name /
  // email fields for the claimed rows' clients in one lookup — used only to
  // enrich the GHL contact on first upsert.
  const queued = (claimed ?? []) as Array<{
    id: string;
    event_id: string | null;
    client_id: string | null;
    to_number: string | null;
    channel: string | null;
    body: string;
    subject: string | null;
    to_address: string | null;
    attachments: string[] | null;
    reply_to_message_id: string | null;
    hl_target_contact_id: string | null;
    is_marketing: boolean | null;
    bypass_comms_pause?: boolean | null;
  }>;
  const clientIds = [...new Set(queued.map((m) => m.client_id).filter(Boolean) as string[])];
  const clientById = new Map<string, { first_name?: string; last_name?: string; email?: string; sms_opt_in?: boolean; cell_phone?: string | null }>();
  const accountAuthByClient = new Map<string, string>();
  if (clientIds.length) {
    const [{ data: clientRows }, { data: accountRows }] = await Promise.all([
      supabase.from("clients").select("id, first_name, last_name, email, sms_opt_in, cell_phone").in("id", clientIds),
      supabase.from("accounts").select("client_id, auth_user_id").eq("account_type", "client").in("client_id", clientIds),
    ]);
    for (const c of clientRows ?? []) clientById.set(c.id as string, c);
    for (const account of accountRows ?? []) {
      if (account.client_id && account.auth_user_id) accountAuthByClient.set(account.client_id as string, account.auth_user_id as string);
    }
  }

  const historyByClient = new Map<string, MarketingHistoryRow[]>();
  let historyReadOk = false;
  if (clientIds.length) {
    try {
      const { data: consentRows, error: consentErr } = await supabase
        .from("sms_marketing_consent_events")
        .select("client_id, auth_user_id, phone_e164, action, created_at")
        .in("client_id", clientIds)
        .order("created_at", { ascending: true });
      if (consentErr) {
        console.error("processSmsOutbox: SMS marketing history read failed:", consentErr);
      } else {
        historyReadOk = true;
        for (const row of consentRows ?? []) {
          const clientId = row.client_id as string | null;
          if (!clientId) continue;
          if (row.action !== "grant" && row.action !== "withdraw") continue;
          const list = historyByClient.get(clientId) ?? [];
          list.push({
            authUserId: (row.auth_user_id as string | null) ?? null,
            phone: row.phone_e164 as string,
            action: row.action,
            createdAt: row.created_at as string,
          });
          historyByClient.set(clientId, list);
        }
      }
    } catch (err) {
      console.error("processSmsOutbox: SMS marketing history read failed:", err);
    }
  } else {
    historyReadOk = true;
  }

  let sent = 0;
  let failed = 0;
  let suppressed = 0;
  let requeued = 0;

  // Per-event comms pause: events run in parallel with another system (e.g. DJEP)
  // don't send automated client-facing SMS. A booking helper a person clicked
  // stamps bypass_comms_pause, and staff alerts (client_id null) still go out.
  const pausedEvents = await pausedEventIdSet(supabase, (queued ?? []).map((m) => m.event_id as string | null));

  // Consent sync health — automated SMS blocks when sync failed or is stale so a
  // just-received STOP cannot be raced by an outbox drain. Staff-initiated rows
  // (bypass_comms_pause) still re-check STOP/hold/marketing/DND but skip staleness.
  const syncHealth = await loadConsentSyncHealth(supabase);

  const requeue = async (id: string, error: string) => {
    await supabase
      .from("sms_log")
      .update({ status: "queued", claimed_at: null, error })
      .eq("id", id)
      .eq("status", "sending");
    requeued++;
  };

  for (const msg of queued ?? []) {
    const expected = opts?.bodySha256?.[msg.id as string];
    if (expected && createHash("sha256").update(msg.body ?? "", "utf8").digest("hex") !== expected) {
      await supabase.from("sms_log").update({ status: "blocked", claimed_at: null, error: "Approval hash mismatch. Not returned to the outbox." }).eq("id", msg.id).eq("status", "sending");
      failed++;
      continue;
    }
    const fail = async (error: string) => {
      await supabase.from("sms_log").update({ status: "failed", error }).eq("id", msg.id);
      failed++;
    };

    if (isSuppressedByCommsPause(msg, pausedEvents)) {
      await supabase
        .from("sms_log")
        .update({ status: "suppressed", error: "automated comms paused for this event" })
        .eq("id", msg.id);
      suppressed++;
      continue;
    }

    // Pre-delivery gate (STOP / hold / marketing / sync). Rechecked at send time.
    // Auth OTP uses sendDirectSms and intentionally bypasses this gate — see handoff.
    const channel = (msg.channel ?? "SMS") as CommChannel;
    const client = msg.client_id ? clientById.get(msg.client_id) : undefined;
    if (channel === "SMS") {
      const decision = await gateAutomatedSmsDelivery(supabase, {
        channel,
        toNumber: msg.to_number,
        isMarketing: msg.is_marketing === true,
        clientId: msg.client_id,
        legacyOptIn: client?.sms_opt_in === true,
        accountAuthUserId: msg.client_id ? accountAuthByClient.get(msg.client_id) ?? null : null,
        currentCellPhone: client?.cell_phone ?? null,
        historyReadOk,
        history: msg.client_id ? historyByClient.get(msg.client_id) ?? [] : [],
        bypassSyncStaleness: msg.bypass_comms_pause === true,
        syncHealth,
      });
      if (!decision.allow) {
        if (decision.disposition === "requeue") {
          await requeue(msg.id, decision.error);
        } else {
          await supabase.from("sms_log").update({ status: "suppressed", error: decision.error }).eq("id", msg.id);
          suppressed++;
        }
        continue;
      }
    }

    // resolve the GHL contact: channel replies carry it directly (IG/FB have
    // no phone number); SMS sends fall back to phone upsert
    let contactId: string | null = msg.hl_target_contact_id ?? null;
    if (!contactId) {
      const phone = toE164(msg.to_number ?? "");
      if (!phone) {
        await fail(`invalid phone number: ${msg.to_number}`);
        continue;
      }
      const contact = await upsertContact({
        phone,
        firstName: client?.first_name,
        lastName: client?.last_name,
        email: client?.email,
      });
      if (!contact.ok) {
        // Provider failure — requeue so a later drain can retry after STOP/DND refresh.
        await requeue(msg.id, `contact upsert: ${contact.error}`);
        continue;
      }
      contactId = contact.contactId;
    }

    // Fresh GHL SMS DND check AFTER contact resolve, immediately before send.
    if (channel === "SMS") {
      const dnd = await fetchContactSmsDnd(contactId);
      const decision = await gateAutomatedSmsDelivery(supabase, {
        channel,
        toNumber: msg.to_number,
        isMarketing: msg.is_marketing === true,
        clientId: msg.client_id,
        legacyOptIn: client?.sms_opt_in === true,
        accountAuthUserId: msg.client_id ? accountAuthByClient.get(msg.client_id) ?? null : null,
        currentCellPhone: client?.cell_phone ?? null,
        historyReadOk,
        history: msg.client_id ? historyByClient.get(msg.client_id) ?? [] : [],
        bypassSyncStaleness: msg.bypass_comms_pause === true,
        syncHealth,
        dnd,
      });
      if (!decision.allow) {
        if (decision.disposition === "requeue") {
          await requeue(msg.id, decision.error);
        } else {
          await supabase.from("sms_log").update({ status: "suppressed", error: decision.error }).eq("id", msg.id);
          suppressed++;
        }
        continue;
      }
    }

    let smsBody = msg.body ?? "";
    if (
      msg.event_id &&
      (smsBody.includes("app_host_link") ||
        smsBody.includes("app_guest_link") ||
        smsBody.includes("app_store_link") ||
        smsBody.includes("play_store_link"))
    ) {
      const { placeAppStoreLink, placeJoinLinkTags, placePlayStoreLink } = await import("@/lib/eventAccess");
      const { XPRESS_ANDROID_PLAY_STORE_URL, XPRESS_IOS_APP_STORE_URL } = await import("@/lib/clientAppStores");
      if (smsBody.includes("app_store_link")) smsBody = placeAppStoreLink(smsBody, XPRESS_IOS_APP_STORE_URL);
      if (smsBody.includes("play_store_link")) smsBody = placePlayStoreLink(smsBody, XPRESS_ANDROID_PLAY_STORE_URL);
      if (smsBody.includes("app_host_link") || smsBody.includes("app_guest_link")) {
        const { joinLinkTagValues } = await import("@/lib/eventAccessServer");
        const links = await joinLinkTagValues(msg.event_id as string);
        if (links) smsBody = placeJoinLinkTags(smsBody, links);
      }
    }

    const result = await sendConversationMessage(contactId, {
      channel: (msg.channel ?? "SMS") as CommChannel,
      body: smsBody,
      subject: msg.subject,
      toEmail: msg.to_address,
      attachments: msg.attachments ?? [],
      replyMessageId: msg.reply_to_message_id ?? null,
    });
    if (result.ok) {
      const { error: markSentErr } = await admin
        .from("sms_log")
        .update({
          status: "sent",
          sent_at: new Date().toISOString(),
          hl_contact_id: contactId,
          provider_message_id: result.messageId,
          error: null,
        })
        .eq("id", msg.id)
        .eq("status", "sending");
      if (markSentErr) {
        console.error("processSmsOutbox: mark sent failed for", msg.id, markSentErr.message);
        failed++;
        continue;
      }
      sent++;
    } else {
      // Provider send failure — leave failed for visibility; operator can requeue.
      await fail(result.error);
    }
  }

  return { sent, failed, suppressed, skipped: requeued ? `requeued:${requeued}` : null };
}
