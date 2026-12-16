import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { processSmsOutbox, toE164 } from "@/lib/highlevel";
import { joinLinkTagValues } from "@/lib/eventAccessServer";
import { handlePartnerInvite, PARTNER_INVITE_SMS_MARKER } from "@/lib/partnerInvite";

/* PUBLIC (middleware-exempt). Lets a client text their partner/planner an
   invite to join the event in the Xpress DJs App via the guest join link.
   Body: { token, name, phone }. Sends via the same SMS outbox (TCPA STOP gate
   in processSmsOutbox). The pay_token is the authorization. Rate-limited per
   event so this can't be used as an open SMS relay. */

export const dynamic = "force-dynamic";

export { PARTNER_INVITE_SMS_MARKER };

export async function POST(req: Request) {
  let body: { token?: string; name?: string; phone?: string } = {};
  try {
    body = await req.json();
  } catch {
    /* empty */
  }
  const result = await handlePartnerInvite(body, {
    createAdminClient,
    toE164,
    joinLinkTagValues,
    processSmsOutbox,
  });
  return NextResponse.json(result.body, { status: result.status });
}
