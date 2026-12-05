"use client";

import { useMemo, useState, useTransition } from "react";
import {
  previewManualNotificationAction,
  queueManualNotificationAction,
  searchAppNotifUsersAction,
  sendTestToMeAction,
} from "@/app/(app)/settings/app-notifications/actions";
import { APP_NOTIF_TABS } from "@/lib/appNotificationsLogic";

type ScreenOpt = { id: string; name: string };
type EventOpt = { id: string; name: string; event_date: string | null };
type StatusOpt = { id: string; name: string };
type UserOpt = { authUserId: string; label: string };

type AudienceMode = "test_to_me" | "all" | "events" | "users" | "filter";

type PreviewResult = {
  title: string;
  body: string;
  recipient_count: number;
  sample_names: string[];
  skipped_opt_out: number;
};

export default function AppNotifManualSend({
  screens,
  events,
  statuses,
}: {
  screens: ScreenOpt[];
  events: EventOpt[];
  statuses: StatusOpt[];
}) {
  const [pending, start] = useTransition();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [tapAction, setTapAction] = useState<"none" | "tab" | "screen">("none");
  const [tapTab, setTapTab] = useState<string>("home");
  const [tapScreenId, setTapScreenId] = useState(screens[0]?.id ?? "");
  const [sendPush, setSendPush] = useState(true);
  const [showPopup, setShowPopup] = useState(true);

  const [mode, setMode] = useState<AudienceMode>("test_to_me");
  const [membership, setMembership] = useState<"hosts" | "hosts_and_guests" | "guests">("hosts_and_guests");
  const [selectedEventIds, setSelectedEventIds] = useState<string[]>([]);
  const [selectedUsers, setSelectedUsers] = useState<UserOpt[]>([]);
  const [userQuery, setUserQuery] = useState("");
  const [userHits, setUserHits] = useState<UserOpt[]>([]);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [statusIds, setStatusIds] = useState<string[]>([]);
  const [includeCancelled, setIncludeCancelled] = useState(false);

  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [confirmText, setConfirmText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  const payload = useMemo(
    () => ({
      title,
      body,
      tap_action: tapAction,
      tap_tab: tapAction === "tab" ? tapTab : null,
      tap_screen_id: tapAction === "screen" ? tapScreenId : null,
      send_push: sendPush,
      show_as_popup: showPopup,
    }),
    [title, body, tapAction, tapTab, tapScreenId, sendPush, showPopup],
  );

  const audience = useMemo(() => {
    if (mode === "all") return { mode: "all" as const };
    if (mode === "test_to_me") return { mode: "test_to_me" as const, authUserIds: [] as string[] };
    if (mode === "users") return { mode: "users" as const, authUserIds: selectedUsers.map((u) => u.authUserId) };
    if (mode === "events") {
      return {
        mode: "events" as const,
        eventIds: selectedEventIds,
        membership,
      };
    }
    return {
      mode: "filter" as const,
      membership,
      eventDateFrom: dateFrom || null,
      eventDateTo: dateTo || null,
      statusIds,
      includeCancelledArchived: includeCancelled,
    };
  }, [mode, selectedUsers, selectedEventIds, membership, dateFrom, dateTo, statusIds, includeCancelled]);

  function runPreview() {
    setError(null);
    setOkMsg(null);
    setConfirmText("");
    start(async () => {
      try {
        const r = await previewManualNotificationAction({ payload, audience });
        setPreview({
          title: r.title,
          body: r.body,
          recipient_count: r.recipient_count,
          sample_names: r.sample_names,
          skipped_opt_out: r.skipped_opt_out,
        });
      } catch (e) {
        setPreview(null);
        setError(e instanceof Error ? e.message : String(e));
      }
    });
  }

  function searchUsers(q: string) {
    setUserQuery(q);
    start(async () => {
      try {
        const hits = await searchAppNotifUsersAction(q);
        setUserHits(hits.map((h) => ({ authUserId: h.authUserId, label: h.label })));
      } catch {
        setUserHits([]);
      }
    });
  }

  function toggleEvent(id: string) {
    setSelectedEventIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    setPreview(null);
  }

  function toggleStatus(id: string) {
    setStatusIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    setPreview(null);
  }

  function addUser(u: UserOpt) {
    setSelectedUsers((prev) => (prev.some((x) => x.authUserId === u.authUserId) ? prev : [...prev, u]));
    setPreview(null);
  }

  function confirmNeeded(): string {
    if (mode === "all") return "SEND ALL";
    if ((preview?.recipient_count ?? 0) >= 25) return "SEND";
    return "SEND";
  }

  function runSend() {
    setError(null);
    setOkMsg(null);
    const need = confirmNeeded();
    if (confirmText.trim().toUpperCase() !== need) {
      setError(`Type ${need} to confirm.`);
      return;
    }
    start(async () => {
      try {
        const result =
          mode === "test_to_me"
            ? await sendTestToMeAction({ payload, confirm: true })
            : await queueManualNotificationAction({ payload, audience, confirm: true });
        setOkMsg(
          `Queued ${result.queued} notification${result.queued === 1 ? "" : "s"}` +
            (result.drain ? ` · drained sent=${result.drain.sent} failed=${result.drain.failed}` : "") +
            ".",
        );
        setPreview(null);
        setConfirmText("");
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    });
  }

  return (
    <div className="space-y-6">
      <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4 dark:border-white/10 dark:bg-white/[0.02]">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">Message</h2>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-zinc-500">Title</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} className="input w-full" placeholder="Push title" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-zinc-500">Body</span>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={4}
            className="input w-full"
            placeholder="Merge tags resolve per recipient when event context exists; otherwise they are removed."
          />
        </label>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-zinc-500">Tap action</span>
            <select
              value={tapAction}
              onChange={(e) => setTapAction(e.target.value as "none" | "tab" | "screen")}
              className="input w-full"
            >
              <option value="none">Open this message</option>
              <option value="tab">Open app tab</option>
              <option value="screen">Open custom screen</option>
            </select>
          </label>
          {tapAction === "tab" && (
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-zinc-500">Tab</span>
              <select value={tapTab} onChange={(e) => setTapTab(e.target.value)} className="input w-full">
                {APP_NOTIF_TABS.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
          )}
          {tapAction === "screen" && (
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-zinc-500">Screen</span>
              <select value={tapScreenId} onChange={(e) => setTapScreenId(e.target.value)} className="input w-full">
                {screens.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <div className="flex flex-wrap gap-4 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={sendPush} onChange={(e) => setSendPush(e.target.checked)} className="size-4 accent-brand-light" />
            Send Expo push
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={showPopup} onChange={(e) => setShowPopup(e.target.checked)} className="size-4 accent-brand-light" />
            Show in-app popup
          </label>
        </div>
      </section>

      <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4 dark:border-white/10 dark:bg-white/[0.02]">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">Audience</h2>
        <select
          value={mode}
          onChange={(e) => {
            setMode(e.target.value as AudienceMode);
            setPreview(null);
          }}
          className="input w-full max-w-md"
        >
          <option value="test_to_me">Send test to me (my devices only)</option>
          <option value="all">All app users with active tokens</option>
          <option value="events">Selected events</option>
          <option value="filter">Upcoming events by date / status</option>
          <option value="users">Selected individual users</option>
        </select>

        {(mode === "events" || mode === "filter") && (
          <label className="block max-w-md">
            <span className="mb-1 block text-xs font-medium text-zinc-500">Membership</span>
            <select
              value={membership}
              onChange={(e) => setMembership(e.target.value as typeof membership)}
              className="input w-full"
            >
              <option value="hosts">Hosts only</option>
              <option value="hosts_and_guests">Hosts and guests</option>
              <option value="guests">Guests only</option>
            </select>
          </label>
        )}

        {mode === "events" && (
          <div className="max-h-56 overflow-y-auto rounded-lg border border-zinc-200 dark:border-white/10">
            {events.map((ev) => (
              <label key={ev.id} className="flex items-center gap-2 border-b border-zinc-100 px-3 py-2 text-sm last:border-0 dark:border-white/5">
                <input
                  type="checkbox"
                  checked={selectedEventIds.includes(ev.id)}
                  onChange={() => toggleEvent(ev.id)}
                  className="size-4 accent-brand-light"
                />
                <span>
                  {ev.name}
                  {ev.event_date ? ` · ${ev.event_date}` : ""}
                </span>
              </label>
            ))}
          </div>
        )}

        {mode === "filter" && (
          <div className="space-y-3">
            <div className="grid gap-3 md:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-zinc-500">Event date from</span>
                <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="input w-full" />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-zinc-500">Event date to</span>
                <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="input w-full" />
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              {statuses.map((st) => (
                <label key={st.id} className="flex items-center gap-1.5 rounded-full border border-zinc-200 px-2.5 py-1 text-xs dark:border-white/10">
                  <input
                    type="checkbox"
                    checked={statusIds.includes(st.id)}
                    onChange={() => toggleStatus(st.id)}
                    className="size-3.5 accent-brand-light"
                  />
                  {st.name}
                </label>
              ))}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={includeCancelled}
                onChange={(e) => setIncludeCancelled(e.target.checked)}
                className="size-4 accent-brand-light"
              />
              Include cancelled / archived / demo events
            </label>
          </div>
        )}

        {mode === "users" && (
          <div className="space-y-2">
            <input
              value={userQuery}
              onChange={(e) => searchUsers(e.target.value)}
              onFocus={() => searchUsers(userQuery)}
              className="input w-full"
              placeholder="Search users with app tokens…"
            />
            {userHits.length > 0 && (
              <ul className="max-h-40 overflow-y-auto rounded-lg border border-zinc-200 dark:border-white/10">
                {userHits.map((u) => (
                  <li key={u.authUserId}>
                    <button type="button" onClick={() => addUser(u)} className="w-full px-3 py-2 text-left text-sm hover:bg-zinc-50 dark:hover:bg-white/[0.04]">
                      {u.label}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {selectedUsers.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {selectedUsers.map((u) => (
                  <button
                    key={u.authUserId}
                    type="button"
                    onClick={() => setSelectedUsers((prev) => prev.filter((x) => x.authUserId !== u.authUserId))}
                    className="rounded-full bg-zinc-100 px-2.5 py-1 text-xs dark:bg-white/10"
                  >
                    {u.label} ×
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={runPreview} disabled={pending || !title.trim()} className="btn-primary px-5">
          {pending ? "Working…" : mode === "test_to_me" ? "Preview my devices" : "Preview recipients"}
        </button>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
      {okMsg && <p className="text-sm text-emerald-700 dark:text-emerald-300">{okMsg}</p>}

      {preview && (
        <section className="space-y-3 rounded-xl border border-brand/30 bg-brand/5 p-4">
          <div className="rounded-lg bg-white p-3 text-sm dark:bg-black/20">
            <div className="font-semibold">{preview.title}</div>
            <div className="mt-1 whitespace-pre-wrap text-zinc-600 dark:text-zinc-300">{preview.body}</div>
          </div>
          <p className="text-sm">
            <strong>{preview.recipient_count}</strong> recipient{preview.recipient_count === 1 ? "" : "s"}
            {preview.skipped_opt_out ? ` · ${preview.skipped_opt_out} opted out` : ""}
          </p>
          {preview.sample_names.length > 0 && (
            <p className="text-xs text-zinc-500">Sample: {preview.sample_names.join(", ")}</p>
          )}
          <label className="block max-w-sm">
            <span className="mb-1 block text-xs font-medium text-zinc-500">
              Type <span className="font-mono">{confirmNeeded()}</span> to confirm
            </span>
            <input
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              className="input w-full font-mono"
              placeholder={confirmNeeded()}
              autoComplete="off"
            />
          </label>
          <button
            type="button"
            onClick={runSend}
            disabled={pending || preview.recipient_count === 0}
            className="btn-primary px-5"
          >
            {pending ? "Sending…" : mode === "test_to_me" ? "Send test to me" : "Send notification"}
          </button>
        </section>
      )}
    </div>
  );
}
