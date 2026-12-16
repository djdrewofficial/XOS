import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { processSmsOutbox, toE164 } from "@/lib/highlevel";
import { joinLinkTagValues } from "@/lib/eventAccessServer";

/* PUBLIC (middleware-exempt). Lets a client text their partner/planner an
   invite to join the event in the Xpress DJs App via the guest join link.
   Body: { token, name, phone }. Sends via the same SMS outbox (TCPA STOP gate
   in processSmsOutbox). The pay_token is the authorization. Rate-limited per
   event so this can't be used as an open SMS relay. */

export const dynamic = "force-dynamic";

const MAX_INVITES_PER_HOUR = 5;
/** Fingerprint in sms_log.body for rate-limit matching (must stay stable). */
export const PARTNER_INVITE_SMS_MARKER = "Xpress DJs App";

export async function POST(req: Request) {
  let body: { token?: string; name?: string; phone?: string } = {};
  try {
    body = await req.json();
  } catch {
    /* empty */
  }
  const token = (body.token ?? "").toString();
  // Strip newlines/controls and cap length — `name` is interpolated into the SMS.
  const name = (body.name ?? "")
    .toString()
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, 60);
  const e164 = toE164((body.phone ?? "").toString());
  if (!token) return NextResponse.json({ error: "Missing link." }, { status: 400 });
  if (!e164) return NextResponse.json({ error: "Enter a valid mobile number." }, { status: 400 });

  const supabase = createAdminClient();
  const { data: ev } = await supabase
    .from("events")
    .select("id, name, client:clients(first_name, last_name)")
    .eq("pay_token", token)
    .maybeSingle();
  if (!ev) return NextResponse.json({ error: "Invalid link." }, { status: 404 });

  // Rate limit: cap invite texts per event per hour (anti-relay).
  const sinceHr = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { count } = await supabase
    .from("sms_log")
    .select("id", { count: "exact", head: true })
    .eq("event_id", ev.id)
    .gt("created_at", sinceHr)
    .ilike("body", `%${PARTNER_INVITE_SMS_MARKER}%`);
  if ((count ?? 0) >= MAX_INVITES_PER_HOUR) {
    return NextResponse.json({ error: "Too many invites just now — please try again a little later." }, { status: 429 });
  }

  const links = await joinLinkTagValues(ev.id);
  const guestLink = (links?.guest ?? "").trim();
  if (!guestLink) {
    return NextResponse.json(
      { error: "Your guest invite link isn't ready yet. Reply to us and we'll send it." },
      { status: 503 },
    );
  }

  const c = ev.client as { first_name?: string; last_name?: string } | null;
  const clientName = `${c?.first_name ?? ""} ${c?.last_name ?? ""}`.trim() || "your partner";
  const hi = name ? `Hey ${name}, ` : "Hi! ";
  const eventLabel = ev.name || "the event";
  const msg = `${hi}${clientName} is inviting you to join the Xpress DJs App to plan ${eventLabel} entertainment together! Join here: ${guestLink}`;

  const { error } = await supabase.from("sms_log").insert({
    event_id: ev.id,
    to_number: e164,
    body: msg,
    status: "queued",
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  await processSmsOutbox(supabase);
  return NextResponse.json({ ok: true });
}
