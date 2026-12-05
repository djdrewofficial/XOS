import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { requireApiUser } from "@/lib/apiAuth";
import { accessAtLeast, moduleForPath } from "@/lib/permissions";

export type SearchResult = {
  type: string;
  label: string;
  sublabel?: string;
  href: string;
};

/* Static page/settings index so "payment", "staff", "statuses" etc. find screens, not just records. */
const PAGES: { label: string; href: string; keywords: string }[] = [
  { label: "Dashboard", href: "/", keywords: "home overview" },
  { label: "Events", href: "/events", keywords: "event list calendar" },
  { label: "Add Event", href: "/events/new", keywords: "new event create booking" },
  { label: "Clients", href: "/clients", keywords: "customers contacts" },
  { label: "Documents", href: "/documents", keywords: "contracts quotes invoices templates esign agreement" },
  { label: "Venues", href: "/venues", keywords: "locations halls" },
  { label: "Vendors", href: "/vendors", keywords: "photographers video planners" },
  { label: "Packages", href: "/packages", keywords: "pricing services" },
  { label: "Equipment", href: "/equipment", keywords: "gear inventory systems" },
  { label: "Who's Working", href: "/staff", keywords: "staff hr schedule assignments working" },
  { label: "Employees", href: "/staff/employees", keywords: "staff djs team hr" },
  { label: "Time Off", href: "/staff/time-off", keywords: "pto vacation request approve hr staff" },
  { label: "Time Clock", href: "/time-clock", keywords: "punches clock in out timesheet hourly gps payroll staff" },
  { label: "Time Clock Settings", href: "/settings/time-clock", keywords: "time clock rules geofence rounding overtime settings" },
  { label: "Payments", href: "/payments", keywords: "money received income" },
  { label: "General Settings", href: "/settings/general", keywords: "application settings" },
  { label: "Booking Helpers", href: "/settings/helpers", keywords: "automation buttons workflow settings" },
  { label: "Dashboard Layout", href: "/settings/dashboard", keywords: "settings widgets" },
  { label: "Event List Settings", href: "/events?settings=1", keywords: "columns sort appearance settings" },
  { label: "Event Statuses", href: "/settings/statuses", keywords: "status colors booked lead settings" },
  { label: "Staff Settings", href: "/staff/settings", keywords: "employee permissions payroll time off notifications settings hr" },
  { label: "Payment Settings", href: "/settings/payment-settings", keywords: "payment methods reasons settings" },
  { label: "Expenses Settings", href: "/settings/expenses", keywords: "expense categories settings" },
  { label: "Custom Fields", href: "/settings/custom-fields", keywords: "fields settings" },
  { label: "Email Settings", href: "/settings/email", keywords: "templates mailgun sender identity settings" },
  { label: "Inquiry Sources", href: "/settings/sources", keywords: "lead sources settings" },
];

export async function GET(request: Request) {
  const supabase = await createClient();
  // /api/* skips the middleware RBAC gate. Search spans several modules, so we
  // require a signed-in user and then include each result category ONLY if the
  // user can view that module — otherwise low-privilege staff could read
  // clients, employees, etc. they aren't allowed to see.
  const me = await requireApiUser(supabase);
  if (me instanceof NextResponse) return me;
  // TopBar hides search for field staff — refuse the API the same way.
  if (me.fieldStaff) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const canView = (m: string | null) => !!m && accessAtLeast(me.can[m] ?? "none", "view");

  const { searchParams } = new URL(request.url);
  const q = (searchParams.get("q") ?? "").trim();
  if (q.length < 2) return NextResponse.json({ results: [] });

  const like = `%${q}%`;
  const lower = q.toLowerCase();

  // Match full names like "Laura Smith" across first_name + last_name (in either
  // order), plus the whole string against the other columns. PostgREST parses
  // the nested and(...) groups inside .or().
  const esc = (s: string) => s.replace(/[%,()]/g, "").trim();
  const parts = q.split(/\s+/).map(esc).filter(Boolean);
  const nameOr = (cols: string[]) => {
    const branches = cols.map((col) => `${col}.ilike.%${esc(q)}%`);
    if (parts.length >= 2) {
      const a = parts[0];
      const b = parts.slice(1).join(" ");
      branches.push(`and(first_name.ilike.%${a}%,last_name.ilike.%${b}%)`);
      branches.push(`and(first_name.ilike.%${b}%,last_name.ilike.%${a}%)`);
    }
    return branches.join(",");
  };

  // "#500044" / "500044" → that XOS event number; also the old DJEP event # (464389)
  const num = q.replace(/^#/, "").trim();
  const eventOr = /^\d{1,12}$/.test(num)
    ? `event_number.eq.${num},legacy_djep_id.eq.${num},name.ilike.%${esc(q)}%`
    : `name.ilike.%${esc(q)}%`;

  const pageHits: SearchResult[] = PAGES.filter(
    (p) => p.label.toLowerCase().includes(lower) || p.keywords.includes(lower)
  )
    // Only surface screens the user can actually open.
    .filter((p) => canView(moduleForPath(p.href.split("?")[0])))
    .slice(0, 5)
    .map((p) => ({ type: "Page", label: p.label, href: p.href }));

  // Run a category's query ONLY if the caller can view that module. Skipping
  // (rather than fetching-then-discarding) means an employee with clients=none
  // never pulls client emails/phones — or the staff roster, venues, vendors —
  // into the server at all. This is the RBAC gate: /api/* bypasses middleware,
  // and these tables aren't RLS-scoped per role.
  const gated = <T>(allowed: boolean, run: () => PromiseLike<{ data: T[] | null }>) =>
    allowed ? run() : Promise.resolve({ data: [] as T[] });

  const [clients, events, venues, vendors, employees, packages] = await Promise.all([
    gated(canView("clients"), () =>
      supabase
        .from("clients")
        .select("id, first_name, last_name, email, cell_phone")
        .or(nameOr(["first_name", "last_name", "email", "cell_phone"]))
        .limit(5)),
    gated(canView("events"), () =>
      supabase
        .from("events")
        .select("id, name, event_date, event_number, status:event_statuses(name)")
        .is("archived_at", null)
        .or(eventOr)
        .order("event_date", { ascending: false })
        .limit(5)),
    gated(canView("venues"), () =>
      supabase.from("venues").select("id, name, city").ilike("name", like).limit(4)),
    gated(canView("vendors"), () =>
      supabase.from("vendors").select("id, company_name, category").ilike("company_name", like).limit(4)),
    gated(canView("employees"), () =>
      supabase
        .from("employees")
        .select("id, first_name, last_name, permission_tier")
        .or(nameOr(["first_name", "last_name"]))
        .limit(4)),
    gated(canView("packages"), () =>
      supabase.from("packages").select("id, name").ilike("name", like).limit(4)),
  ]);

  const results: SearchResult[] = [
    ...pageHits,
    ...(clients.data ?? []).map((c) => ({
      type: "Client",
      label: `${c.first_name} ${c.last_name ?? ""}`.trim(),
      sublabel: c.email ?? c.cell_phone ?? undefined,
      href: `/clients/${c.id}`,
    })),
    ...(events.data ?? []).map((e) => ({
      type: "Event",
      label: e.name || "(unnamed event)",
      sublabel: [e.event_number ? `#${e.event_number}` : null, e.event_date, (e.status as unknown as { name: string } | null)?.name]
        .filter(Boolean)
        .join(" · "),
      href: `/events/${e.id}`,
    })),
    ...(venues.data ?? []).map((v) => ({
      type: "Venue",
      label: v.name,
      sublabel: v.city ?? undefined,
      href: `/venues/${v.id}`,
    })),
    ...(vendors.data ?? []).map((v) => ({
      type: "Vendor",
      label: v.company_name,
      sublabel: v.category ?? undefined,
      href: `/vendors/${v.id}`,
    })),
    ...(employees.data ?? []).map((e) => ({
      type: "Employee",
      label: `${e.first_name} ${e.last_name ?? ""}`.trim(),
      sublabel: e.permission_tier?.replace("_", " "),
      href: `/staff/employees/${e.id}`,
    })),
    ...(packages.data ?? []).map((p) => ({
      type: "Package",
      label: p.name,
      href: `/packages/${p.id}`,
    })),
  ];

  return NextResponse.json({ results: results.slice(0, 25) });
}
