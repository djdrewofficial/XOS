import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { requireModule } from "@/lib/auth";
import AppNotifManualSend from "@/components/AppNotifManualSend";

export const dynamic = "force-dynamic";

export default async function AppNotifManualSendPage() {
  await requireModule("settings", "edit", { mode: "redirect" });
  const supabase = await createClient();

  const [{ data: screens, error }, { data: events }, { data: statuses }] = await Promise.all([
    supabase.from("app_notification_screens").select("id, name").eq("is_active", true).order("name"),
    supabase
      .from("events")
      .select("id, name, event_date")
      .is("archived_at", null)
      .order("event_date", { ascending: false })
      .limit(80),
    supabase.from("event_statuses").select("id, name").eq("is_active", true).order("sort_order"),
  ]);

  if (error && /does not exist|schema cache|Could not find/i.test(error.message)) {
    return (
      <div className="max-w-3xl">
        <h1 className="page-title mb-2">Send notification</h1>
        <p className="text-sm text-amber-800">
          Apply migrations <code className="font-mono">00242_app_push_notifications.sql</code> and{" "}
          <code className="font-mono">00254_app_notification_manual_send.sql</code> first.
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <Link href="/settings/app-notifications" className="text-xs font-semibold text-zinc-500 hover:underline">
          ← App Notifications
        </Link>
        <h1 className="page-title mt-1">Send notification</h1>
        <p className="text-sm text-zinc-500">
          Compose a couple-app push / in-app popup for any audience — all token holders, selected events, individuals, or
          a test to your own devices. Preview the recipient count, then type the confirm phrase before sending.
        </p>
      </div>

      <AppNotifManualSend
        screens={(screens ?? []).map((s) => ({ id: s.id, name: s.name }))}
        events={(events ?? []).map((e) => ({ id: e.id, name: e.name, event_date: e.event_date }))}
        statuses={(statuses ?? []).map((s) => ({ id: s.id, name: s.name }))}
      />
    </div>
  );
}
