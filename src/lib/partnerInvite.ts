/* Partner / planner invite SMS from the post-booking planning page.
   Queues through sms_log so processSmsOutbox applies the TCPA STOP gate.
   Rate-limit fingerprint is sms_log.purpose = 'partner_invite' (migration 00274).
   Until that column exists, insert/count fall back so deploy order is safe. */

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";

export const MAX_PARTNER_INVITES_PER_HOUR = 5;
export const PARTNER_INVITE_PURPOSE = "partner_invite";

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
  /** True when rate-limit/insert skipped purpose because the column is missing. */
  purposeColumnMissing?: boolean;
};

export function buildPartnerInviteSms(opts: {
  name: string;
  clientName: string;
  eventLabel: string;
  guestLink: string;
}): string {
  const hi = opts.name ? `Hey ${opts.name}, ` : "Hi! ";
  return `${hi}${opts.clientName} is inviting you to join the Xpress DJs App to plan ${opts.eventLabel} entertainment together! Join here: ${opts.guestLink}`;
}

/** PostgREST / Postgres signals that sms_log.purpose is not in the schema yet. */
export function isSmsLogPurposeMissing(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === "PGRST204" || error.code === "42703") return true;
  return /purpose|PGRST204|42703|schema cache|column .* does not exist/i.test(error.message ?? "");
}

async function countPartnerInvitesLastHour(
  supabase: SupabaseClient,
  eventId: string,
  sinceIso: string,
): Promise<{ count: number; purposeColumnMissing: boolean }> {
  const { count, error } = await supabase
    .from("sms_log")
    .select("id", { count: "exact", head: true })
    .eq("event_id", eventId)
    .eq("purpose", PARTNER_INVITE_PURPOSE)
    .gt("created_at", sinceIso);

  if (error && isSmsLogPurposeMissing(error)) {
    // Column not applied yet: do not guess from body text (would false-positive
    // on other app SMS). Treat as zero invites until migration 00274 lands.
    return { count: 0, purposeColumnMissing: true };
  }
  if (error) {
    // Unexpected count failure — fail closed on status so we do not open a relay.
    throw error;
  }
  return { count: count ?? 0, purposeColumnMissing: false };
}

async function insertPartnerInviteSms(
  supabase: SupabaseClient,
  row: { event_id: string; to_number: string; body: string; status: string; purpose: string },
): Promise<{ error: PostgrestError | null; purposeColumnMissing: boolean }> {
  const withPurpose = await supabase.from("sms_log").insert(row);
  if (!withPurpose.error) return { error: null, purposeColumnMissing: false };
  if (!isSmsLogPurposeMissing(withPurpose.error)) {
    return { error: withPurpose.error, purposeColumnMissing: false };
  }
  const withoutPurpose = {
    event_id: row.event_id,
    to_number: row.to_number,
    body: row.body,
    status: row.status,
  };
  const fallback = await supabase.from("sms_log").insert(withoutPurpose);
  return { error: fallback.error, purposeColumnMissing: true };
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
  let inviteCount: number;
  let purposeColumnMissing = false;
  try {
    const counted = await countPartnerInvitesLastHour(supabase, ev.id, sinceHr);
    inviteCount = counted.count;
    purposeColumnMissing = counted.purposeColumnMissing;
  } catch (err) {
    const message = err && typeof err === "object" && "message" in err ? String((err as { message: unknown }).message) : "Could not check invite limit.";
    return { status: 500, body: { error: message } };
  }
  if (inviteCount >= MAX_PARTNER_INVITES_PER_HOUR) {
    return {
      status: 429,
      body: { error: "Too many invites just now. Please try again in a little while." },
      purposeColumnMissing,
    };
  }

  const links = await deps.joinLinkTagValues(ev.id);
  const guestLink = (links?.guest ?? "").trim();
  if (!guestLink) {
    return {
      status: 503,
      body: { error: "Your guest invite link isn't ready yet. Reply to us and we'll send it." },
      purposeColumnMissing,
    };
  }

  const c = ev.client as { first_name?: string; last_name?: string } | null;
  const clientName = `${c?.first_name ?? ""} ${c?.last_name ?? ""}`.trim() || "your partner";
  const eventLabel = (ev.name as string | null) || "the event";
  const msg = buildPartnerInviteSms({ name, clientName, eventLabel, guestLink });

  const inserted = await insertPartnerInviteSms(supabase, {
    event_id: ev.id,
    to_number: e164,
    body: msg,
    status: "queued",
    purpose: PARTNER_INVITE_PURPOSE,
  });
  if (inserted.error) return { status: 500, body: { error: inserted.error.message }, purposeColumnMissing: true };
  purposeColumnMissing = purposeColumnMissing || inserted.purposeColumnMissing;

  await deps.processSmsOutbox(supabase);
  return { status: 200, body: { ok: true }, queuedBody: msg, purposeColumnMissing };
}
