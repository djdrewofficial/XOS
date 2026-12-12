"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  copyAppJoinLink,
  emailAppJoinCode,
  removeAppMember,
  resendAppInvite,
  resetAppJoinLink,
  revokeAppInvite,
} from "@/app/(app)/events/appAccessActions";
import {
  disableEventDemoModeAction,
  enableEventDemoModeAction,
  sendAppDemoAction,
} from "@/app/(app)/events/demoModeActions";
import type { AppInviteCard, AppMemberCard } from "@/components/EventAppAccess";
import { displayPhone } from "@/lib/phone";

export type PlanningMember = AppMemberCard & { lastActiveAt: string | null };

export type MaskedJoinLink = {
  role: "host" | "guest";
  /** Host + last characters only. Never the full URL. */
  masked: string;
  expiresAt: string | null;
};

export type PlanningAppAccessData = {
  needsSetup: boolean;
  loadError: string | null;
  members: PlanningMember[];
  invites: AppInviteCard[];
  maskedLinks: MaskedJoinLink[];
  linksNeedSetup: boolean;
  linksError: string | null;
  demoMode: boolean;
};

type Confirm =
  | { kind: "reset"; role: "host" | "guest" }
  | { kind: "email-code"; reset: boolean }
  | { kind: "send-demo"; force: boolean }
  | { kind: "demo-on"; force: boolean }
  | { kind: "demo-off" }
  | { kind: "remove-member"; clientId: string; name: string }
  | { kind: "revoke-invite"; id: string; name: string };

/**
 * Couple app access for the v2 Planning tab. Full join URLs are fetched only
 * when Copy is clicked, go straight to the clipboard, and are never rendered.
 * Every action that changes access or sends something goes through a confirm.
 */
export default function PlanningAppAccessCard({
  eventId,
  data,
  canManage,
}: {
  eventId: string;
  data: PlanningAppAccessData;
  canManage: boolean;
}) {
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [pending, start] = useTransition();
  const busy = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!menuOpen) return;
    function onDoc(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setMenuOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  /** One action at a time across the whole card (blocks double clicks before React re-renders). */
  function run(task: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    setInfo(null);
    start(async () => {
      try {
        await task();
      } finally {
        busy.current = false;
      }
    });
  }

  function copy(role: "host" | "guest") {
    run(async () => {
      const result = await copyAppJoinLink(eventId, role);
      if (!result.ok || !result.url) {
        setError(result.error ?? "Could not copy the link.");
        return;
      }
      try {
        await navigator.clipboard.writeText(result.url);
        setInfo(`${role === "host" ? "Host" : "Guest"} link copied`);
      } catch {
        setError("Clipboard blocked. Try again from a secure context.");
      }
    });
  }

  function resend(id: string) {
    run(async () => {
      const result = await resendAppInvite(eventId, id);
      if (!result.ok) setError(result.error ?? "Could not resend.");
      else setInfo("Invite resent");
    });
  }

  function openConfirm(next: Confirm) {
    setMenuOpen(false);
    setError(null);
    setConfirm(next);
  }

  function runConfirm() {
    const c = confirm;
    if (!c) return;
    run(async () => {
      switch (c.kind) {
        case "reset": {
          const result = await resetAppJoinLink(eventId, c.role);
          if (!result.ok) return setError(result.error ?? "Could not reset the link.");
          setInfo(`${c.role === "host" ? "Host" : "Guest"} link reset. Copy again for the new one.`);
          break;
        }
        case "email-code": {
          const result = await emailAppJoinCode(eventId, c.reset);
          if (!result.ok) return setError(result.error ?? "Could not send the email.");
          setInfo(c.reset ? `New code emailed to ${result.emailed}` : `Code emailed to ${result.emailed}`);
          break;
        }
        case "send-demo": {
          const result = await sendAppDemoAction(eventId, c.force);
          if (!result.ok) {
            if (result.code === "HAS_REAL_DATA") {
              setConfirm({ kind: "send-demo", force: true });
              return setError(result.error);
            }
            return setError(result.error);
          }
          const bits = [result.email_queued ? "email queued" : null, result.sms_queued ? "text queued" : null].filter(Boolean);
          setInfo(`App demo sent (${bits.join(" + ") || "nothing queued"}).${result.warnings?.length ? ` ${result.warnings.join(" ")}` : ""}`);
          break;
        }
        case "demo-on": {
          const result = await enableEventDemoModeAction(eventId, c.force);
          if (!result.ok) {
            if (result.code === "HAS_REAL_DATA") {
              setConfirm({ kind: "demo-on", force: true });
              return setError(result.error);
            }
            return setError(result.error);
          }
          break;
        }
        case "remove-member": {
          const result = await removeAppMember(eventId, c.clientId);
          if (!result.ok) return setError(result.error ?? "Could not remove them.");
          break;
        }
        case "revoke-invite": {
          const result = await revokeAppInvite(eventId, c.id);
          if (!result.ok) return setError(result.error ?? "Could not revoke.");
          break;
        }
        case "demo-off":
          return;
      }
      setConfirm(null);
      router.refresh();
    });
  }

  function turnDemoOff(mode: "clean_slate" | "keep_client") {
    run(async () => {
      const result = await disableEventDemoModeAction(eventId, mode);
      if (!result.ok) return setError(result.error);
      setConfirm(null);
      router.refresh();
    });
  }

  if (data.needsSetup) {
    return (
      <div className="card p-4 text-sm text-zinc-600 sm:p-5 dark:text-zinc-400" id="app-access">
        <p className="mb-2 font-semibold text-zinc-800 dark:text-zinc-200">One-time setup needed</p>
        <p>
          Run migration <code className="rounded bg-black/5 px-1.5 py-0.5 dark:bg-white/10">00212_event_app_access.sql</code>, then refresh.
        </p>
      </div>
    );
  }

  const host = data.maskedLinks.find((l) => l.role === "host");
  const guest = data.maskedLinks.find((l) => l.role === "guest");
  const menuItem = "block w-full px-3 py-2.5 text-left text-sm hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/5";

  return (
    <div className="card p-4 sm:p-5" id="app-access">
      <div className="mb-3 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="card-title mb-0">Couple app access</h2>
          <p className="mt-1 text-sm text-zinc-500">
            Who can open this event in the couple app. The host link is for the couple and planners; the guest link only opens sections marked for guests.
          </p>
        </div>
        {canManage && (
          <div className="relative shrink-0" ref={menuRef}>
            <button
              type="button"
              className="btn-ghost px-3 py-1.5 text-xs"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-controls={menuId}
              disabled={pending}
              onClick={() => setMenuOpen((o) => !o)}
            >
              More
            </button>
            {menuOpen && (
              <div
                id={menuId}
                role="menu"
                className="absolute right-0 z-20 mt-1 w-56 max-w-[calc(100vw-2rem)] rounded-lg border border-zinc-200 bg-white py-1 shadow-lg dark:border-white/10 dark:bg-zinc-900"
              >
                <button type="button" role="menuitem" className={menuItem} onClick={() => openConfirm({ kind: "reset", role: "host" })}>
                  Reset host link
                </button>
                <button type="button" role="menuitem" className={menuItem} onClick={() => openConfirm({ kind: "reset", role: "guest" })}>
                  Reset guest link
                </button>
                <div className="my-1 border-t border-zinc-200 dark:border-white/10" />
                <button type="button" role="menuitem" className={menuItem} onClick={() => openConfirm({ kind: "email-code", reset: false })}>
                  Email join code
                </button>
                <button type="button" role="menuitem" className={menuItem} onClick={() => openConfirm({ kind: "email-code", reset: true })}>
                  Reset and email a new code
                </button>
                <div className="my-1 border-t border-zinc-200 dark:border-white/10" />
                <button type="button" role="menuitem" className={menuItem} onClick={() => openConfirm({ kind: "send-demo", force: false })}>
                  Send app demo
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={menuItem}
                  onClick={() => openConfirm(data.demoMode ? { kind: "demo-off" } : { kind: "demo-on", force: false })}
                >
                  {data.demoMode ? "Turn demo mode off" : "Turn demo mode on"}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {data.demoMode && (
        <p className="mb-3 rounded-lg bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-900 dark:text-amber-100">
          Demo mode is on. Planner progress and songs are sample data, not real client prep.
        </p>
      )}
      {data.loadError && <p className="mb-3 text-sm text-red-600">{data.loadError}</p>}

      <h3 className="label-xs">Linked</h3>
      <ul className="mb-4 space-y-2">
        {data.members.length === 0 && <li className="text-sm text-zinc-500">Nobody with an app login is linked yet.</li>}
        {data.members.map((m) => {
          const contact = [m.email, m.phone ? displayPhone(m.phone) : null].filter(Boolean).join(" · ");
          return (
            <li key={m.clientId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-sm dark:border-white/10">
              <div className="min-w-0">
                <p className="font-medium text-zinc-800 dark:text-zinc-100">
                  {m.name} <span className="text-xs font-semibold uppercase text-zinc-400">{m.role}</span>
                </p>
                {contact && <p className="truncate text-xs text-zinc-500">{contact}</p>}
                <p className="text-xs text-zinc-500">
                  Signed in{m.lastActiveAt ? ` · last active ${formatWhen(m.lastActiveAt)}` : ""}
                </p>
              </div>
              {canManage &&
                (m.canRemove ? (
                  <button
                    type="button"
                    disabled={pending}
                    className="px-1 py-1 text-xs font-semibold text-red-600 hover:underline disabled:opacity-50 dark:text-red-400"
                    onClick={() => openConfirm({ kind: "remove-member", clientId: m.clientId, name: m.name })}
                  >
                    Remove
                  </button>
                ) : (
                  <span className="text-xs text-zinc-400">Stays on the event</span>
                ))}
            </li>
          );
        })}
      </ul>

      <h3 className="label-xs">Pending invites</h3>
      <ul className="mb-4 space-y-2">
        {data.invites.length === 0 && <li className="text-sm text-zinc-500">No invites waiting.</li>}
        {data.invites.map((inv) => {
          const contact = [inv.email, inv.phone ? displayPhone(inv.phone) : null].filter(Boolean).join(" · ");
          const when = formatWhen(inv.expiresAt);
          return (
            <li
              key={inv.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-zinc-200 px-3 py-2 text-sm dark:border-white/10"
            >
              <div className="min-w-0">
                <p className="font-medium text-zinc-800 dark:text-zinc-100">
                  {inv.name || contact || "Invite"} <span className="text-xs font-semibold uppercase text-zinc-400">{inv.role}</span>
                  {inv.status === "expired" && <span className="ml-2 text-xs font-semibold text-amber-600">Expired</span>}
                </p>
                <p className="truncate text-xs text-zinc-500">
                  {contact}
                  {inv.invitedByName ? ` · from ${inv.invitedByName}` : ""}
                  {inv.status === "pending" ? ` · expires ${when}` : ` · expired ${when}`}
                </p>
              </div>
              {canManage && (
                <div className="flex gap-3">
                  <button
                    type="button"
                    disabled={pending}
                    className="px-1 py-1 text-xs font-semibold text-brand hover:underline disabled:opacity-50 dark:text-brand-lighter"
                    onClick={() => resend(inv.id)}
                  >
                    Resend
                  </button>
                  <button
                    type="button"
                    disabled={pending}
                    className="px-1 py-1 text-xs font-semibold text-red-600 hover:underline disabled:opacity-50 dark:text-red-400"
                    onClick={() => openConfirm({ kind: "revoke-invite", id: inv.id, name: inv.name || contact || "this invite" })}
                  >
                    Revoke
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {canManage ? (
        data.linksNeedSetup ? (
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Join links need migration <code className="rounded bg-black/5 px-1.5 py-0.5 dark:bg-white/10">00213_event_join_links.sql</code> before they can be used.
          </p>
        ) : (
          <div className="space-y-2">
            <h3 className="label-xs">Join links</h3>
            {data.linksError && <p className="text-sm text-red-600">{data.linksError}</p>}
            <LinkRow label="Host" link={host} pending={pending} onCopy={() => copy("host")} />
            <LinkRow label="Guest" link={guest} pending={pending} onCopy={() => copy("guest")} />
            <p className="text-xs text-zinc-500">
              Full join links are never shown here. Copy puts the real link on your clipboard. Emails use <code>&lt;app_host_link&gt;</code> and{" "}
              <code>&lt;app_guest_link&gt;</code>.
            </p>
          </div>
        )
      ) : (
        <p className="text-sm text-zinc-500">App join links are office-only.</p>
      )}

      <div aria-live="polite">
        {error && !confirm && <p className="mt-2 text-sm text-red-600">{error}</p>}
        {info && <p className="mt-2 text-sm text-emerald-700 dark:text-emerald-300">{info}</p>}
      </div>

      {confirm && (
        <div
          className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 p-4 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby={`${menuId}-confirm`}
          onClick={() => !pending && setConfirm(null)}
        >
          <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl dark:bg-zinc-900" onClick={(e) => e.stopPropagation()}>
            <h3 id={`${menuId}-confirm`} className="text-base font-semibold text-zinc-900 dark:text-white">
              {confirmTitle(confirm)}
            </h3>
            <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-300">{confirmBody(confirm)}</p>
            {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
            {confirm.kind === "demo-off" ? (
              <div className="mt-4 space-y-2">
                <button
                  type="button"
                  disabled={pending}
                  className="w-full rounded-lg border border-brand/30 bg-brand/5 px-3 py-3 text-left hover:bg-brand/10 disabled:opacity-50"
                  onClick={() => turnDemoOff("clean_slate")}
                >
                  <span className="block text-sm font-semibold text-zinc-900 dark:text-white">Reset to a clean slate</span>
                  <span className="mt-0.5 block text-xs text-zinc-500">
                    Removes all sample data and anything added during demo, then opens a blank planning template.
                  </span>
                </button>
                <button
                  type="button"
                  disabled={pending}
                  className="w-full rounded-lg border border-zinc-200 px-3 py-3 text-left hover:bg-zinc-50 disabled:opacity-50 dark:border-white/10 dark:hover:bg-white/[0.04]"
                  onClick={() => turnDemoOff("keep_client")}
                >
                  <span className="block text-sm font-semibold text-zinc-900 dark:text-white">Remove sample data only</span>
                  <span className="mt-0.5 block text-xs text-zinc-500">Keeps songs, answers, and notes the client added themselves.</span>
                </button>
                <div className="flex justify-end pt-2">
                  <button type="button" className="btn-ghost px-4 py-2 text-sm" disabled={pending} onClick={() => setConfirm(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-4 flex flex-wrap justify-end gap-2">
                <button type="button" className="btn-ghost px-4 py-2 text-sm" disabled={pending} onClick={() => setConfirm(null)}>
                  Cancel
                </button>
                <button type="button" className="btn-primary px-4 py-2 text-sm disabled:opacity-50" disabled={pending} onClick={runConfirm}>
                  {pending ? "Working…" : confirmCta(confirm)}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function LinkRow({
  label,
  link,
  pending,
  onCopy,
}: {
  label: string;
  link: MaskedJoinLink | undefined;
  pending: boolean;
  onCopy: () => void;
}) {
  const has = !!link?.masked;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded bg-black/5 px-2 py-1.5 text-xs text-zinc-600 dark:bg-white/10 dark:text-zinc-300">
        <span className="mr-2 font-semibold text-zinc-500">{label}</span>
        {has ? link!.masked : "—"}
      </code>
      <button type="button" className="btn-ghost px-3 py-1.5 text-xs disabled:opacity-50" onClick={onCopy} disabled={!has || pending}>
        Copy {label.toLowerCase()} link
      </button>
      {link?.expiresAt && <span className="w-full text-[11px] text-zinc-400">Expires {formatWhen(link.expiresAt, true)}</span>}
    </div>
  );
}

function formatWhen(iso: string, withYear = false): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(withYear ? { year: "numeric" } : {}) });
}

function confirmTitle(c: Confirm): string {
  switch (c.kind) {
    case "reset":
      return c.role === "host" ? "Reset host link?" : "Reset guest link?";
    case "email-code":
      return c.reset ? "Reset and email a new join code?" : "Email the join code?";
    case "send-demo":
      return c.force ? "Replace planning data and send the demo?" : "Send app demo?";
    case "demo-on":
      return c.force ? "Replace existing planning data?" : "Turn demo mode on?";
    case "demo-off":
      return "Turn demo mode off";
    case "remove-member":
      return `Remove ${c.name}?`;
    case "revoke-invite":
      return `Revoke the invite for ${c.name}?`;
  }
}

function confirmBody(c: Confirm): string {
  switch (c.kind) {
    case "reset":
      return "The current link stops working right away. Anyone using the old link will need the new one.";
    case "email-code":
      return c.reset
        ? "The old code stops working, and a new one is emailed to the contract holder."
        : "Emails the current join code to the contract holder.";
    case "send-demo":
      return c.force
        ? "This event already has real planning answers, songs, or notes. Sending the demo replaces that planner data with sample content, then emails and texts the primary client."
        : "Turns demo mode on (if it is off), then emails and texts the primary client their host join link plus the iPhone App Store link. Texts honor STOP and marketing consent.";
    case "demo-on":
      return c.force
        ? "This event already has real planning answers, songs, or notes. Demo mode will replace that planner data with sample content. Proposals, pricing, and comms settings are not changed."
        : "Seeds sample planner data so a prospect can explore the app. Nothing is emailed or texted.";
    case "demo-off":
      return "Choose how to leave demo mode. Neither option sends email or texts.";
    case "remove-member":
      return "They come off this event in the couple app. The join code keeps working until you reset it.";
    case "revoke-invite":
      return "The invite link stops working. You can invite them again later.";
  }
}

function confirmCta(c: Confirm): string {
  switch (c.kind) {
    case "reset":
      return "Reset link";
    case "email-code":
      return c.reset ? "Reset and email" : "Email code";
    case "send-demo":
      return c.force ? "Replace and send" : "Send demo invite";
    case "demo-on":
      return c.force ? "Replace with demo data" : "Turn on";
    case "remove-member":
      return "Remove";
    case "revoke-invite":
      return "Revoke";
    default:
      return "Confirm";
  }
}
