import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendMorningBriefing } from "@/lib/morningBriefing";
import { sendStaffBriefings } from "@/lib/staffBriefing";
import { runVendorMatching } from "@/lib/vendorMatch";
import { bearerMatchesSecret, timingSafeEqualString } from "@/lib/timingSafe";

/* Hourly dispatcher for the daily AI tasks. Reads ai_tasks (managed in
   Settings → AI Assistant) and runs each enabled task once on its configured
   hour, in the company's timezone. Driven by pg_cron (reliable on this project;
   the Netlify scheduled fn does not fire) which sends the shared cron_auth token;
   also accepts Bearer <CRON_SECRET>. */

export const dynamic = "force-dynamic";
export const maxDuration = 120;

async function authorized(req: Request, admin: SupabaseClient): Promise<boolean> {
  const header = req.headers.get("authorization") ?? "";
  if (bearerMatchesSecret(header, process.env.CRON_SECRET)) return true;
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return false;
  const { data } = await admin.from("cron_auth").select("token").limit(1).maybeSingle();
  return !!data?.token && timingSafeEqualString(token, data.token);
}

function localParts(tz: string): { hour: number; date: string } {
  const now = new Date();
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", hour12: false }).format(now));
  // en-CA gives YYYY-MM-DD
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return { hour: hour === 24 ? 0 : hour, date };
}

async function run(req: Request) {
  const admin = createAdminClient();
  if (!(await authorized(req, admin))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const force = new URL(req.url).searchParams.get("force") === "1";

  const { data: cs } = await admin.from("company_settings").select("timezone").eq("id", true).maybeSingle();
  const tz = cs?.timezone || "America/New_York";
  const { hour, date } = localParts(tz);

  const { data: tasks } = await admin.from("ai_tasks").select("*").eq("enabled", true);
  const ran: { key: string; ok: boolean; error?: string | null }[] = [];

  for (const t of tasks ?? []) {
    const cfg = (t.config ?? {}) as { recipients?: string; hour?: number };
    const due = force || ((cfg.hour ?? 7) === hour && t.last_run_on !== date);
    if (!due) continue;
    // Claim the day slot BEFORE sending so overlapping cron ticks cannot double-fire (M12).
    if (!force) {
      const { data: claimed } = await admin
        .from("ai_tasks")
        .update({ last_run_on: date })
        .eq("key", t.key)
        .eq("enabled", true)
        .neq("last_run_on", date)
        .select("key");
      // Also claim rows where last_run_on is null
      const got = claimed?.length
        ? claimed
        : (
            await admin
              .from("ai_tasks")
              .update({ last_run_on: date })
              .eq("key", t.key)
              .eq("enabled", true)
              .is("last_run_on", null)
              .select("key")
          ).data;
      if (!got?.length) continue;
    }
    try {
      if (t.key === "morning_briefing") {
        await sendMorningBriefing(admin, cfg.recipients || "events@xpressdjs.com");
      } else if (t.key === "staff_briefings") {
        await sendStaffBriefings(admin);
      } else if (t.key === "vendor_matching") {
        await runVendorMatching(admin);
      } else {
        continue;
      }
      if (force) await admin.from("ai_tasks").update({ last_run_on: date }).eq("key", t.key);
      ran.push({ key: t.key, ok: true });
    } catch (e) {
      // Roll back the claim so the next tick can retry.
      if (!force) await admin.from("ai_tasks").update({ last_run_on: t.last_run_on }).eq("key", t.key);
      ran.push({ key: t.key, ok: false, error: e instanceof Error ? e.message : "failed" });
    }
  }

  // Surface failures instead of hiding them in a 200 body: log for the Netlify
  // function logs, drop a best-effort staff notification, and return non-200 so
  // the cron monitor flags the run (a failed task didn't set last_run_on, so it
  // retries next tick).
  const failed = ran.filter((r) => !r.ok);
  if (failed.length) {
    console.error("ai-tasks: task(s) failed:", failed);
    for (const f of failed) {
      try {
        await admin.rpc("create_notification", {
          p_type: "system_alert",
          p_title: `Scheduled AI task failed: ${f.key}`,
          p_body: f.error ?? "failed",
          p_href: "/settings/ai-assistant",
        });
      } catch {
        /* alerting is best-effort — the log + non-200 status are the reliable signals */
      }
    }
  }

  return NextResponse.json(
    { ok: failed.length === 0, tz, hour, date, ran },
    { status: failed.length ? 500 : 200 },
  );
}

export async function GET(req: Request) {
  return run(req);
}
export async function POST(req: Request) {
  return run(req);
}
