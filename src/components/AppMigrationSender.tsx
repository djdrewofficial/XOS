"use client";

import { useCallback, useEffect, useMemo, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import {
  APP_MIGRATION_MAX_BATCH,
  eventWithinNext14Days,
  filterMigrationEvents,
  resolveDatePreset,
  summarizeMigrationEvents,
  type AppStatusFilter,
  type BookingTypeFilter,
  type DatePreset,
  type MigrationEventRow,
  type MigrationSendSummary,
  type MigrationStatusFilter,
  type MigrationSummary,
  type MigrationTemplateOpt,
} from "@/lib/appMigrationLogic";

type LoadPayload = {
  todayYmd: string;
  events: MigrationEventRow[];
  allEvents?: MigrationEventRow[];
  summary: MigrationSummary;
  emailTemplates: MigrationTemplateOpt[];
  smsTemplates: MigrationTemplateOpt[];
  defaultEmailTemplateId: string | null;
  defaultSmsTemplateId: string | null;
  error?: string;
};

const PRESETS: { id: DatePreset; label: string; hint?: string }[] = [
  { id: "all", label: "All Upcoming" },
  { id: "next14", label: "Next 14 Days", hint: "Couples marrying within 14 days usually should not be switched mid-prep." },
  { id: "batch1", label: "Rest of Jan + Feb-Mar" },
  { id: "batch2", label: "Apr - Jun" },
  { id: "batch3", label: "Jul+" },
  { id: "custom", label: "Custom dates" },
];

function fmtDate(ymd: string | null): string {
  if (!ymd) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return ymd;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return dt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function fmtSent(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function Badge({ children, tone = "zinc" }: { children: ReactNode; tone?: "zinc" | "sky" | "green" | "amber" | "violet" }) {
  const tones: Record<string, string> = {
    zinc: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
    sky: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
    green: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
    amber: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
    violet: "bg-brand/15 text-brand dark:text-brand-lighter",
  };
  return <span className={`chip text-[11px] ${tones[tone]}`}>{children}</span>;
}

export default function AppMigrationSender() {
  const [pending, start] = useTransition();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [todayYmd, setTodayYmd] = useState("");
  const [allEvents, setAllEvents] = useState<MigrationEventRow[]>([]);
  const [emailTemplates, setEmailTemplates] = useState<MigrationTemplateOpt[]>([]);
  const [smsTemplates, setSmsTemplates] = useState<MigrationTemplateOpt[]>([]);

  const [preset, setPreset] = useState<DatePreset>("all");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [bookingType, setBookingType] = useState<BookingTypeFilter>("all");
  const [appStatus, setAppStatus] = useState<AppStatusFilter>("not_joined");
  const [migrationStatus, setMigrationStatus] = useState<MigrationStatusFilter>("not_sent");
  const [search, setSearch] = useState("");

  const [sendEmail, setSendEmail] = useState(true);
  const [sendSms, setSendSms] = useState(true);
  const [emailTemplateId, setEmailTemplateId] = useState<string>("");
  const [smsTemplateId, setSmsTemplateId] = useState<string>("");
  const [skipAlreadySent, setSkipAlreadySent] = useState(true);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState<MigrationSendSummary | null>(null);

  const dateRange = useMemo(
    () => resolveDatePreset(preset, todayYmd || "2099-01-01", { from: customFrom, to: customTo }),
    [preset, todayYmd, customFrom, customTo],
  );

  const load = useCallback(async (opts?: { emailId?: string; smsId?: string }) => {
    setError(null);
    setLoading(true);
    try {
      const params = new URLSearchParams();
      // Always load the full upcoming booked book; date presets filter client-side.
      const emailId = opts?.emailId ?? emailTemplateId;
      const smsId = opts?.smsId ?? smsTemplateId;
      if (emailId) params.set("emailTemplateId", emailId);
      if (smsId) params.set("smsTemplateId", smsId);
      const res = await fetch(`/api/app-migration/events?${params.toString()}`);
      const data = (await res.json()) as LoadPayload;
      if (!res.ok) throw new Error(data.error || "Failed to load events.");
      setTodayYmd(data.todayYmd);
      setAllEvents(data.allEvents ?? data.events);
      setEmailTemplates(data.emailTemplates);
      setSmsTemplates(data.smsTemplates);
      const nextEmail = emailTemplateId || data.defaultEmailTemplateId || "";
      const nextSms = smsTemplateId || data.defaultSmsTemplateId || "";
      if (!emailTemplateId && data.defaultEmailTemplateId) setEmailTemplateId(data.defaultEmailTemplateId);
      if (!smsTemplateId && data.defaultSmsTemplateId) setSmsTemplateId(data.defaultSmsTemplateId);
      // If defaults just landed and we had no template ids on the request, reload once
      // so sent badges match the selected migration templates.
      if ((!emailTemplateId && nextEmail) || (!smsTemplateId && nextSms)) {
        if (nextEmail !== emailId || nextSms !== smsId) {
          const again = new URLSearchParams();
          if (nextEmail) again.set("emailTemplateId", nextEmail);
          if (nextSms) again.set("smsTemplateId", nextSms);
          const res2 = await fetch(`/api/app-migration/events?${again.toString()}`);
          const data2 = (await res2.json()) as LoadPayload;
          if (res2.ok) {
            setAllEvents(data2.allEvents ?? data2.events);
          }
        }
      }
      setSelected(new Set());
      setSendResult(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load.");
    } finally {
      setLoading(false);
    }
  }, [emailTemplateId, smsTemplateId]);

  useEffect(() => {
    start(() => {
      void load();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const emailEnabled = sendEmail && Boolean(emailTemplateId);
  const smsEnabled = sendSms && Boolean(smsTemplateId);

  const dateFiltered = useMemo(() => {
    return allEvents.filter((e) => {
      if (!e.event_date) return false;
      if (dateRange.from && e.event_date < dateRange.from) return false;
      if (dateRange.to && e.event_date > dateRange.to) return false;
      return true;
    });
  }, [allEvents, dateRange.from, dateRange.to]);

  const visible = useMemo(
    () =>
      filterMigrationEvents(dateFiltered, {
        bookingType,
        appStatus,
        migrationStatus,
        search,
        emailEnabled,
        smsEnabled,
      }),
    [dateFiltered, bookingType, appStatus, migrationStatus, search, emailEnabled, smsEnabled],
  );

  const summary = useMemo(
    () => summarizeMigrationEvents(dateFiltered, { emailEnabled, smsEnabled }),
    [dateFiltered, emailEnabled, smsEnabled],
  );

  const selectedRows = useMemo(
    () => visible.filter((r) => selected.has(r.id)),
    [visible, selected],
  );

  const nearTermSelected = useMemo(
    () => selectedRows.filter((r) => eventWithinNext14Days(r.event_date, todayYmd)),
    [selectedRows, todayYmd],
  );

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (next.size < APP_MIGRATION_MAX_BATCH) next.add(id);
      return next;
    });
  }

  function selectVisible() {
    const next = new Set<string>();
    for (const row of visible) {
      if (next.size >= APP_MIGRATION_MAX_BATCH) break;
      next.add(row.id);
    }
    setSelected(next);
  }

  function clearSelection() {
    setSelected(new Set());
  }

  async function confirmSend() {
    setSending(true);
    setError(null);
    setSendResult(null);
    try {
      const res = await fetch("/api/app-migration/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventIds: Array.from(selected),
          emailTemplateId: emailEnabled ? emailTemplateId : null,
          smsTemplateId: smsEnabled ? smsTemplateId : null,
          skipAlreadySent,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Send failed.");
      setSendResult(data as MigrationSendSummary);
      setConfirmOpen(false);
      setSelected(new Set());
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Send failed.");
      setConfirmOpen(false);
    } finally {
      setSending(false);
    }
  }

  const emailName = emailTemplates.find((t) => t.id === emailTemplateId)?.name ?? "None";
  const smsName = smsTemplates.find((t) => t.id === smsTemplateId)?.name ?? "None";
  const selectedDateFrom = selectedRows.reduce<string | null>((min, r) => {
    if (!r.event_date) return min;
    return !min || r.event_date < min ? r.event_date : min;
  }, null);
  const selectedDateTo = selectedRows.reduce<string | null>((max, r) => {
    if (!r.event_date) return max;
    return !max || r.event_date > max ? r.event_date : max;
  }, null);

  const canSend = selected.size > 0 && (emailEnabled || smsEnabled) && !sending;

  return (
    <div className="space-y-5">
      {/* Summary */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {[
          ["Total Upcoming", summary.totalUpcoming],
          ["Joined App", summary.joinedApp],
          ["Not Joined Yet", summary.notJoinedYet],
          ["Already Sent Migration", summary.alreadySentMigration],
          ["Missing Planning in XOS", summary.missingPlanningInXos],
        ].map(([label, value]) => (
          <div key={label as string} className="rounded-lg border border-zinc-200 bg-white px-3 py-3 dark:border-zinc-800 dark:bg-zinc-900">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">{label}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-50">{loading ? "…" : value}</div>
          </div>
        ))}
      </div>

      {/* Date presets */}
      <div className="space-y-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Date batch</div>
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPreset(p.id)}
              className={`rounded-full border px-3 py-1.5 text-sm font-medium transition ${
                preset === p.id
                  ? "border-brand bg-brand/10 text-brand dark:text-brand-lighter"
                  : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
        {preset === "next14" && (
          <p className="text-sm text-amber-800 dark:text-amber-300">
            Gentle warning: couples marrying within 14 days usually should not be switched mid-prep.
          </p>
        )}
        {preset === "custom" && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm">
              <span className="mb-1 block text-xs text-zinc-500">From</span>
              <input type="date" className="input" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} />
            </label>
            <label className="text-sm">
              <span className="mb-1 block text-xs text-zinc-500">To</span>
              <input type="date" className="input" value={customTo} onChange={(e) => setCustomTo(e.target.value)} />
            </label>
            <button type="button" className="btn-primary" onClick={() => void load()} disabled={pending || loading}>
              Apply
            </button>
          </div>
        )}
        <p className="text-xs text-zinc-500">
          Showing events {dateRange.from ? `from ${fmtDate(dateRange.from)}` : ""}
          {dateRange.to ? ` through ${fmtDate(dateRange.to)}` : " onward"}.
        </p>
      </div>

      {/* Templates */}
      <div className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Templates</div>
        <div className="mt-3 grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} />
              Email template
            </label>
            <select
              className="input w-full"
              disabled={!sendEmail}
              value={emailTemplateId}
              onChange={(e) => setEmailTemplateId(e.target.value)}
            >
              <option value="">Select email template…</option>
              {emailTemplates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" checked={sendSms} onChange={(e) => setSendSms(e.target.checked)} />
              SMS template
            </label>
            <select
              className="input w-full"
              disabled={!sendSms}
              value={smsTemplateId}
              onChange={(e) => setSmsTemplateId(e.target.value)}
            >
              <option value="">Select SMS template…</option>
              {smsTemplates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <label className="mt-3 flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
          <input type="checkbox" checked={skipAlreadySent} onChange={(e) => setSkipAlreadySent(e.target.checked)} />
          Skip events that already received the selected template
        </label>
      </div>

      {/* Secondary filters */}
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm">
          <span className="mb-1 block text-xs text-zinc-500">Booking type</span>
          <select className="input" value={bookingType} onChange={(e) => setBookingType(e.target.value as BookingTypeFilter)}>
            <option value="all">All</option>
            <option value="villa">Villa Toscana</option>
            <option value="direct">Direct</option>
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-xs text-zinc-500">App status</span>
          <select className="input" value={appStatus} onChange={(e) => setAppStatus(e.target.value as AppStatusFilter)}>
            <option value="not_joined">Not Joined</option>
            <option value="joined">Joined</option>
            <option value="all">All</option>
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-xs text-zinc-500">Migration status</span>
          <select
            className="input"
            value={migrationStatus}
            onChange={(e) => setMigrationStatus(e.target.value as MigrationStatusFilter)}
          >
            <option value="not_sent">Not Sent</option>
            <option value="sent">Already Sent</option>
            <option value="all">All</option>
          </select>
        </label>
        <label className="min-w-[12rem] flex-1 text-sm">
          <span className="mb-1 block text-xs text-zinc-500">Search</span>
          <input
            className="input w-full"
            placeholder="Event or client name…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <button type="button" className="rounded-md border border-zinc-200 px-3 py-2 text-sm dark:border-zinc-700" onClick={() => void load()} disabled={loading || pending}>
          Refresh
        </button>
      </div>

      {/* Selection actions */}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="rounded-md border border-zinc-200 px-3 py-1.5 text-sm font-medium dark:border-zinc-700" onClick={selectVisible}>
          Select Visible (up to {APP_MIGRATION_MAX_BATCH})
        </button>
        <button type="button" className="rounded-md border border-zinc-200 px-3 py-1.5 text-sm dark:border-zinc-700" onClick={clearSelection}>
          Clear Selection
        </button>
        <span className="text-sm text-zinc-500">
          {selected.size} selected · {visible.length} visible
        </span>
        <div className="flex-1" />
        <button
          type="button"
          className="btn-primary disabled:opacity-50"
          disabled={!canSend}
          onClick={() => setConfirmOpen(true)}
        >
          Send to Selected ({selected.size})
        </button>
      </div>

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
          {error}
        </div>
      )}

      {sendResult && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50/80 p-4 text-sm dark:border-emerald-900 dark:bg-emerald-950/30">
          <div className="font-semibold text-emerald-900 dark:text-emerald-200">Send results</div>
          <div className="mt-2 flex flex-wrap gap-3 text-emerald-900 dark:text-emerald-100">
            <span>Emails sent: {sendResult.emailsSent}</span>
            <span>SMS sent: {sendResult.smsSent}</span>
            <span>Skipped: {sendResult.skipped}</span>
            <span>Failed: {sendResult.failed}</span>
          </div>
          {sendResult.results.some((r) => r.email === "error" || r.sms === "error" || r.reason) && (
            <ul className="mt-2 max-h-40 space-y-1 overflow-auto text-xs text-zinc-700 dark:text-zinc-300">
              {sendResult.results
                .filter((r) => r.email === "error" || r.sms === "error" || (r.reason && (r.email === "skipped" || r.sms === "skipped")))
                .slice(0, 40)
                .map((r) => (
                  <li key={r.eventId}>
                    <span className="font-medium">{r.eventName}</span>
                    {" — "}
                    email {r.email}, sms {r.sms}
                    {r.reason ? ` (${r.reason})` : ""}
                  </li>
                ))}
            </ul>
          )}
        </div>
      )}

      {/* Event list */}
      <div className="overflow-hidden rounded-lg border border-zinc-200 dark:border-zinc-800">
        <div className="hidden grid-cols-[2rem_7rem_1.4fr_1fr_auto] gap-2 border-b border-zinc-200 bg-zinc-50 px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 md:grid dark:border-zinc-800 dark:bg-zinc-900/60">
          <span />
          <span>Date</span>
          <span>Event</span>
          <span>Client</span>
          <span>Status</span>
        </div>
        {loading ? (
          <div className="px-4 py-10 text-center text-sm text-zinc-500">Loading booked events…</div>
        ) : visible.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-zinc-500">No events match these filters.</div>
        ) : (
          <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {visible.map((row) => {
              const checked = selected.has(row.id);
              const near = eventWithinNext14Days(row.event_date, todayYmd);
              return (
                <li
                  key={row.id}
                  className={`grid grid-cols-1 gap-2 px-3 py-3 md:grid-cols-[2rem_7rem_1.4fr_1fr_auto] md:items-center md:gap-2 ${
                    checked ? "bg-brand/5" : "bg-white dark:bg-zinc-950"
                  }`}
                >
                  <div className="flex items-start gap-3 md:block">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleOne(row.id)}
                      disabled={!checked && selected.size >= APP_MIGRATION_MAX_BATCH}
                      className="mt-1"
                      aria-label={`Select ${row.name}`}
                    />
                    <div className="md:hidden">
                      <div className="text-xs text-zinc-500">{fmtDate(row.event_date)}{near ? " · soon" : ""}</div>
                      <Link href={`/events/${row.id}`} className="font-medium text-brand hover:underline dark:text-brand-lighter">
                        {row.name}
                      </Link>
                      <div className="text-sm text-zinc-600 dark:text-zinc-400">{row.client_name ?? "No client"}</div>
                    </div>
                  </div>
                  <div className="hidden text-sm tabular-nums text-zinc-700 md:block dark:text-zinc-300">
                    {fmtDate(row.event_date)}
                    {near && <div className="text-[10px] font-semibold uppercase text-amber-700">Soon</div>}
                  </div>
                  <div className="hidden md:block">
                    <Link href={`/events/${row.id}`} className="font-medium text-brand hover:underline dark:text-brand-lighter">
                      {row.name}
                    </Link>
                    <div className="text-xs text-zinc-500">
                      {row.status_name ?? "—"}
                      {row.venue_name ? ` · ${row.venue_name}` : ""}
                    </div>
                  </div>
                  <div className="hidden text-sm md:block">
                    <div>{row.client_name ?? "—"}</div>
                    <div className="flex flex-wrap gap-1 text-[11px] text-zinc-500">
                      <span className={row.client_email ? "text-emerald-700 dark:text-emerald-400" : "text-zinc-400"}>
                        {row.client_email ? "Email ✓" : "No email"}
                      </span>
                      <span>·</span>
                      <span className={row.client_cell ? "text-emerald-700 dark:text-emerald-400" : "text-zinc-400"}>
                        {row.client_cell ? "SMS ✓" : "No cell"}
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1 md:justify-end">
                    {row.is_villa && <Badge tone="violet">Villa</Badge>}
                    {row.has_vibo_link && <Badge tone="sky">Vibo Link</Badge>}
                    {row.app_joined_count > 0 ? (
                      <Badge tone="green">App Joined ({row.app_joined_count})</Badge>
                    ) : (
                      <Badge>Not joined</Badge>
                    )}
                    {row.xos_song_count > 0 || row.has_xos_planning ? (
                      <Badge tone="green">
                        {row.xos_song_count > 0 ? `Songs in XOS (${row.xos_song_count})` : "Planning in XOS"}
                      </Badge>
                    ) : (
                      <Badge tone="amber">No XOS planning</Badge>
                    )}
                    {row.migration_email_sent_at && (
                      <Badge tone="violet">Email Sent {fmtSent(row.migration_email_sent_at)}</Badge>
                    )}
                    {row.migration_sms_sent_at && (
                      <Badge tone="violet">SMS Sent {fmtSent(row.migration_sms_sent_at)}</Badge>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Confirm modal */}
      {confirmOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 sm:items-center" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg rounded-xl bg-white p-5 shadow-xl dark:bg-zinc-900">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">Confirm migration send</h2>
            <div className="mt-3 space-y-2 text-sm text-zinc-700 dark:text-zinc-300">
              <p>
                You are about to message <strong>{selected.size}</strong> event{selected.size === 1 ? "" : "s"}.
              </p>
              <p>
                Email template: <strong>{emailEnabled ? emailName : "None"}</strong>
              </p>
              <p>
                SMS template: <strong>{smsEnabled ? smsName : "None"}</strong>
              </p>
              <p>
                Event date range:{" "}
                <strong>
                  {fmtDate(selectedDateFrom)}
                  {selectedDateTo && selectedDateTo !== selectedDateFrom ? ` – ${fmtDate(selectedDateTo)}` : ""}
                </strong>
              </p>
              {skipAlreadySent && <p>Already-sent templates will be skipped.</p>}
              {nearTermSelected.length > 0 && (
                <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                  Warning: {nearTermSelected.length} selected event{nearTermSelected.length === 1 ? " is" : "s are"} within the
                  next 14 days. Switching mid-prep is usually a bad idea.
                </p>
              )}
            </div>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="rounded-md border border-zinc-200 px-3 py-2 text-sm dark:border-zinc-700"
                onClick={() => setConfirmOpen(false)}
                disabled={sending}
              >
                Cancel
              </button>
              <button type="button" className="btn-primary disabled:opacity-50" onClick={() => void confirmSend()} disabled={sending}>
                {sending ? "Sending…" : "Confirm & Send"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
