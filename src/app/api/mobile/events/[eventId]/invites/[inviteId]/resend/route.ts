import { NextResponse } from "next/server";
import { resendEventInvite } from "@/lib/eventAccessServer";
import { accessResponse, isUuid, requireCoupleHost } from "@/lib/mobileCouple";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIp, isRateLimited, recordRateHit } from "@/lib/rateLimit";

export async function POST(req: Request, { params }: { params: Promise<{ eventId: string; inviteId: string }> }) {
  const { eventId, inviteId } = await params;
  if (!isUuid(eventId) || !isUuid(inviteId)) return NextResponse.json({ error: "That invite was not found." }, { status: 404 });
  const caller = await requireCoupleHost(req, eventId);
  if (caller instanceof NextResponse) return caller;
  const adminRl = createAdminClient();
  const ip = clientIp(req) ?? caller.userId;
  const HOUR = 60 * 60 * 1000;
  if (
    (await isRateLimited(adminRl, "event-invite-resend:user", caller.userId, 20, HOUR)) ||
    (await isRateLimited(adminRl, "event-invite-resend:event", eventId, 40, HOUR)) ||
    (await isRateLimited(adminRl, "event-invite-resend:ip", ip, 40, HOUR))
  ) {
    return NextResponse.json({ error: "Too many invite resends. Try again later." }, { status: 429 });
  }
  await recordRateHit(adminRl, "event-invite-resend:user", caller.userId, HOUR);
  await recordRateHit(adminRl, "event-invite-resend:event", eventId, HOUR);
  await recordRateHit(adminRl, "event-invite-resend:ip", ip, HOUR);
  try {
    return NextResponse.json(await resendEventInvite({ eventId, inviteId, userId: caller.userId }));
  } catch (err) {
    return accessResponse(err);
  }
}
