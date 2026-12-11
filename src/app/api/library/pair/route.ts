import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { exchangePairingCode } from "@/lib/library/pairing";
import { clientIp, isRateLimited, recordRateHit } from "@/lib/rateLimit";
import { z } from "zod";

export const runtime = "nodejs";

// Unknown keys (e.g. a hostname from an old build) are stripped, never stored:
// Mac hostnames usually embed the owner's name.
const bodySchema = z.object({
  code: z.string().min(8).max(20),
  appVersion: z.string().max(40).optional(),
});

export async function POST(req: Request) {
  const admin = createAdminClient();
  const ip = clientIp(req) ?? "unknown";
  if (await isRateLimited(admin, "library_pair_ip", ip, 20, 60_000)) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_schema" }, { status: 400 });
  }

  await recordRateHit(admin, "library_pair_ip", ip, 60_000);

  const result = await exchangePairingCode(admin, parsed.data.code, {
    appVersion: parsed.data.appVersion,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  // Raw token returned once — store in Keychain on the Mac. Never log it.
  return NextResponse.json({
    deviceId: result.deviceId,
    token: result.token,
    tokenPrefix: result.tokenPrefix,
    label: result.label,
  });
}
