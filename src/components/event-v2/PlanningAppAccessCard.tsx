"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { copyAppJoinLink, resetAppJoinLink } from "@/app/(app)/events/appAccessActions";
import {
  disableEventDemoModeAction,
  enableEventDemoModeAction,
} from "@/app/(app)/events/demoModeActions";

export type PlanningMemberStatus = {
  clientId: string;
  name: string;
  role: string;
  status: "invited" | "signed_in";
  lastActiveAt: string | null;
};

export type MaskedJoinLink = {
  role: "host" | "guest";
  /** Host + last characters only. Never the full URL. */
  masked: string;
  expiresAt: string | null;
};

/**
 * Couple app access for the v2 Planning tab.
 * Full join URLs are fetched only when Copy is clicked and never rendered as text.
 */
export default function PlanningAppAccessCard({
  eventId,
  members,
  invites,
  maskedLinks,
  linksError = null,
  demoMode,
  canManage,
}: {
  eventId: string;
  members: PlanningMemberStatus[];
  invites: Array<{ id: string; name: string | null; role: string; status: "pending" | "expired" }>;
  maskedLinks: MaskedJoinLink[];
  linksError?: string | null;
  demoMode: boolean;
  canManage: boolean;
}) {
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirm, setConfirm] = useState<null | "reset-host" | "reset-guest" | "demo-on" | "demo-off">(null);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!menuOpen) return;
    function onDoc(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [menuOpen]);

  function copy(role: "host" | "guest") {
    setError(null);
    start(async () => {
      const result = await copyAppJoinLink(eventId, role);
      if (!result.ok || !result.url) {
        setError(result.error ?? "Could not copy the link.");
        return;
      }
      try {
        await navigator.clipboard.writeText(result.url);
        setInfo(`${role === "host" ? "Host" : "Guest"} link copied`);
        window.setTimeout(() => setInfo(null), 1600);
      } catch {
        setError("Clipboard blocked. Try again from a secure context.");
      }
    });
  }

  function runConfirm() {
    if (!confirm) return;
    setError(null);
    start(async () => {
      if (confirm === "reset-host" || confirm === "reset-guest") {
        const role = confirm === "reset-host" ? "host" : "guest";
        const result = await resetAppJoinLink(eventId, role);
        if (!result.ok) {
          setError(result.error ?? "Could not reset the link.");
          return;
        }
        // Do not put result.url into the DOM. Refresh updates the masked chip.
        setInfo(`${role === "host" ? "Host" : "Guest"} link reset. Copy again for the new one.`);
        router.refresh();
      } else if (confirm === "demo-on") {
        const result = await enableEventDemoModeAction(eventId, false);
        if (!result.ok) {
          setError(result.error ?? "Could not turn demo mode on.");
          return;
        }
        router.refresh();
      } else if (confirm === "demo-off") {
        const result = await disableEventDemoModeAction(eventId, "keep_client");
        if (!result.ok) {
          setError(result.error ?? "Could not turn demo mode off.");
          return;
        }
        router.refresh();
      }
      setConfirm(null);
      setMenuOpen(false);
    });
  }

  const host = maskedLinks.find((l) => l.role === "host");
  const guest = maskedLinks.find((l) => l.role === "guest");

  return (
    <div className="card p-4 sm:p-5" id="app-access">
      <div className="mb-3 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="card-title mb-0">Couple app access</h2>
          <p className="mt-1 text-sm text-zinc-500">Who can open this event in the couple app.</p>
        </div>
        {canManage && (
          <div className="relative shrink-0" ref={menuRef}>
            <button
              type="button"
              className="btn-ghost px-2 py-1 text-xs"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-controls={menuId}
              onClick={() => setMenuOpen((o) => !o)}
            >
              More
            </button>
            {menuOpen && (
              <div
                id={menuId}
                role="menu"
                className="absolute right-0 z-20 mt-1 w-48 rounded-lg border border-zinc-200 bg-white py-1 shadow-lg dark:border-white/10 dark:bg-zinc-900"
              >
                <button
                  type="button"
                  role="menuitem"
                  className="block w-full px-3 py-2 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5"
                  onClick={() => {
                    setConfirm("reset-host");
                    setMenuOpen(false);
                  }}
                >
                  Reset host link
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="block w-full px-3 py-2 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5"
                  onClick={() => {
                    setConfirm("reset-guest");
                    setMenuOpen(false);
                  }}
                >
                  Reset guest link
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="block w-full px-3 py-2 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5"
                  onClick={() => {
                    setConfirm(demoMode ? "demo-off" : "demo-on");
                    setMenuOpen(false);
                  }}
                >
                  {demoMode ? "Turn demo mode off" : "Turn demo mode on"}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {demoMode && (
        <p className="mb-3 rounded-lg bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-900 dark:text-amber-100">
          Demo mode is on. Planner progress may be sample data.
        </p>
      )}

      <ul className="mb-4 space-y-2">
        {members.map((m) => (
          <li
            key={m.clientId}
            className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-sm dark:border-white/10"
          >
            <div className="min-w-0">
              <span className="font-medium text-zinc-800 dark:text-zinc-100">{m.name}</span>
              <span className="ml-2 text-xs uppercase tracking-wide text-zinc-400">{m.role}</span>
            </div>
            <div className="text-xs text-zinc-500">
              {m.status === "signed_in" ? "Signed in" : "Invited"}
              {m.lastActiveAt ? ` · last active ${formatWhen(m.lastActiveAt)}` : ""}
            </div>
          </li>
        ))}
        {invites.map((inv) => (
          <li
            key={inv.id}
            className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border border-dashed border-zinc-200 px-3 py-2 text-sm dark:border-white/10"
          >
            <div className="min-w-0">
              <span className="font-medium text-zinc-800 dark:text-zinc-100">{inv.name || "Invite"}</span>
              <span className="ml-2 text-xs uppercase tracking-wide text-zinc-400">{inv.role}</span>
            </div>
            <span className="text-xs text-amber-700 dark:text-amber-300">
              {inv.status === "expired" ? "Invite expired" : "Invited"}
            </span>
          </li>
        ))}
        {members.length === 0 && invites.length === 0 && (
          <li className="text-sm text-zinc-500">Nobody linked or invited yet.</li>
        )}
      </ul>

      {canManage ? (
        <div className="space-y-2">
          {linksError && <p className="text-sm text-red-600">{linksError}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <MaskedLinkChip label="Host" masked={host?.masked ?? "—"} />
            <button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={() => copy("host")} disabled={!host?.masked || host.masked === "—"}>
              Copy host link
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <MaskedLinkChip label="Guest" masked={guest?.masked ?? "—"} />
            <button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={() => copy("guest")} disabled={!guest?.masked || guest.masked === "—"}>
              Copy guest link
            </button>
          </div>
          <p className="text-xs text-zinc-500">Full join links are never shown here. Copy puts the real link on your clipboard.</p>
        </div>
      ) : (
        <p className="text-sm text-zinc-500">App join links are office-only.</p>
      )}

      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      {info && <p className="mt-2 text-sm text-emerald-700 dark:text-emerald-300">{info}</p>}

      {confirm && (
        <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 p-4 sm:items-center" role="dialog" aria-modal="true">
          <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl dark:bg-zinc-900">
            <h3 className="text-base font-semibold text-zinc-900 dark:text-white">{confirmTitle(confirm)}</h3>
            <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-300">{confirmBody(confirm)}</p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button type="button" className="btn-ghost px-4 py-2 text-sm" disabled={pending} onClick={() => setConfirm(null)}>
                Cancel
              </button>
              <button type="button" className="btn-primary px-4 py-2 text-sm disabled:opacity-50" disabled={pending} onClick={runConfirm}>
                {pending ? "Working…" : "Confirm"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function MaskedLinkChip({ label, masked }: { label: string; masked: string }) {
  return (
    <code className="min-w-0 flex-1 truncate rounded bg-black/5 px-2 py-1.5 text-xs text-zinc-600 dark:bg-white/10 dark:text-zinc-300">
      <span className="mr-2 font-semibold text-zinc-500">{label}</span>
      {masked}
    </code>
  );
}

function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function confirmTitle(kind: "reset-host" | "reset-guest" | "demo-on" | "demo-off"): string {
  if (kind === "reset-host") return "Reset host link?";
  if (kind === "reset-guest") return "Reset guest link?";
  if (kind === "demo-on") return "Turn demo mode on?";
  return "Turn demo mode off?";
}

function confirmBody(kind: "reset-host" | "reset-guest" | "demo-on" | "demo-off"): string {
  if (kind === "reset-host" || kind === "reset-guest") {
    return "The current link will stop working. Anyone using the old link will need the new one.";
  }
  if (kind === "demo-on") {
    return "This seeds sample planner data for demos. Real couple answers may be replaced if you force a reseed later.";
  }
  return "Demo mode will turn off. Sample planner data can stay for now.";
}
