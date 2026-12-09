import { NextResponse } from "next/server";
import { parseInviteInput } from "@/lib/eventAccess";
import { createEventInvite } from "@/lib/eventAccessServer";
import { accessResponse, isUuid, requireCoupleHost } from "@/lib/mobileCouple";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIp, isRateLimited, recordRateHit } from "@/lib/rateLimit";

/* Invite someone onto this event by phone or email.
   POST { phone?, email?, name?, role?, lang? } → { invite, delivery } */

export async function POST(req: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  if (!isUuid(eventId)) return NextResponse.json({ error: "That event was not found." }, { status: 404 });
  const caller = await requireCoupleHost(req, eventId);
  if (caller instanceof NextResponse) return caller;
  const adminRl = createAdminClient();
  const ip = clientIp(req) ?? caller.userId;
  const HOUR = 60 * 60 * 1000;
  if (
    (await isRateLimited(adminRl, "event-invite:user", caller.userId, 20, HOUR)) ||
    (await isRateLimited(adminRl, "event-invite:event", eventId, 40, HOUR)) ||
    (await isRateLimited(adminRl, "event-invite:ip", ip, 40, HOUR))
  ) {
    return NextResponse.json({ error: "Too many invites. Try again later." }, { status: 429 });
  }
  await recordRateHit(adminRl, "event-invite:user", caller.userId, HOUR);
  await recordRateHit(adminRl, "event-invite:event", eventId, HOUR);
  await recordRateHit(adminRl, "event-invite:ip", ip, HOUR);
  const parsed = parseInviteInput(await req.json().catch(() => null));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  try {
    const result = await createEventInvite({
      eventId,
      userId: caller.userId,
      callerEmail: caller.email,
      callerPhone: caller.phone,
      parsed,
    });
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return accessResponse(err);
  }
}
