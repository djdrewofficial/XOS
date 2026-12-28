import Link from "next/link";
import AddEventModal from "@/components/AddEventModal";
import { createClient } from "@/lib/supabase/server";
import { getMe } from "@/lib/auth";
import { money, type XEvent } from "@/lib/types";
import MonthCalendarClient from "@/components/dashboard/MonthCalendarClient";
import { loadMonthCalendarPayload } from "@/lib/dashboardCalendar";
import StaffCheckIn from "@/components/StaffCheckIn";
import { resolveEventSource } from "@/lib/eventSource";

/* Dashboard widgets — each is a self-contained async server component that
   fetches its own data. Registered in src/lib/dashboardWidgets.ts; placed
   per-role via Application → Dashboard Layout. */

function pad(n: number) {
  return n.toString().padStart(2, "0");
}

/** Field staff read the money-free views (assigned events only — migration
    00217); office tiers read xos_staff_events (00269) with deploy fallback. */
async function viewerSource(supabase: Awaited<ReturnType<typeof createClient>>) {
  const me = await getMe(supabase);
  return resolveEventSource(supabase, !!me?.fieldStaff);
}

function todayStr() {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/* ---------------- Monthly Stats ---------------- */
export async function StatCards() {
  const supabase = await createClient();
  const src = await viewerSource(supabase);
  const now = new Date();
  const monthStart = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`;
  const monthEnd = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
    new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
  )}`;

  // Count by the real business dates (same as Reports → Leads), not when the row
  // was created in XOS — imported history would otherwise all land "this month".
  // Inquiry = initial contact date (fallback: created); booking = contract signed
  // date (fallback: booked date).
  const [{ data: statuses }, { data: createdThisMonth }, { data: bookedThisMonth }] = await Promise.all([
    supabase.from("event_statuses").select("id, is_leads_group, is_lost_sale_group, is_booked_group"),
    supabase
      .from(src.events)
      .select("id, status_id")
      .or(
        `and(initial_contact_date.gte.${monthStart},initial_contact_date.lte.${monthEnd}),` +
          `and(initial_contact_date.is.null,created_at.gte.${monthStart}T00:00:00,created_at.lte.${monthEnd}T23:59:59)`
      ),
    supabase
      .from(src.events)
      .select("id, status_id")
      .or(
        `and(contract_signed_date.gte.${monthStart},contract_signed_date.lte.${monthEnd}),` +
          `and(contract_signed_date.is.null,booked_date.gte.${monthStart},booked_date.lte.${monthEnd})`
      ),
  ]);

  const leadIds = new Set((statuses ?? []).filter((s) => s.is_leads_group).map((s) => s.id));
  const lostIds = new Set((statuses ?? []).filter((s) => s.is_lost_sale_group).map((s) => s.id));
  const bookedIds = new Set((statuses ?? []).filter((s) => s.is_booked_group).map((s) => s.id));

  const leads = (createdThisMonth ?? []).filter((e) => e.status_id && leadIds.has(e.status_id)).length;
  const lost = (createdThisMonth ?? []).filter((e) => e.status_id && lostIds.has(e.status_id)).length;
  const booked = (bookedThisMonth ?? []).filter((e) => e.status_id && bookedIds.has(e.status_id)).length;

  const cards = [
    { label: "Leads This Month", value: leads, glow: "from-blue-500/25", accent: "text-blue-700 dark:text-blue-300" },
    { label: "Lost Sales This Month", value: lost, glow: "from-red-500/25", accent: "text-red-700 dark:text-red-300" },
    { label: "Booked This Month", value: booked, glow: "from-emerald-500/25", accent: "text-emerald-700 dark:text-emerald-300" },
    { label: "Inquiries This Month", value: (createdThisMonth ?? []).length, glow: "from-brand-light/25", accent: "text-brand dark:text-brand-lighter" },
  ];

  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      {cards.map((c) => (
        <div key={c.label} className={`card bg-gradient-to-br ${c.glow} to-transparent p-4`}>
          <div className={`text-3xl font-black ${c.accent}`}>{c.value}</div>
          <div className="mt-1 text-[10px] font-bold uppercase tracking-[0.14em] text-zinc-500">{c.label}</div>
        </div>
      ))}
    </div>
  );
}

/* ---------------- Month Calendar ---------------- */
export async function MonthCalendar({ m }: { m?: string }) {
  const supabase = await createClient();
  const src = await viewerSource(supabase);
  const initial = await loadMonthCalendarPayload(supabase, m, src);
  return <MonthCalendarClient initial={initial} />;
}

/* ---------------- Upcoming Events ---------------- */
export async function UpcomingEvents() {
  const supabase = await createClient();
  const src = await viewerSource(supabase);
  const { data: upcoming } = await supabase
    .from(src.events)
    .select(`*, client:clients(first_name, last_name), status:event_statuses(name, color, text_color), venue:${src.venues}(name)`)
    .is("archived_at", null)
    .gte("event_date", todayStr())
    .order("event_date", { ascending: true })
    .limit(8);

  return (
    <div>
      <h2 className="card-title">Upcoming Events</h2>
      <div className="card overflow-hidden">
        <table className="w-full text-sm">
          <thead className="table-head">
            <tr>
              <th className="px-4 py-2">Date</th>
              <th className="px-4 py-2">Event</th>
              <th className="px-4 py-2">Status</th>
              <th className="px-4 py-2">Venue</th>
            </tr>
          </thead>
          <tbody>
            {((upcoming ?? []) as unknown as XEvent[]).map((e) => (
              <tr key={e.id} className="row hover:bg-black/[0.03] dark:hover:bg-white/[0.04]">
                <td className="px-4 py-2 whitespace-nowrap">{e.event_date}</td>
                <td className="px-4 py-2">
                  <Link href={`/events/${e.id}`} className="font-medium text-brand dark:text-brand-lighter hover:underline">
                    {e.name || "(unnamed)"}
                  </Link>
                </td>
                <td className="px-4 py-2">
                  {e.status && (
                    <span className="chip" style={{ backgroundColor: e.status.color, color: e.status.text_color }}>
                      {e.status.name}
                    </span>
                  )}
                </td>
                <td className="px-4 py-2">{e.venue?.name ?? "—"}</td>
              </tr>
            ))}
            {(upcoming ?? []).length === 0 && (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-zinc-500">No upcoming events.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ---------------- Recent Payments ---------------- */
export async function RecentPayments() {
  const supabase = await createClient();
  // money widget: never for field staff, whatever the saved layout says
  if ((await viewerSource(supabase)).fieldStaff) return null;
  const { data: recentPayments } = await supabase
    .from("payments")
    .select("*, event:events(id, name)")
    .eq("status", "approved")
    .is("deleted_at", null)
    .order("paid_at", { ascending: false })
    .limit(6);

  return (
    <div>
      <h2 className="card-title">Recent Payments</h2>
      <div className="card p-4">
        {(recentPayments ?? []).length === 0 && (
          <p className="py-3 text-center text-sm text-zinc-500">No payments recorded.</p>
        )}
        <ul className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
          {(recentPayments ?? []).map((p) => (
            <li key={p.id} className="flex items-center justify-between py-2 text-sm">
              <span className="text-zinc-600 dark:text-zinc-400">
                {new Date(p.paid_at).toLocaleDateString()} ·{" "}
                {(p.event as { name?: string } | null)?.name ?? "Unassigned"}
              </span>
              <span className="font-semibold text-emerald-600 dark:text-emerald-400">{money(p.amount)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/* ---------------- Notifications ---------------- */
export async function RecentNotifications() {
  const supabase = await createClient();
  const { data: notifications } = await supabase
    .from("notifications")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(6);

  return (
    <div>
      <h2 className="card-title">Notifications</h2>
      <div className="card p-4">
        {(notifications ?? []).length === 0 && (
          <p className="py-3 text-center text-sm text-zinc-500">You&apos;re all caught up.</p>
        )}
        <ul className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
          {(notifications ?? []).map((n) => (
            <li key={n.id} className="py-2 text-sm">
              <Link href={n.href ?? "/"} className={`block ${n.read_at ? "opacity-60" : ""}`}>
                <span className="font-medium text-zinc-800 dark:text-zinc-200">{n.title}</span>
                {n.body && <span className="block truncate text-xs text-zinc-500">{n.body}</span>}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/* ---------------- Quick Actions ---------------- */
export function QuickActions({ fieldStaff = false }: { fieldStaff?: boolean }) {
  if (fieldStaff) {
    return (
      <div>
        <h2 className="card-title">Quick Actions</h2>
        <div className="card grid grid-cols-2 gap-2 p-4 sm:grid-cols-3">
          <Link href="/events" className="btn-ghost justify-center py-3 text-sm">
            My Events
          </Link>
        </div>
      </div>
    );
  }
  const actions = [
    { href: "/events", label: "Events List" },
    { href: "/clients", label: "Clients" },
    { href: "/payments", label: "Payments" },
    { href: "/venues", label: "Venues" },
    { href: "/packages", label: "Packages" },
  ];
  return (
    <div>
      <h2 className="card-title">Quick Actions</h2>
      <div className="card grid grid-cols-2 gap-2 p-4 sm:grid-cols-3">
        <AddEventModal className="btn-ghost justify-center py-3 text-sm">+ Add Event</AddEventModal>
        {actions.map((a) => (
          <Link key={a.href} href={a.href} className="btn-ghost justify-center py-3 text-sm">
            {a.label}
          </Link>
        ))}
      </div>
    </div>
  );
}

/* ---------------- My Upcoming Events (assigned to signed-in employee) ---------------- */
export async function MyUpcomingEvents() {
  const supabase = await createClient();
  const me = await getMe(supabase);

  if (!me?.employeeId) {
    return (
      <div>
        <h2 className="card-title">My Upcoming Events</h2>
        <div className="card p-6 text-center text-sm text-zinc-500">
          Your login isn&apos;t linked to an employee profile yet.
        </div>
      </div>
    );
  }

  const src = await resolveEventSource(supabase, me.fieldStaff);
  const [{ data: assignments }, { data: staffFeat }, { data: clockSettings }] = await Promise.all([
    supabase
      .from(src.eventStaff)
      .select(`id, role, checked_in_at, checked_out_at, event:${src.events}(id, name, event_date, start_time, archived_at, status:event_statuses(name, color, text_color), venue:${src.venues}(name))`)
      .eq("employee_id", me.employeeId),
    supabase.from("staff_settings").select("feat_check_in_out").eq("id", true).maybeSingle(),
    supabase.from("time_clock_settings").select("enabled").eq("id", true).maybeSingle(),
  ]);

  const clockEnabled = staffFeat?.feat_check_in_out !== false && clockSettings?.enabled !== false;

  const today = todayStr();
  const upcoming = (assignments ?? [])
    .map((a) => ({ id: a.id, role: a.role, checked_in_at: a.checked_in_at as string | null, checked_out_at: a.checked_out_at as string | null, event: a.event as unknown as { id: string; name: string; event_date: string | null; archived_at: string | null; status: { name: string; color: string; text_color: string } | null; venue: { name: string } | null } | null }))
    .filter((a) => a.event?.event_date && a.event.event_date >= today && !a.event.archived_at)
    .sort((a, b) => (a.event!.event_date! < b.event!.event_date! ? -1 : 1))
    .slice(0, 8);

  const openByStaff = new Map<string, boolean>();
  if (upcoming.length) {
    const punchRes = await supabase
      .from("time_punches")
      .select("event_staff_id, punch_type, punched_at, deleted_at")
      .in("event_staff_id", upcoming.map((a) => a.id))
      .is("deleted_at", null)
      .order("punched_at");
    const by: Record<string, { punch_type: string; punched_at: string }[]> = {};
    for (const p of punchRes.error ? [] : punchRes.data ?? []) {
      const sid = p.event_staff_id as string;
      if (!by[sid]) by[sid] = [];
      by[sid].push({ punch_type: p.punch_type as string, punched_at: p.punched_at as string });
    }
    for (const [sid, rows] of Object.entries(by)) {
      let open = false;
      for (const r of rows) {
        if (r.punch_type === "in") open = true;
        else if (r.punch_type === "out") open = false;
      }
      openByStaff.set(sid, open);
    }
  }

  return (
    <div>
      <h2 className="card-title">My Upcoming Events</h2>
      <div className="card overflow-hidden">
        <table className="w-full text-sm">
          <thead className="table-head">
            <tr>
              <th className="px-4 py-2">Date</th>
              <th className="px-4 py-2">Event</th>
              <th className="px-4 py-2">My Role</th>
              <th className="px-4 py-2">Venue</th>
              <th className="px-4 py-2">Time Clock</th>
            </tr>
          </thead>
          <tbody>
            {upcoming.map((a) => (
              <tr key={a.event!.id} className="row hover:bg-black/[0.03] dark:hover:bg-white/[0.04]">
                <td className="px-4 py-2 whitespace-nowrap">{a.event!.event_date}</td>
                <td className="px-4 py-2">
                  <Link href={`/events/${a.event!.id}`} className="font-medium text-brand dark:text-brand-lighter hover:underline">
                    {a.event!.name || "(unnamed)"}
                  </Link>
                </td>
                <td className="px-4 py-2">{a.role}</td>
                <td className="px-4 py-2">{a.event!.venue?.name ?? "—"}</td>
                <td className="px-4 py-2">
                  <StaffCheckIn
                    eventStaffId={a.id}
                    checkedInAt={a.checked_in_at}
                    checkedOutAt={a.checked_out_at}
                    enabled={clockEnabled}
                    openPunch={openByStaff.get(a.id) === true}
                  />
                </td>
              </tr>
            ))}
            {upcoming.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-zinc-500">No upcoming assignments.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
