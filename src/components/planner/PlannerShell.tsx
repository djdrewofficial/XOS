"use client";

import { useState } from "react";
import Link from "next/link";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faHouse,
  faSliders,
  faMusic,
  faClipboardCheck,
  faHeart,
  faCamera,
  faBriefcase,
  faUsers,
  faArrowLeft,
  faBars,
  faXmark,
} from "@fortawesome/free-solid-svg-icons";
import type { PlannerView } from "@/components/planner/plannerModel";
import { daysUntil, formatEventShort, overallProgress, pct } from "@/components/planner/plannerModel";
import type { EventPlanning } from "@/lib/planning";
import SignOutButton from "@/components/SignOutButton";
import ThemeToggleIcon from "@/components/planner/ThemeToggleIcon";

type Badge = { text: string; red?: boolean } | null;

export type ShellBadges = {
  timeline: Badge;
  music: Badge;
  questions: Badge;
  photobooth: Badge;
  vendors: Badge;
  people: Badge;
};

type NavProps = {
  eventName: string;
  meta: string;
  days: number | null;
  progress: number;
  view: PlannerView;
  onView: (v: PlannerView) => void;
  role: "staff" | "host" | "guest";
  eventId: string;
  badges: ShellBadges;
  leadDjName: string | null;
  mobile?: boolean;
  onClose?: () => void;
};

function RoleBadge({ role }: { role: "staff" | "host" | "guest" }) {
  const map = {
    staff: { label: "Staff preview", cls: "bg-[var(--xpl-surface-2)] text-[var(--xpl-purple)]" },
    host: { label: "Host", cls: "bg-[var(--xpl-surface-2)] text-[var(--xpl-purple)]" },
    guest: { label: "Guest", cls: "bg-amber-100 text-amber-800" },
  } as const;
  const m = map[role];
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-bold ${m.cls}`}>{m.label}</span>
  );
}

function SidebarNav({
  eventName,
  meta,
  days,
  progress,
  view,
  onView,
  role,
  eventId,
  badges,
  leadDjName,
  mobile,
  onClose,
}: NavProps) {
  const isGuest = role === "guest";

  const primary: { id: PlannerView; label: string; icon: typeof faHouse; badge?: Badge; guest?: boolean }[] = [
    { id: "overview", label: "Overview", icon: faHouse, guest: false },
    { id: "timeline", label: "Timeline", icon: faSliders, badge: badges.timeline, guest: true },
    { id: "music", label: "Music", icon: faMusic, badge: badges.music, guest: true },
    { id: "questions", label: "Questions", icon: faClipboardCheck, badge: badges.questions, guest: true },
    { id: "account", label: "My Event", icon: faHeart, guest: false },
  ];

  const secondary: { id: PlannerView; label: string; icon: typeof faCamera; badge?: Badge }[] = [
    { id: "photobooth", label: "Photo Booth", icon: faCamera, badge: badges.photobooth },
    { id: "vendors", label: "Vendor Team", icon: faBriefcase, badge: badges.vendors },
    { id: "people", label: "People & Guests", icon: faUsers, badge: badges.people },
  ];

  function go(v: PlannerView) {
    onView(v);
    onClose?.();
  }

  return (
    <>
      <div className="xpl-brand">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/xpress-logo.svg" alt="Xpress Entertainment" />
        <span className="xpl-brand-tag">Planner</span>
        {mobile && (
          <button type="button" className="xpl-util-icon ml-auto" onClick={onClose} aria-label="Close menu">
            <FontAwesomeIcon icon={faXmark} />
          </button>
        )}
      </div>

      <div className="xpl-event-mini">
        <div className="xpl-event-mini-name">{eventName}</div>
        {meta && <div className="xpl-event-mini-meta">{meta}</div>}
        <div className="xpl-event-mini-row">
          <span className="xpl-event-mini-days">
            {days == null ? (
              "Date TBA"
            ) : days < 0 ? (
              <>Event day passed</>
            ) : days === 0 ? (
              <>
                Today <em>is the day</em>
              </>
            ) : (
              <>
                {days} <em>days to go</em>
              </>
            )}
          </span>
          <span className="xpl-event-mini-pct">{progress}%</span>
        </div>
        <div className="xpl-mini-bar">
          <span style={{ width: `${pct(progress, 100)}%` }} />
        </div>
      </div>

      <div className="xpl-nav-label">Your Wedding</div>
      <nav className="xpl-nav-list">
        {primary
          .filter((item) => !isGuest || item.guest || item.id === "overview")
          .map((item) => (
            <button
              key={item.id}
              type="button"
              className={`xpl-nav-item${view === item.id ? " is-active" : ""}`}
              onClick={() => go(item.id)}
            >
              <FontAwesomeIcon icon={item.icon} className="xpl-nav-ico" />
              {item.label}
              {item.badge?.text ? (
                <span className={`xpl-nav-badge${item.badge.red ? " is-red" : ""}`}>{item.badge.text}</span>
              ) : null}
            </button>
          ))}
      </nav>

      {!isGuest && (
        <>
          <div className="xpl-nav-divider" />
          <div className="xpl-nav-label">Details &amp; Extras</div>
          <nav className="xpl-nav-list">
            {secondary.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`xpl-nav-item${view === item.id ? " is-active" : ""}`}
                onClick={() => go(item.id)}
              >
                <FontAwesomeIcon icon={item.icon} className="xpl-nav-ico" />
                {item.label}
                {item.badge?.text ? (
                  <span className={`xpl-nav-badge${item.badge.red ? " is-red" : ""}`}>{item.badge.text}</span>
                ) : null}
              </button>
            ))}
            {role === "staff" && (
              <button
                type="button"
                className={`xpl-nav-item${view === "activity" ? " is-active" : ""}`}
                onClick={() => go("activity")}
              >
                <FontAwesomeIcon icon={faSliders} className="xpl-nav-ico" />
                Activity
              </button>
            )}
          </nav>
        </>
      )}

      <div className="xpl-sidebar-bottom">
        {(leadDjName || role === "staff") && (
          <div className="xpl-concierge">
            <div className="xpl-concierge-title">
              <span className="xpl-concierge-dot" /> Your Xpress Team
            </div>
            <div className="xpl-concierge-sub">
              {leadDjName ? (
                <>
                  Lead DJ: {leadDjName}
                  <br />
                  Need a hand? Message us anytime.
                </>
              ) : (
                <>Your Xpress team is here for you.</>
              )}
            </div>
          </div>
        )}

        <div className="xpl-sidebar-utils">
          {role === "staff" ? (
            <Link href={`/events/${eventId}`} className="xpl-util-link">
              <span className="xpl-util-icon">
                <FontAwesomeIcon icon={faArrowLeft} />
              </span>
              Back to event
            </Link>
          ) : (
            <span className="xpl-util-link">
              <span className="xpl-util-icon">
                <FontAwesomeIcon icon={faHeart} />
              </span>
              {role === "host" ? "Host" : "Guest"}
            </span>
          )}
          {role !== "staff" && (
            <SignOutButton className="xpl-util-link !border-0 !bg-transparent !px-0 !py-0 !shadow-none hover:!bg-transparent" />
          )}
        </div>
      </div>
    </>
  );
}

export default function PlannerShell({
  eventName,
  eventDate,
  venueLabel,
  leadDjName,
  planning,
  view,
  onView,
  role,
  eventId,
  badges,
  children,
}: {
  eventName: string;
  eventDate: string | null;
  venueLabel: string | null;
  leadDjName: string | null;
  planning: EventPlanning;
  view: PlannerView;
  onView: (v: PlannerView) => void;
  role: "staff" | "host" | "guest";
  eventId: string;
  badges: ShellBadges;
  children: React.ReactNode;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const progress = overallProgress(planning);
  const days = daysUntil(eventDate);
  const dateShort = formatEventShort(eventDate);
  const meta = [dateShort, venueLabel].filter(Boolean).join(" · ");

  const navProps: NavProps = {
    eventName,
    meta,
    days,
    progress,
    view,
    onView,
    role,
    eventId,
    badges,
    leadDjName,
  };

  return (
    <div className="xpl">
      <div className="xpl-mobile-bar">
        <button type="button" className="xpl-util-icon" onClick={() => setDrawerOpen(true)} aria-label="Open menu">
          <FontAwesomeIcon icon={faBars} />
        </button>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/xpress-logo.svg" alt="Xpress" />
        <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#dbaae1]">Planner</span>
      </div>

      {drawerOpen && <div className="xpl-backdrop" onClick={() => setDrawerOpen(false)} />}
      <aside className={`xpl-sidebar xpl-drawer${drawerOpen ? " is-open" : ""}`} aria-hidden={!drawerOpen}>
        <SidebarNav {...navProps} mobile onClose={() => setDrawerOpen(false)} />
      </aside>

      <div className="xpl-app">
        <aside className="xpl-sidebar xpl-sidebar-desktop">
          <SidebarNav {...navProps} />
        </aside>
        <div className="xpl-main">
          <div className="xpl-chrome-bar">
            {role === "staff" ? (
              <Link href={`/events/${eventId}`} className="xpl-chrome-back">
                <FontAwesomeIcon icon={faArrowLeft} />
                Back to event
              </Link>
            ) : (
              <span />
            )}
            <div className="xpl-chrome-actions">
              <RoleBadge role={role} />
              <ThemeToggleIcon />
              {role !== "staff" && (
                <SignOutButton className="xpl-btn-soft !py-1.5 !text-[11px]" />
              )}
            </div>
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}
