import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadEventBundle, generateDocumentRow } from "@/lib/documentRender";
import { appUrl, quoteSummaryHtml, paymentPlanHtml, signButtonHtml, emailShell, withComplianceFooter, type EmailFooter } from "@/lib/signing";
import { htmlHasJoinLink, placeAppStoreLink, placeJoinLinkTags, placePlayStoreLink } from "@/lib/eventAccess";
import { XPRESS_ANDROID_PLAY_STORE_URL, XPRESS_IOS_APP_STORE_URL } from "@/lib/clientAppStores";
import { isEmailOptedOut, unsubscribeToken } from "@/lib/emailOptOut";
import { isSuppressedByCommsPause, pausedEventIdSet } from "@/lib/commsPause";
import { buildDocumentHtml } from "@/lib/documentHtml";
import { htmlToPdf } from "@/lib/pdf";
import { isHighLevelConfigured, sendEmailViaHighLevel, recordXosEmailInComms } from "@/lib/highlevel";
import { isThreadingConfigured, threadOutboundEmailViaOAuth } from "@/lib/highlevelOAuth";
import { sanitizeHrefAttributes } from "@/lib/mergeHref";
import { enrichOutbound, decideDelivery, type EnrichDeps } from "@/lib/outboundEnrich";
import { fetchWithTimeout } from "@/lib/fetchTimeout";

/* ============ Mailgun config ============
   Set in .env.local:
     MAILGUN_API_KEY     — Sending → Domain settings → API keys
     MAILGUN_DOMAIN      — e.g. xpressdjs.com (or mg.xpressdjs.com)
     MAILGUN_REGION      — "us" (default) or "eu"
     MAIL_FROM           — fallback From when a message has no stored sender
     MAILGUN_SIGNING_KEY — webhook signing key (for delivery tracking)
*/
function mailgunConfig() {
  const apiKey = process.env.MAILGUN_API_KEY;
  const domain = process.env.MAILGUN_DOMAIN;
  const region = (process.env.MAILGUN_REGION ?? "us").toLowerCase();
  const base = region === "eu" ? "https://api.eu.mailgun.net" : "https://api.mailgun.net";
  return { apiKey, domain, base };
}

export function isMailgunConfigured(): boolean {
  const { apiKey, domain } = mailgunConfig();
  return !!(apiKey && domain);
}

function fmtSender(name: string | null, email: string): string {
  return name ? `${name} <${email}>` : email;
}

export type EmailAttachment = { filename: string; data: Buffer; contentType: string };

/** Low-level send. Returns Mailgun's message id on success. */
async function mailgunSend(opts: {
  from: string;
  to: string;
  subject: string;
  html: string;
  replyTo?: string | null;
  tags?: string[];
  attachments?: EmailAttachment[];
  /** Marketing mail: sets List-Unsubscribe + one-click List-Unsubscribe-Post. */
  listUnsubscribeUrl?: string | null;
  /** False keeps hrefs as written. Join links must not be wrapped by click tracking. */
  trackClicks?: boolean;
}): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const { apiKey, domain, base } = mailgunConfig();
  if (!apiKey || !domain) return { ok: false, error: "Mailgun not configured" };

  const form = new FormData();
  form.append("from", opts.from);
  form.append("to", opts.to);
  form.append("subject", opts.subject?.trim() || "(no subject)");
  form.append("html", opts.html || "<p>(empty)</p>");
  if (opts.replyTo) form.append("h:Reply-To", opts.replyTo);
  if (opts.listUnsubscribeUrl) {
    // RFC 8058 one-click unsubscribe — required for bulk senders by Gmail/Yahoo.
    form.append("h:List-Unsubscribe", `<${opts.listUnsubscribeUrl}>`);
    form.append("h:List-Unsubscribe-Post", "List-Unsubscribe=One-Click");
  }
  if (opts.trackClicks === false) form.append("o:tracking-clicks", "no");
  for (const tag of opts.tags ?? []) form.append("o:tag", tag);
  for (const att of opts.attachments ?? []) {
    form.append("attachment", new Blob([new Uint8Array(att.data)], { type: att.contentType }), att.filename);
  }

  try {
    const res = await fetchWithTimeout(`${base}/v3/${domain}/messages`, {
      method: "POST",
      headers: { Authorization: "Basic " + Buffer.from(`api:${apiKey}`).toString("base64") },
      body: form,
    });
    if (res.ok) {
      const data = (await res.json()) as { id?: string };
      // Mailgun returns the id wrapped in <>; strip for clean correlation with webhooks.
      const id = (data.id ?? "").replace(/^<|>$/g, "");
      return { ok: true, id };
    }
    const text = await res.text();
    return { ok: false, error: `${res.status}: ${text.slice(0, 300)}` };
  } catch (err) {
    return { ok: false, error: String(err).slice(0, 300) };
  }
}

/* ============ Send-time enrichment ============
   Replaces TS-side merge tags (<quote_summary>, <payment_plan>,
   <document_sign_link>) and handles the email template's attached document:
   e-sign link merged into the body, or a branded PDF rendered, attached, and
   saved to the event's files. Runs identically for booking helpers, scheduled
   templates, and manual sends. */

async function fillJoinLinks(eventId: string | null, html: string): Promise<string> {
  let out = html;
  if (out.includes("app_store_link")) out = placeAppStoreLink(out, XPRESS_IOS_APP_STORE_URL);
  if (out.includes("play_store_link")) out = placePlayStoreLink(out, XPRESS_ANDROID_PLAY_STORE_URL);
  if (!eventId || (!out.includes("app_host_link") && !out.includes("app_guest_link"))) return out;
  const { joinLinkTagValues } = await import("@/lib/eventAccessServer");
  const links = await joinLinkTagValues(eventId);
  if (!links) return out;
  return placeJoinLinkTags(out, links);
}

export function liveEnrichDeps(): EnrichDeps {
  return {
    fillJoinLinks,
    loadEventBundle,
    quoteSummaryHtml: quoteSummaryHtml as EnrichDeps["quoteSummaryHtml"],
    paymentPlanHtml: paymentPlanHtml as EnrichDeps["paymentPlanHtml"],
    signButtonHtml,
    appUrl,
    createAdminClient,
    generateDocumentRow: generateDocumentRow as EnrichDeps["generateDocumentRow"],
    buildDocumentHtml,
    htmlToPdf,
  };
}

async function enrichMessage(
  supabase: SupabaseClient,
  msg: {
    id: string;
    event_id: string | null;
    template_id: string | null;
    body_html: string;
    attached_document_id: string | null;
  },
) {
  return enrichOutbound(supabase, msg, liveEnrichDeps(), { commit: true });
}


/** Wraps editor-authored bodies in the branded shell (logo header + white card).
    Emails that are already complete HTML documents pass through untouched. */
function brandWrap(html: string, companyName: string, footer?: EmailFooter): string {
  if (/^\s*(<!doctype|<html)/i.test(html)) return html;
  // minimal inline styling for editor content (email clients ignore stylesheets)
  const styled = html
    .replace(/<h1(?![^>]*style)/gi, '<h1 style="font-size:22px;color:#1d1d22;margin:0 0 10px;"')
    .replace(/<h2(?![^>]*style)/gi, '<h2 style="font-size:18px;color:#1d1d22;margin:18px 0 8px;"')
    .replace(/<h3(?![^>]*style)/gi, '<h3 style="font-size:16px;color:#1d1d22;margin:16px 0 6px;"')
    .replace(/<a (?![^>]*style)/gi, '<a style="color:#4b328e;" ')
    .replace(/<p(?![^>]*style)/gi, '<p style="margin:0 0 12px;"');
  return emailShell(
    companyName,
    `<div style="padding:28px 30px;color:#2c2c33;font-size:15px;line-height:1.6;font-family:ui-sans-serif,system-ui,'Segoe UI',Arial,sans-serif;">${styled}</div>`,
    footer,
  );
}

// HighLevel fetches these URLs when it sends (which can be delayed/retried), so a
// short TTL means a delayed send delivers a broken attachment. Give a 7-day window;
// cleanupOutboxTmp() prunes the temp objects after they expire.
const OUTBOX_TMP_TTL_SECONDS = 7 * 24 * 60 * 60;

/** Uploads buffer attachments to a temp path in event-files and returns signed
    URLs — HighLevel fetches these when it sends the email. Uses the service-role
    admin client so it works from the cron with no user session. */
async function attachmentsToSignedUrls(
  admin: SupabaseClient,
  msgId: string,
  attachments: EmailAttachment[]
): Promise<string[]> {
  const urls: string[] = [];
  for (const att of attachments) {
    const safe = att.filename.replace(/[^\w.\-]+/g, "_") || "attachment";
    const path = `outbox-tmp/${msgId}/${safe}`;
    const { error: upErr } = await admin.storage
      .from("event-files")
      .upload(path, att.data, { contentType: att.contentType, upsert: true });
    if (upErr) {
      console.error("HighLevel attachment upload failed:", upErr.message);
      continue;
    }
    const { data: signed } = await admin.storage.from("event-files").createSignedUrl(path, OUTBOX_TMP_TTL_SECONDS);
    if (signed?.signedUrl) urls.push(signed.signedUrl);
  }
  return urls;
}

/** Prune stale HighLevel-attachment temp objects under outbox-tmp/ — once their
    signed URLs have expired (7 days) the files are dead weight. Storage has no
    lifecycle policy, so a scheduled caller (the send-outbox cron) runs this daily.
    Best-effort: never throws so it can't disturb the drain. */
export async function cleanupOutboxTmp(
  admin: SupabaseClient,
  olderThanMs: number = OUTBOX_TMP_TTL_SECONDS * 1000,
): Promise<{ deleted: number }> {
  const cutoff = Date.now() - olderThanMs;
  let deleted = 0;
  try {
    // outbox-tmp/<msgId>/<file> — list the per-message folders, then their files.
    const { data: dirs } = await admin.storage.from("event-files").list("outbox-tmp", { limit: 1000 });
    for (const dir of dirs ?? []) {
      if (dir.id !== null) continue; // folders have id === null; skip stray files
      const prefix = `outbox-tmp/${dir.name}`;
      const { data: files } = await admin.storage.from("event-files").list(prefix, { limit: 1000 });
      const stale = (files ?? [])
        .filter((f) => f.id !== null && f.created_at && new Date(f.created_at).getTime() < cutoff)
        .map((f) => `${prefix}/${f.name}`);
      if (stale.length) {
        const { error } = await admin.storage.from("event-files").remove(stale);
        if (!error) deleted += stale.length;
      }
    }
  } catch (err) {
    console.error("cleanupOutboxTmp failed:", err instanceof Error ? err.message : String(err));
  }
  return { deleted };
}

/** Drains queued rows from the outbox, using each row's stored sender identity.
    Sends through the tenant's configured provider (Mailgun or HighLevel); a
    HighLevel failure falls back to Mailgun so client mail never silently drops.
    Pass a service-role client when running without a user session (cron route). */
export async function processOutbox(
  client?: SupabaseClient,
  opts?: { onlyIds?: string[]; fromStatus?: "queued" | "sending"; bodySha256?: Record<string, string>; attachmentStamp?: Record<string, { documentHtmlSha256: string | null; fileSha256: string[] }> },
): Promise<{ sent: number; failed: number; suppressed?: number; skipped: string | null; error?: string }> {
  const { domain } = mailgunConfig();
  const supabase = client ?? (await createClient());
  const { data: csRow } = await supabase
    .from("company_settings")
    .select("company_name, postal_address")
    .eq("id", true)
    .maybeSingle();
  const companyName = csRow?.company_name ?? "Xpress Entertainment";
  const postalAddress = (csRow?.postal_address as string | null) ?? null;

  const mailgunReady = isMailgunConfigured();
  const highlevelReady = isHighLevelConfigured();
  // Transactional mail (booking agreements, receipts, reminders, invites) MUST
  // reach the client, so it delivers through Mailgun — a domain-authenticated,
  // delivery-tracked path (bounces/failures come back via the Mailgun webhook).
  // HighLevel is a fallback only: it marks a message "sent" the instant its API
  // accepts it, with no delivery confirmation and no retry, so trusting it as the
  // primary path means an agreement can be marked sent yet never arrive. When
  // Mailgun isn't configured we still fall back to HighLevel so nothing silently
  // fails to send at all.
  const canSend = mailgunReady || highlevelReady;
  if (!canSend) {
    return {
      sent: 0,
      failed: 0,
      skipped:
        "No email provider configured (set Mailgun MAILGUN_API_KEY/MAILGUN_DOMAIN, or HighLevel HIGHLEVEL_PI_TOKEN/HIGHLEVEL_LOCATION_ID)",
    };
  }

  const fallbackFrom = process.env.MAIL_FROM ?? `Xpress Entertainment <events@${domain}>`;
  const admin = createAdminClient(); // storage + signed URLs run service-role
  // Atomically claim queued rows (queued -> sending) before sending. This drain
  // fires from ~38 inline call sites + the 10-min cron + the mobile drain, so a
  // plain `where status='queued'` select left every row claimable for the whole
  // provider round-trip — two overlapping drains would send the same email twice.
  // claim_email_outbox flips each row under FOR UPDATE SKIP LOCKED so a row is
  // only ever handed to the one caller that owns it.
  const onlyIds = opts?.onlyIds;
  if (onlyIds && onlyIds.length === 0) return { sent: 0, failed: 0, skipped: null };
  const fromStatus = opts?.fromStatus ?? "queued";
  // claim_email_outbox is service_role-only (00256); always claim through admin.
  const claimClient = admin;
  const { data: queued, error: queueError } = onlyIds
    ? fromStatus === "sending"
      ? await claimClient.from("email_log").select("*").in("id", onlyIds).eq("status", "sending")
      : await claimClient
        .from("email_log")
        .update({ status: "sending", claimed_at: new Date().toISOString() })
        .in("id", onlyIds)
        .eq("status", "queued")
        .select("*")
    : await claimClient.rpc("claim_email_outbox", { p_limit: 50 });

  // A failed claim must NOT masquerade as an empty queue ("sent 0, healthy") —
  // surface it so the cron reports failure instead of silently sending nothing.
  if (queueError) {
    console.error("processOutbox: email_log claim failed:", queueError);
    return { sent: 0, failed: 0, skipped: null, error: `email_log claim failed: ${queueError.message}` };
  }

  let sent = 0;
  let failed = 0;
  let suppressed = 0;

  // Per-event comms pause: events run in parallel with another system (e.g. DJEP)
  // don't send automated client-facing mail. A booking helper a person clicked
  // stamps bypass_comms_pause, and staff alerts (client_id null) still go out.
  const pausedEvents = await pausedEventIdSet(supabase, (queued ?? []).map((m: { event_id?: string | null }) => m.event_id ?? null));

  for (const msg of queued ?? []) {
    const expected = opts?.bodySha256?.[msg.id as string];
    if (expected && createHash("sha256").update(msg.body_html ?? "", "utf8").digest("hex") !== expected) {
      await supabase.from("email_log").update({ status: "blocked", claimed_at: null, error: "Approval hash mismatch. Not returned to the outbox." }).eq("id", msg.id).eq("status", "sending");
      failed++;
      continue;
    }
    if (isSuppressedByCommsPause(msg, pausedEvents)) {
      await supabase
        .from("email_log")
        .update({ status: "cancelled", error: "Suppressed — automated comms paused for this event", sent_at: null })
        .eq("id", msg.id);
      suppressed++;
      continue;
    }

    const from = msg.from_address ? fmtSender(msg.from_name, msg.from_address) : fallbackFrom;

    // send-time enrichment: quote tags + attached documents (e-sign link / PDF)
    let html = msg.body_html;
    let attachments: EmailAttachment[] = [];
    let isMarketing = false;
    let enrichedHtml = msg.body_html;
    let branded = true;
    try {
      const enriched = await enrichMessage(supabase, msg);
      const decision = decideDelivery(enriched, opts?.attachmentStamp?.[msg.id as string] ?? null);
      if (!decision.deliver) {
        await supabase.from("email_log").update({ status: "blocked", claimed_at: null, error: "Attachment approval mismatch. Not returned to the outbox." }).eq("id", msg.id).eq("status", "sending");
        failed++;
        continue;
      }
      isMarketing = enriched.isMarketing;
      enrichedHtml = sanitizeHrefAttributes(decision.html);
      branded = enriched.branded;
      attachments = decision.attachments;
    } catch (err) {
      await supabase
        .from("email_log")
        .update({ status: "failed", error: `attachment: ${String(err).slice(0, 280)}` })
        .eq("id", msg.id);
      failed++;
      continue;
    }

    // CAN-SPAM: never send marketing mail to an unsubscribed address. Transactional
    // mail (agreements, receipts, invites, reminders) is exempt and always sends.
    if (isMarketing && msg.to_address && (await isEmailOptedOut(admin, msg.to_address))) {
      await supabase
        .from("email_log")
        .update({ status: "cancelled", error: "Suppressed — recipient unsubscribed from marketing email", sent_at: null })
        .eq("id", msg.id);
      suppressed++;
      continue;
    }

    // Footer: postal address on all mail; one-click unsubscribe on marketing mail.
    const unsubUrl =
      isMarketing && msg.to_address ? `${appUrl()}/api/unsubscribe/${unsubscribeToken(msg.to_address)}` : null;
    const footer: EmailFooter = { postalAddress, unsubscribeUrl: unsubUrl };
    // brandWrap embeds the footer via emailShell when it actually wraps; if the body
    // was already full HTML (brandWrap returns it unchanged) or the mail is unbranded,
    // append the footer so the address/unsubscribe is present exactly once.
    const wrapped = branded ? brandWrap(enrichedHtml, companyName, footer) : enrichedHtml;
    html = wrapped === enrichedHtml ? withComplianceFooter(wrapped, companyName, footer) : wrapped;

    const sendViaMailgun = () =>
      mailgunSend({
        from,
        to: msg.to_address,
        subject: msg.subject,
        html,
        replyTo: msg.reply_to,
        tags: ["xos", msg.event_id ? "event" : "manual", ...(isMarketing ? ["marketing"] : [])],
        attachments,
        listUnsubscribeUrl: unsubUrl,
        trackClicks: htmlHasJoinLink(html) ? false : undefined,
      });

    // Deliver via Mailgun (verified, delivery-tracked). Only when Mailgun isn't
    // configured do we fall back to HighLevel — passing the message's own From so
    // GHL sends from the company/salesperson identity, not GHL's default sender.
    let result: { ok: true; id: string } | { ok: false; error: string };
    let deliveredViaMailgun = false;
    if (mailgunReady) {
      result = await sendViaMailgun();
      deliveredViaMailgun = result.ok;
    } else if (highlevelReady && msg.to_address) {
      const attachmentUrls = attachments.length
        ? await attachmentsToSignedUrls(admin, msg.id, attachments)
        : [];
      // Recipient name isn't on the log row; GHL matches/creates the contact by
      // email and the conversation sync links it back to the XOS client.
      const hl = await sendEmailViaHighLevel({
        toEmail: msg.to_address,
        subject: msg.subject,
        html,
        attachmentUrls,
        fromEmail: msg.from_address ?? null,
        replyTo: msg.reply_to ?? null,
      });
      result = hl.ok
        ? { ok: true, id: hl.messageId ?? "" }
        : { ok: false, error: `HighLevel: ${hl.error}` };
    } else {
      result = { ok: false, error: "No usable email provider for this message" };
    }

    if (result.ok) {
      const { error: markSentErr } = await admin
        .from("email_log")
        .update({
          status: "sent",
          sent_at: new Date().toISOString(),
          provider_message_id: result.id || null,
          body_html: html, // persist the enriched body — the log shows what was actually sent
          error: null,
        })
        .eq("id", msg.id)
        .eq("status", "sending");
      if (markSentErr) {
        // Provider already accepted the message — leave status=sending so the
        // stale reclaim path retries the mark, not a second send. Count as failed
        // so cron monitors notice.
        console.error("processOutbox: mark sent failed for", msg.id, markSentErr.message);
        failed++;
        continue;
      }
      sent++;

      // Best-effort: thread a copy of the Mailgun-delivered email into the
      // client's GHL conversation WITHOUT re-sending it (via the Marketplace-App
      // OAuth token + Conversation Provider), so outbound mail still shows in
      // Comms. Dormant until the app is connected. A GHL-fallback send already
      // threaded itself, so only the Mailgun path logs a copy.
      // A GHL-fallback send is already in GHL (and syncs into Comms by itself).
      let threadedInHl = !deliveredViaMailgun;
      if (deliveredViaMailgun && msg.to_address && isThreadingConfigured()) {
        const attachmentUrls = attachments.length
          ? await attachmentsToSignedUrls(admin, msg.id, attachments)
          : [];
        const threaded = await threadOutboundEmailViaOAuth(admin, {
          toEmail: msg.to_address,
          fromName: msg.from_name,
          fromEmail: msg.from_address,
          subject: msg.subject,
          html,
          attachmentUrls,
        });
        threadedInHl = threaded.ok;
      }
      // Show the send in the event Comms tab + on the GHL contact (every
      // event_clients chip + GHL conversation log). Shared step never blocks send.
      if (msg.to_address) {
        const attachmentMeta = attachments.map((a) => ({
          filename: a.filename,
        }));
        await recordXosEmailInComms(admin, {
          emailLogId: msg.id,
          toEmail: msg.to_address,
          clientId: msg.client_id ?? null,
          subject: msg.subject || "(no subject)",
          html,
          sentAt: new Date().toISOString(),
          threadedInHl,
          eventId: (msg.event_id as string | null) ?? null,
          fromName: (msg.from_name as string | null) ?? null,
          fromEmail: (msg.from_address as string | null) ?? null,
          helperId: ((msg as { helper_id?: string | null }).helper_id) ?? null,
          templateId: (msg.template_id as string | null) ?? null,
          sourceKind: ((msg as { comms_source?: "scheduled_template" | "booking_helper" | "payment_reminder" | "manual" | "system" | "other" | null }).comms_source) ?? null,
          sourceLabel: ((msg as { comms_source_label?: string | null }).comms_source_label) ?? null,
          attachments: attachmentMeta,
          ghlMessageId: deliveredViaMailgun ? null : result.id || null,
        });
      }
    } else {
      await supabase.from("email_log").update({ status: "failed", error: result.error }).eq("id", msg.id);
      failed++;
    }
  }

  return { sent, failed, suppressed, skipped: null };
}

/** Sends a one-off test email and records it in the outbox/log. */
/** Send a one-off email wrapped in the branded XOS shell, logged to email_log.
    Used for account invites and password resets (and any future transactional
    mail that isn't a template). Sends immediately (not via the outbox). */
export async function sendBrandedEmail(opts: {
  to: string;
  subject: string;
  /** Inner HTML placed inside the white card body of the branded shell. */
  contentHtml: string;
  /** Stored in email_log instead of the delivered HTML. Use this for one-time
      codes so the log cannot be used to sign in. */
  loggedBodyHtml?: string;
  /** Optional file attachments (Mailgun path only, e.g. a run-of-show PDF). */
  attachments?: { filename: string; data: Buffer; contentType: string }[];
  supabase?: SupabaseClient;
}): Promise<{ ok: boolean; error?: string }> {
  const { domain } = mailgunConfig();

  const supabase = opts.supabase ?? (await createClient());
  const { data: cs } = await supabase
    .from("company_settings")
    .select("from_name, from_email, reply_to, company_name, postal_address")
    .eq("id", true)
    .maybeSingle();

  // Invites, resets & reset codes are deliverability-critical: a client who can't
  // receive them can't get into the portal or recover their account. Deliver
  // through Mailgun (domain-authenticated, delivery-tracked) and fall back to
  // HighLevel only when Mailgun isn't configured — never trust HighLevel's
  // accept-as-sent as the primary path. Mirrors processOutbox.
  const mailgunReady = isMailgunConfigured();
  const highlevelReady = isHighLevelConfigured();
  const canSend = mailgunReady || highlevelReady;
  if (!canSend) {
    return {
      ok: false,
      error:
        "No email provider configured (set Mailgun MAILGUN_API_KEY/MAILGUN_DOMAIN, or HighLevel HIGHLEVEL_PI_TOKEN/HIGHLEVEL_LOCATION_ID)",
    };
  }

  const fromName = cs?.from_name ?? "Xpress Entertainment";
  const fromEmail = cs?.from_email ?? `events@${domain}`;
  const companyName = cs?.company_name ?? "Xpress Entertainment";
  // Transactional (invites/resets): include the postal address, no unsubscribe.
  const html = emailShell(companyName, `<div style="padding:30px;">${sanitizeHrefAttributes(opts.contentHtml)}</div>`, {
    postalAddress: (cs?.postal_address as string | null) ?? null,
  });

  // Deliver via Mailgun; fall back to HighLevel (from the company identity) only
  // when Mailgun isn't configured.
  let result: { ok: true; id: string } | { ok: false; error: string };
  if (mailgunReady) {
    result = await mailgunSend({
      from: fmtSender(fromName, fromEmail),
      to: opts.to,
      subject: opts.subject,
      html,
      replyTo: cs?.reply_to ?? fromEmail,
      tags: ["xos", "account"],
      attachments: opts.attachments,
      trackClicks: htmlHasJoinLink(opts.contentHtml) ? false : undefined,
    });
  } else {
    const hl = await sendEmailViaHighLevel({
      toEmail: opts.to,
      subject: opts.subject,
      html,
      fromEmail,
      replyTo: cs?.reply_to ?? fromEmail,
    });
    result = hl.ok ? { ok: true, id: hl.messageId ?? "" } : { ok: false, error: `HighLevel: ${hl.error}` };
  }

  await supabase.from("email_log").insert({
    to_address: opts.to,
    from_name: fromName,
    from_address: fromEmail,
    reply_to: cs?.reply_to ?? fromEmail,
    subject: opts.subject,
    body_html: opts.loggedBodyHtml ?? html,
    status: result.ok ? "sent" : "failed",
    sent_at: result.ok ? new Date().toISOString() : null,
    provider_message_id: result.ok ? result.id || null : null,
    error: result.ok ? null : result.error,
  });

  return result.ok ? { ok: true } : { ok: false, error: result.error };
}

export async function sendTestEmail(to: string): Promise<{ ok: boolean; error?: string }> {
  const { domain } = mailgunConfig();

  const supabase = await createClient();
  const { data: cs } = await supabase
    .from("company_settings")
    .select("from_name, from_email, reply_to, company_name, email_provider")
    .eq("id", true)
    .maybeSingle();

  const provider = (cs?.email_provider ?? "mailgun") as "mailgun" | "highlevel";
  const useHighLevel = provider === "highlevel" && isHighLevelConfigured();
  if (!useHighLevel && !isMailgunConfigured()) return { ok: false, error: "Email provider not configured" };

  const fromName = cs?.from_name ?? "Xpress Entertainment";
  const fromEmail = cs?.from_email ?? `events@${domain}`;
  const companyName = cs?.company_name ?? "Xpress Entertainment";
  const subject = "XOS test email";
  // Send the test in the branded shell so it also confirms the design survives
  // whichever provider is active.
  const html = emailShell(
    companyName,
    `<div style="padding:30px;color:#2c2c33;font-size:15px;line-height:1.6;">
      <p>This is a test email from XOS, sent through <strong>${useHighLevel ? "HighLevel" : "Mailgun"}</strong>.</p>
      <p>If you're reading this, sending is configured correctly${useHighLevel ? " — and this message should also appear in the client's Comms thread" : ""}.</p>
    </div>`
  );

  const result = useHighLevel
    ? await (async () => {
        const hl = await sendEmailViaHighLevel({
          toEmail: to,
          subject,
          html,
          fromEmail,
          replyTo: cs?.reply_to ?? fromEmail,
        });
        return hl.ok
          ? ({ ok: true, id: hl.messageId ?? "" } as const)
          : ({ ok: false, error: hl.error } as const);
      })()
    : await mailgunSend({
        from: fmtSender(fromName, fromEmail),
        to,
        subject,
        html,
        replyTo: cs?.reply_to ?? fromEmail,
        tags: ["xos", "test"],
      });

  await supabase.from("email_log").insert({
    to_address: to,
    from_name: fromName,
    from_address: fromEmail,
    reply_to: cs?.reply_to ?? fromEmail,
    subject,
    body_html: html,
    status: result.ok ? "sent" : "failed",
    sent_at: result.ok ? new Date().toISOString() : null,
    provider_message_id: result.ok ? result.id || null : null,
    error: result.ok ? null : result.error,
  });

  return result.ok ? { ok: true } : { ok: false, error: result.error };
}
