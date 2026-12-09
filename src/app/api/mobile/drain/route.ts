import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireMobileStaffModule } from "@/lib/apiAuth";
import { getMobileMe } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { processOutbox } from "@/lib/mailgun";
import { processSmsOutbox } from "@/lib/highlevel";

/* Drain specific email + SMS outbox rows immediately — called by the XOS Mobile
   app right after it queues work. Auth: Bearer JWT. Gated on inbox access.
   L5: never drains the whole company queue; body.onlyIds is required (max 50). */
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
  const me = await getMobileMe(supabase, token);
  if (!me) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = await requireMobileStaffModule(supabase, token, "inbox", me.fieldStaff ? "view" : "edit");
  if (denied) return denied;

  const body = (await req.json().catch(() => ({}))) as { onlyIds?: unknown };
  const onlyIds = Array.isArray(body.onlyIds)
    ? body.onlyIds.filter((id): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)).slice(0, 50)
    : [];
  if (!onlyIds.length) {
    return NextResponse.json({ ok: true, email: { sent: 0, failed: 0 }, sms: { sent: 0, failed: 0 } });
  }

  const admin = createAdminClient();
  const [email, sms] = await Promise.all([
    processOutbox(admin, { onlyIds }),
    processSmsOutbox(admin, { onlyIds }),
  ]);
  return NextResponse.json({ ok: true, email, sms });
}
