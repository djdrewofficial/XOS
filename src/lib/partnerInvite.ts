/* Partner / planner invite SMS from the post-booking planning page.
   Queues through sms_log so processSmsOutbox applies the TCPA STOP gate.
   Rate-limit fingerprint is an invisible marker (not brand wording). */

import type { SupabaseClient } from "@supabase/supabase-js";

export const MAX_PARTNER_INVITES_PER_HOUR = 5;

/**
 * Invisible rate-limit fingerprint appended to invite SMS bodies.
 * Zero-width / word-joiner chars only; not shown to the recipient, not brand text.
 * Must stay stable so historical invite rows still count toward the cap.
 */
export const PARTNER_INVITE_SMS_MARKER = "\u200B\u200C\u200D\u2060\u200B\u200C\u200D";

export type PartnerInviteBody = { token?: string; name?: string; phone?: string };

export type PartnerInviteDeps = {
  createAdminClient: () => SupabaseClient;
  toE164: (raw: string) => string | null;
  joinLinkTagValues: (eventId: string) => Promise<{ host: string; guest: string } | null>;
  processSmsOutbox: (supabase: SupabaseClient) => Promise<unknown>;
};

export type PartnerInviteResult = {
  status: number;
  body: Record<string, unknown>;
  /** Queued SMS body when status is 200 (for tests). */
  queuedBody?: string;
};

export function buildPartnerInviteSms(opts: {
  name: string;
  clientName: string;
  eventLabel: string;
  guestLink: string;
}): string {
  const hi = opts.name ? `Hey ${opts.name}, ` : "Hi! ";
  const msg = `${hi}${opts.clientName} is inviting you to join the Xpress DJs App to plan ${opts.eventLabel} entertainment together! Join here: ${opts.guestLink}`;
  return `${msg}${PARTNER_INVITE_SMS_MARKER}`;
}

export async function handlePartnerInvite(
  raw: PartnerInviteBody,
  deps: PartnerInviteDeps,
): Promise<PartnerInviteResult> {
  const token = (raw.token ?? "").toString();
  const name = (raw.name ?? "")
    .toString()
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, 60);
  const e164 = deps.toE164((raw.phone ?? "").toString());
  if (!token) return { status: 400, body: { error: "Missing link." } };
  if (!e164) return { status: 400, body: { error: "Enter a valid mobile number." } };

  const supabase = deps.createAdminClient();
  const { data: ev } = await supabase
    .from("events")
    .select("id, name, client:clients(first_name, last_name)")
    .eq("pay_token", token)
    .maybeSingle();
  if (!ev) return { status: 404, body: { error: "Invalid link." } };

  const sinceHr = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { count } = await supabase
    .from("sms_log")
    .select("id", { count: "exact", head: true })
    .eq("event_id", ev.id)
    .gt("created_at", sinceHr)
    .like("body", `%${PARTNER_INVITE_SMS_MARKER}%`);
  if ((count ?? 0) >= MAX_PARTNER_INVITES_PER_HOUR) {
    return {
      status: 429,
      body: { error: "Too many invites just now. Please try again in a little while." },
    };
  }

  const links = await deps.joinLinkTagValues(ev.id);
  const guestLink = (links?.guest ?? "").trim();
  if (!guestLink) {
    return {
      status: 503,
      body: { error: "Your guest invite link isn't ready yet. Reply to us and we'll send it." },
    };
  }

  const c = ev.client as { first_name?: string; last_name?: string } | null;
  const clientName = `${c?.first_name ?? ""} ${c?.last_name ?? ""}`.trim() || "your partner";
  const eventLabel = (ev.name as string | null) || "the event";
  const msg = buildPartnerInviteSms({ name, clientName, eventLabel, guestLink });

  const { error } = await supabase.from("sms_log").insert({
    event_id: ev.id,
    to_number: e164,
    body: msg,
    status: "queued",
  });
  if (error) return { status: 500, body: { error: error.message } };
  await deps.processSmsOutbox(supabase);
  return { status: 200, body: { ok: true }, queuedBody: msg };
}
