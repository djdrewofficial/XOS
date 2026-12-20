"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import ThemeToggle from "@/components/ThemeToggle";
import { useMobileNav } from "@/components/MobileNav";
import { employeeHubNavItems, type EmployeeHubItem } from "@/lib/employeeHub";
import type { Access } from "@/lib/permissions";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import type { IconDefinition } from "@fortawesome/fontawesome-svg-core";
import {
  faGauge,
  faInbox,
  faCalendarDays,
  faUsers,
  faBuilding,
  faHandshake,
  faBoxOpen,
  faSliders,
  faUserGroup,
  faMoneyBillWave,
  faMoneyCheckDollar,
  faFileInvoiceDollar,
  faPercent,
  faChartLine,
  faGear,
  faBolt,
  faTableColumns,
  faListCheck,
  faCircleHalfStroke,
  faIdBadge,
  faClock,
  faFileSignature,
  faCreditCard,
  faRoute,
  faReceipt,
  faBell,
  faPenToSquare,
  faEnvelope,
  faBullseye,
  faTags,
  faLock,
  faKey,
  faRobot,
  faPowerOff,
  faMusic,
  faCamera,
  faSun,
  faComments,
  faHouse,
  faWallet,
  faMobileScreen,
} from "@fortawesome/free-solid-svg-icons";

type NavItem = { href: string; label: string; icon: IconDefinition; module: string };
type NavGroup = { group: string; icon: IconDefinition; module: string; items: NavItem[] };
type Entry = NavItem | NavGroup;
const isGroup = (e: Entry): e is NavGroup => "group" in e;

const SECTIONS: { heading: string; items: Entry[] }[] = [
  {
    heading: "Operations",
    items: [
      { href: "/", label: "Dashboard", icon: faGauge, module: "dashboard" },
      { href: "/inbox", label: "Inbox", icon: faInbox, module: "inbox" },
      { href: "/events", label: "Events", icon: faCalendarDays, module: "events" },
      { href: "/clients", label: "Clients", icon: faUsers, module: "clients" },
      { href: "/documents", label: "Documents", icon: faFileSignature, module: "documents" },
    ],
  },
  {
    heading: "Directory",
    items: [
      { href: "/venues", label: "Venues", icon: faBuilding, module: "venues" },
      { href: "/vendors", label: "Vendors", icon: faHandshake, module: "vendors" },
      { href: "/packages", label: "Packages", icon: faBoxOpen, module: "packages" },
      { href: "/equipment", label: "Equipment", icon: faSliders, module: "equipment" },
    ],
  },
  {
    heading: "Staff / HR",
    items: [
      { href: "/staff", label: "Who's Working", icon: faCalendarDays, module: "employees" },
      { href: "/staff/employees", label: "Employees", icon: faUserGroup, module: "employees" },
      { href: "/staff/time-off", label: "Time Off", icon: faSun, module: "employees" },
      { href: "/time-clock", label: "Time Clock", icon: faClock, module: "payroll" },
      { href: "/staff/settings", label: "Staff Settings", icon: faIdBadge, module: "settings" },
      { href: "/settings/time-clock", label: "Time Clock Rules", icon: faClock, module: "settings" },
    ],
  },
  {
    heading: "Money",
    items: [
      {
        group: "Payments",
        icon: faMoneyBillWave,
        module: "payments",
        items: [
          { href: "/payments", label: "Received", icon: faMoneyBillWave, module: "payments" },
          { href: "/payments/scheduled", label: "Scheduled", icon: faCalendarDays, module: "payments" },
          { href: "/payments/summary", label: "Income & Expense", icon: faMoneyCheckDollar, module: "payments" },
          { href: "/payments/monthly", label: "Monthly Breakdown", icon: faTableColumns, module: "payments" },
          { href: "/payments/outstanding", label: "Outstanding Balances", icon: faFileInvoiceDollar, module: "payments" },
          { href: "/payments/receivables", label: "Venue receivables", icon: faFileInvoiceDollar, module: "payments" },
        ],
      },
      { href: "/commissions", label: "Sales & Commissions", icon: faPercent, module: "commissions" },
      { href: "/payroll", label: "Payroll", icon: faMoneyCheckDollar, module: "payroll" },
      { href: "/payroll/receipts", label: "Staff Receipts", icon: faReceipt, module: "payroll" },
      { href: "/time-clock", label: "Time Clock", icon: faClock, module: "payroll" },
    ],
  },
  {
    heading: "Reports",
    items: [{ href: "/reports/leads", label: "Leads & Sales", icon: faChartLine, module: "reports" }],
  },
  {
    heading: "XOS Settings",
    items: [
      {
        group: "Company",
        icon: faGear,
        module: "settings",
        items: [
          { href: "/settings/general", label: "General", icon: faGear, module: "settings" },
          { href: "/settings/permissions", label: "Permissions", icon: faLock, module: "settings" },
          { href: "/settings/mcp", label: "Agent Access", icon: faKey, module: "settings" },
          { href: "/account/library", label: "Music Library Scanner", icon: faMusic, module: "settings" },
          { href: "/settings/time-clock", label: "Time Clock", icon: faClock, module: "settings" },
          { href: "/settings/work-types", label: "Work Types", icon: faSliders, module: "settings" },
          { href: "/settings/custom-fields", label: "Custom Fields", icon: faPenToSquare, module: "settings" },
          { href: "/settings/dashboard", label: "Dashboard Layout", icon: faTableColumns, module: "settings" },
          { href: "/settings/billing-partners", label: "Billing partners", icon: faHandshake, module: "settings" },
        ],
      },
      {
        group: "Events & Booking",
        icon: faCalendarDays,
        module: "settings",
        items: [
          { href: "/settings/statuses", label: "Event Statuses", icon: faCircleHalfStroke, module: "settings" },
          { href: "/events?settings=1", label: "Event List Settings", icon: faListCheck, module: "settings" },
          { href: "/settings/workflows", label: "Workflows", icon: faListCheck, module: "settings" },
          { href: "/settings/signing", label: "Event Type Workflows", icon: faListCheck, module: "settings" },
          { href: "/settings/journey", label: "Client Journey", icon: faRoute, module: "settings" },
          { href: "/settings/journeys", label: "Journey Types", icon: faRoute, module: "settings" },
          { href: "/settings/helpers", label: "Booking Helpers", icon: faBolt, module: "settings" },
          { href: "/settings/planner", label: "XOS Planner", icon: faMusic, module: "settings" },
          { href: "/settings/photobooth", label: "Photo Booth", icon: faCamera, module: "settings" },
        ],
      },
      {
        group: "Money",
        icon: faMoneyBillWave,
        module: "settings",
        items: [
          { href: "/settings/payment-settings", label: "Payment Settings", icon: faCreditCard, module: "settings" },
          { href: "/settings/payment-reminders", label: "Payment Reminders", icon: faBell, module: "settings" },
          { href: "/settings/expenses", label: "Expenses", icon: faReceipt, module: "settings" },
        ],
      },
      {
        group: "Comms & AI",
        icon: faRobot,
        module: "settings",
        items: [
          { href: "/settings/notifications", label: "Notifications", icon: faBell, module: "settings" },
          { href: "/settings/app-notifications", label: "App Notifications", icon: faBell, module: "settings" },
          { href: "/app-migration", label: "App Migration", icon: faMobileScreen, module: "settings" },
          { href: "/settings/briefings", label: "Daily Briefing", icon: faSun, module: "settings" },
          { href: "/settings/assistant", label: "AI", icon: faRobot, module: "settings" },
          { href: "/settings/fireflies", label: "Fireflies", icon: faComments, module: "settings" },
          { href: "/settings/email", label: "Email", icon: faEnvelope, module: "settings" },
          { href: "/settings/merge-tags", label: "Merge Tags", icon: faTags, module: "settings" },
          { href: "/settings/sources", label: "Inquiry Sources", icon: faBullseye, module: "settings" },
        ],
      },
    ],
  },
];

const HUB_ICONS: Record<EmployeeHubItem["icon"], IconDefinition> = {
  home: faHouse,
  events: faCalendarDays,
  hours: faClock,
  pay: faWallet,
  receipts: faReceipt,
  timeOff: faSun,
  account: faIdBadge,
  inbox: faInbox,
  equipment: faSliders,
};

/** A user can see a nav entry when they have at least "view" on its module. */
function canSee(can: Record<string, string> | undefined, module: string): boolean {
  if (!can) return true; // no map yet (e.g. pre-migration) → show everything
  const a = can[module];
  return a === "view" || a === "edit";
}

export default function Sidebar({
  can,
  fieldStaff = false,
}: {
  can?: Record<string, Access | string>;
  fieldStaff?: boolean;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { open, setOpen } = useMobileNav();

  async function signOut() {
    const supabase = createClient();
    await supabase.auth.signOut({ scope: "local" });
    router.push("/login");
    router.refresh();
  }

  function isActive(href: string) {
    if (href === "/") return pathname === "/";
    if (href === "/events") return pathname === "/events" || /^\/events\/(?!new)/.test(pathname);
    if (href === "/payments") return pathname === "/payments";
    if (href === "/staff") return pathname === "/staff";
    if (href === "/account") return pathname === "/account";
    return pathname === href || pathname.startsWith(`${href}/`);
  }

  function NavLink({
    href,
    label,
    icon,
    nested = false,
  }: {
    href: string;
    label: string;
    icon: IconDefinition;
    nested?: boolean;
  }) {
    const active = isActive(href);
    return (
      <Link
        href={href}
        onClick={() => setOpen(false)}
        className={`group flex items-center gap-2.5 rounded-lg py-2 text-sm font-medium transition-all ${nested ? "pl-9 pr-3" : "px-3"} ${
          active
            ? "bg-gradient-to-r from-brand to-brand-light/80 text-white shadow-lg shadow-brand/40"
            : "text-zinc-600 dark:text-zinc-400 hover:bg-black/[0.05] dark:hover:bg-white/[0.06] hover:text-zinc-900 dark:hover:text-white"
        }`}
      >
        <span
          className={`w-4 text-center text-xs ${
            active ? "text-white" : "text-zinc-400 dark:text-zinc-600 group-hover:text-brand dark:group-hover:text-brand-lighter"
          }`}
        >
          <FontAwesomeIcon icon={icon} fixedWidth />
        </span>
        {label}
      </Link>
    );
  }

  function NavGroupBlock({ group }: { group: NavGroup }) {
    const hasActiveChild = group.items.some((i) => isActive(i.href));
    const [groupOpen, setGroupOpen] = useState(hasActiveChild);
    return (
      <div>
        <button
          type="button"
          onClick={() => setGroupOpen((o) => !o)}
          className="group flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-zinc-600 transition-all hover:bg-black/[0.05] hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-white"
        >
          <span className="w-4 text-center text-xs text-zinc-400 group-hover:text-brand dark:text-zinc-600 dark:group-hover:text-brand-lighter">
            <FontAwesomeIcon icon={group.icon} fixedWidth />
          </span>
          {group.group}
          <span className={`ml-auto text-[10px] text-zinc-400 transition-transform ${groupOpen ? "rotate-90" : ""}`}>▶</span>
        </button>
        {groupOpen && (
          <div className="mt-0.5 space-y-0.5">
            {group.items.map((item) => (
              <NavLink key={item.href} href={item.href} label={item.label} icon={item.icon} nested />
            ))}
          </div>
        )}
      </div>
    );
  }

  const hubItems = fieldStaff
    ? employeeHubNavItems(can as Record<string, Access> | undefined)
    : null;

  return (
    <>
      {open && (
        <div
          onClick={() => setOpen(false)}
          className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm md:hidden"
          aria-hidden
        />
      )}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex h-screen w-64 shrink-0 flex-col border-r border-zinc-200 bg-white backdrop-blur-xl transition-transform duration-200 dark:border-white/[0.06] dark:bg-zinc-950 md:sticky md:top-0 md:z-auto md:w-60 md:translate-x-0 md:bg-white/75 md:dark:bg-black/40 ${
          open ? "translate-x-0 shadow-2xl" : "-translate-x-full md:shadow-none"
        }`}
      >
      <div className="px-5 pt-6 pb-4">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo-light.png" alt="Xpress Entertainment" className="block w-40 dark:hidden" />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo-dark.png" alt="Xpress Entertainment" className="hidden w-40 dark:block" />
        <div className="mt-2 text-[10px] font-bold uppercase tracking-[0.3em] text-zinc-400 dark:text-zinc-600">
          {fieldStaff ? "XOS · Staff" : "XOS · Beta"}
        </div>
      </div>

      <nav className="flex-1 space-y-5 overflow-y-auto px-3 pb-4">
        {hubItems ? (
          <div>
            <div className="mb-1.5 px-3 text-[10px] font-bold uppercase tracking-[0.22em] text-zinc-400 dark:text-zinc-600">
              Employee hub
            </div>
            <div className="space-y-0.5">
              {hubItems.map((item) => (
                <NavLink
                  key={item.href}
                  href={item.href}
                  label={item.label}
                  icon={HUB_ICONS[item.icon]}
                />
              ))}
            </div>
          </div>
        ) : (
          SECTIONS.map((section) => {
            const visible = section.items
              .map((entry) =>
                isGroup(entry)
                  ? { ...entry, items: entry.items.filter((i) => canSee(can, i.module)) }
                  : entry
              )
              .filter((entry) =>
                isGroup(entry)
                  ? canSee(can, entry.module) && entry.items.length > 0
                  : canSee(can, entry.module)
              );
            if (visible.length === 0) return null;
            return (
              <div key={section.heading}>
                <div className="mb-1.5 px-3 text-[10px] font-bold uppercase tracking-[0.22em] text-zinc-400 dark:text-zinc-600">
                  {section.heading}
                </div>
                <div className="space-y-0.5">
                  {visible.map((entry) =>
                    isGroup(entry) ? (
                      <NavGroupBlock key={entry.group} group={entry} />
                    ) : (
                      <NavLink key={entry.href} href={entry.href} label={entry.label} icon={entry.icon} />
                    )
                  )}
                </div>
              </div>
            );
          })
        )}
      </nav>

      <div className="border-t border-zinc-200 dark:border-white/[0.06] p-3">
        <ThemeToggle />
        {!fieldStaff && (
          <Link
            href="/account"
            className="block w-full rounded-lg px-3 py-2 text-left text-sm font-medium text-zinc-500 transition-colors hover:bg-black/[0.05] dark:hover:bg-white/[0.06] hover:text-zinc-900 dark:hover:text-white"
          >
            <FontAwesomeIcon icon={faIdBadge} className="mr-2 text-xs" />
            My Account
          </Link>
        )}
        <button
          onClick={signOut}
          className="w-full rounded-lg px-3 py-2 text-left text-sm font-medium text-zinc-500 transition-colors hover:bg-black/[0.05] dark:hover:bg-white/[0.06] hover:text-zinc-900 dark:hover:text-white"
        >
          <FontAwesomeIcon icon={faPowerOff} className="mr-2 text-xs" />
          Sign Out
        </button>
      </div>
      </aside>
    </>
  );
}
