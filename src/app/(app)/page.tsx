import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getMe } from "@/lib/auth";
import {
  DEFAULT_LAYOUTS,
  sanitizeLayout,
  type LayoutItem,
  type Role,
} from "@/lib/dashboardWidgets";
import {
  StatCards,
  MonthCalendar,
  UpcomingEvents,
  RecentPayments,
  RecentNotifications,
  QuickActions,
  MyUpcomingEvents,
} from "@/components/dashboard/widgets";
import StaffHomeView from "@/components/StaffHomeView";
import { loadStaffHome } from "@/lib/staffHomeLoader";
import { logTimings, markMs } from "@/lib/serverTiming";

export const dynamic = "force-dynamic";

function WidgetFallback({ label }: { label: string }) {
  return (
    <div className="card animate-pulse p-6" aria-busy="true" aria-label={`Loading ${label}`}>
      <div className="mb-3 h-3 w-28 rounded bg-zinc-200 dark:bg-white/10" />
      <div className="space-y-2">
        <div className="h-3 w-full rounded bg-zinc-100 dark:bg-white/[0.06]" />
        <div className="h-3 w-4/5 rounded bg-zinc-100 dark:bg-white/[0.06]" />
        <div className="h-3 w-3/5 rounded bg-zinc-100 dark:bg-white/[0.06]" />
      </div>
    </div>
  );
}

export default async function Dashboard({
  searchParams,
}: {
  searchParams: Promise<{ m?: string }>;
}) {
  const t0 = performance.now();
  const { m } = await searchParams;
  const supabase = await createClient();

  // Same identity the layout already resolved (React cache). Fall back to the
  // owner layout only when there is no staff row at all, matching the previous
  // page behavior so a lookup miss doesn't swap Drew onto the employee widgets.
  const me = await getMe(supabase);
  const tMe = performance.now();

  // Field staff get a phone-first staff home instead of the office widget dashboard.
  if (me?.fieldStaff) {
    const data = await loadStaffHome(supabase, me);
    logTimings("dashboard-timing", { me: markMs(t0, tMe), staffHome: markMs(tMe), total: markMs(t0) });
    return <StaffHomeView data={data} />;
  }

  // No invented owner role on a miss — layout already required staff access.
  if (!me || me.accountType !== "staff") redirect("/no-access");
  const role = me.role as Role;

  const { data: layoutRow } = await supabase
    .from("dashboard_layouts")
    .select("widgets")
    .eq("role", role)
    .maybeSingle();
  const tLayout = performance.now();

  let layout: LayoutItem[] = sanitizeLayout(layoutRow?.widgets);
  if (layout.length === 0) layout = DEFAULT_LAYOUTS[role];

  // App Router pages cannot set Server-Timing response headers; log marks so
  // Netlify function logs show where identity/layout time went. Widget work
  // streams independently via Suspense.
  logTimings("dashboard-timing", {
    me: markMs(t0, tMe),
    layout: markMs(tMe, tLayout),
    totalShell: markMs(t0, tLayout),
  });

  function renderWidget(id: string) {
    switch (id) {
      case "stat_cards":
        return <StatCards />;
      case "calendar":
        return <MonthCalendar m={m} />;
      case "upcoming_events":
        return <UpcomingEvents />;
      case "recent_payments":
        return <RecentPayments />;
      case "recent_notifications":
        return <RecentNotifications />;
      case "quick_actions":
        return <QuickActions fieldStaff={!!me?.fieldStaff} />;
      case "my_upcoming_events":
        return <MyUpcomingEvents />;
      default:
        return null;
    }
  }

  const labels: Record<string, string> = {
    stat_cards: "stats",
    calendar: "calendar",
    upcoming_events: "upcoming events",
    recent_payments: "recent payments",
    recent_notifications: "notifications",
    quick_actions: "quick actions",
    my_upcoming_events: "my events",
  };

  return (
    <div>
      <div className="mb-5 flex items-center justify-between">
        <h1 className="page-title mb-0">Dashboard</h1>
        <Link href="/settings/dashboard" className="text-xs font-semibold text-zinc-400 hover:text-brand dark:hover:text-brand-lighter">
          ✦ Edit Layout
        </Link>
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        {layout.map((item) => (
          <div key={item.id} className={item.size === "full" ? "xl:col-span-2" : "min-w-0"}>
            <Suspense fallback={<WidgetFallback label={labels[item.id] ?? item.id} />}>
              {renderWidget(item.id)}
            </Suspense>
          </div>
        ))}
        {layout.length === 0 && (
          <p className="py-16 text-center text-sm text-zinc-500 xl:col-span-2">
            No widgets configured for your role — add some in{" "}
            <Link href="/settings/dashboard" className="font-semibold text-brand underline dark:text-brand-lighter">
              Dashboard Layout
            </Link>.
          </p>
        )}
      </div>
    </div>
  );
}
