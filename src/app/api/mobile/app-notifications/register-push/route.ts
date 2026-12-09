import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireMobileUser } from "@/lib/mobileCouple";

/* Register (or refresh) an Expo push token for the couple app (xpress-client).
   Separate from staff device_tokens — see app_device_tokens (migration 00242).
   Uses xos_register_app_push_token (00256) so a second account on the same
   device can take the token over (RLS alone blocked updating another user's row). */
export async function POST(req: Request) {
  const caller = await requireMobileUser(req);
  if (caller instanceof NextResponse) return caller;

  const { expoPushToken, platform, deviceName } = (await req.json().catch(() => ({}))) as {
    expoPushToken?: string;
    platform?: string;
    deviceName?: string;
  };
  const pushToken = (expoPushToken ?? "").toString().trim();
  if (!pushToken) {
    return NextResponse.json({ error: "expoPushToken is required" }, { status: 400 });
  }

  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { error } = await supabase.rpc("xos_register_app_push_token", {
    p_token: pushToken,
    p_platform: platform ?? null,
    p_device_name: deviceName ?? null,
  });
  if (error) return NextResponse.json({ error: "Could not register push token" }, { status: 500 });

  return NextResponse.json({ ok: true });
}
