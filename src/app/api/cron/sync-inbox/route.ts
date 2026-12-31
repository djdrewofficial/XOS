import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { runSilentConversationSync } from "@/lib/ghlSilentSync";
import { bearerMatchesSecret, timingSafeEqualString } from "@/lib/timingSafe";

/* Dedicated authenticated HighLevel conversation sync.
   Does NOT drain email/SMS outboxes, does NOT send notifications, does NOT
   touch Camila. Schedule this on a cadence at least as frequent as
   CONSENT_SYNC_STALE_MS (15m) — recommend every 2–5 minutes.

   Auth: Bearer CRON_SECRET or cron_auth.token (same as send-outbox). */

export const dynamic = "force-dynamic";

async function authorized(req: Request, admin: SupabaseClient): Promise<boolean> {
  const header = req.headers.get("authorization") ?? "";
  if (bearerMatchesSecret(header, process.env.CRON_SECRET)) return true;
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return false;
  const { data } = await admin.from("cron_auth").select("token").limit(1).maybeSingle();
  return !!data?.token && timingSafeEqualString(token, data.token);
}

async function run(req: Request) {
  const admin = createAdminClient();
  if (!(await authorized(req, admin))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const full = new URL(req.url).searchParams.get("full") === "1";
  const force = new URL(req.url).searchParams.get("force") === "1";
  const result = await runSilentConversationSync(admin, { full, force });

  const status = result.error ? 500 : 200;
  return NextResponse.json(
    {
      sync: result,
      note: "Silent sync only — no outbox drain, no notifications, no Camila.",
    },
    { status },
  );
}

export async function POST(req: Request) {
  return run(req);
}

export async function GET(req: Request) {
  return run(req);
}
