import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireMobileStaffModule } from "@/lib/apiAuth";

/* Register (or refresh) an Expo push token for the signed-in staff user. The XOS
   Mobile app calls this after sign-in with the user's Supabase access token
   (Bearer header). Identity (employee_id / effective_tier) is derived server-side
   by xos_register_staff_push_token (00256) so a caller cannot claim master_admin
   or another employee's id. A second account on the same device takes the token. */
export async function POST(req: Request) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    },
  );
  const denied = await requireMobileStaffModule(supabase, token, "events", "view");
  if (denied) return denied;

  const { expoPushToken, platform, deviceName } = (await req.json().catch(() => ({}))) as {
    expoPushToken?: string;
    platform?: string;
    deviceName?: string;
  };
  const pushToken = (expoPushToken ?? "").toString().trim();
  if (!pushToken) {
    return NextResponse.json({ error: "expoPushToken is required" }, { status: 400 });
  }

  const { error } = await supabase.rpc("xos_register_staff_push_token", {
    p_token: pushToken,
    p_platform: platform ?? null,
    p_device_name: deviceName ?? null,
  });
  if (error) return NextResponse.json({ error: "Could not register push token" }, { status: 500 });

  return NextResponse.json({ ok: true });
}
