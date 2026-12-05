"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import PendingSubmit from "@/components/PendingSubmit";
import { selfPunch } from "@/app/(app)/time-clock/actions";
import { requestHoursChange } from "@/app/(app)/my/hours/actions";
import {
  formatClockTime,
  formatDurationHoursMinutes,
} from "@/lib/staffHome";

type LocPayload = {
  lat: string;
  lng: string;
  accuracy_m: string;
  location_missing: "0" | "1";
};

function readGeo(): Promise<LocPayload> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      resolve({ lat: "", lng: "", accuracy_m: "", location_missing: "1" });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          lat: String(pos.coords.latitude),
          lng: String(pos.coords.longitude),
          accuracy_m: String(pos.coords.accuracy ?? ""),
          location_missing: "0",
        });
      },
      () => resolve({ lat: "", lng: "", accuracy_m: "", location_missing: "1" }),
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 0 },
    );
  });
}

/**
 * Large one-tap day-shift clock for field staff home and the event Staff tab.
 * No confirm sheet. While GPS waits: "Clocking in…" / "Clocking out…".
 * Supports event assignments and general staff_shifts (clock out / fix request).
 */
export default function StaffShiftClock({
  eventStaffId = null,
  staffShiftId = null,
  mode,
  enabled = true,
  clockedInAt = null,
  coveredEventNames = [],
  showFixLink = true,
}: {
  eventStaffId?: string | null;
  staffShiftId?: string | null;
  mode: "in" | "out" | "none";
  enabled?: boolean;
  clockedInAt?: string | null;
  coveredEventNames?: string[];
  showFixLink?: boolean;
}) {
  const router = useRouter();
  const t = useTranslations("clock");
  const locale = useLocale();
  const [fixing, setFixing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [summary, setSummary] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const punchTarget = eventStaffId || staffShiftId;

  useEffect(() => {
    if (mode !== "out" || !clockedInAt) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [mode, clockedInAt]);

  const runningLabel =
    mode === "out" && clockedInAt
      ? formatDurationHoursMinutes(nowMs - new Date(clockedInAt).getTime())
      : null;

  function onPunch() {
    if (!punchTarget || mode === "none") return;
    setErr(null);
    setSummary(null);
    start(async () => {
      try {
        const geo = await readGeo();
        const fd = new FormData();
        fd.set("lat", geo.lat);
        fd.set("lng", geo.lng);
        fd.set("accuracy_m", geo.accuracy_m);
        fd.set("location_missing", geo.location_missing);
        fd.set("punched_at", new Date().toISOString());
        fd.set("day_shift", "1");
        if (staffShiftId) fd.set("staff_shift_id", staffShiftId);
        // selfPunch closes any open punch (event or shift). For clock-in it needs an event assignment.
        const result = await selfPunch(eventStaffId ?? staffShiftId ?? "", fd);
        if (result && typeof result === "object" && "clockedOutAt" in result && result.clockedOutAt) {
          const outAt = result.clockedOutAt as string;
          const ms = Number(result.durationMs ?? 0);
          setSummary(
            t("clockedOutAt", { time: formatClockTime(outAt, locale) }) +
              ". " +
              t("timeOnClock", { duration: formatDurationHoursMinutes(ms) }),
          );
        }
        router.refresh();
      } catch (e) {
        setErr(e instanceof Error ? e.message : t("punchFailed"));
      }
    });
  }

  const fixForm =
    showFixLink && (eventStaffId || staffShiftId) ? (
      <div>
        <button
          type="button"
          onClick={() => setFixing((v) => !v)}
          className="text-xs text-zinc-500 underline hover:text-zinc-700 dark:hover:text-zinc-300"
        >
          {t("forgotFix")}
        </button>
        {fixing && (
          <form
            action={async (fd) => {
              if (eventStaffId) fd.set("event_staff_id", eventStaffId);
              if (staffShiftId) fd.set("staff_shift_id", staffShiftId);
              await requestHoursChange(fd);
              setFixing(false);
              router.refresh();
            }}
            className="mt-2 space-y-2 rounded-lg border border-zinc-200 bg-white p-3 dark:border-white/10 dark:bg-zinc-900"
          >
            <label className="block">
              <span className="text-[10px] text-zinc-500">{t("correctCheckIn")}</span>
              <input type="datetime-local" name="check_in" className="input w-full py-1 text-sm" />
            </label>
            <label className="block">
              <span className="text-[10px] text-zinc-500">{t("correctCheckOut")}</span>
              <input type="datetime-local" name="check_out" className="input w-full py-1 text-sm" />
            </label>
            <input name="reason" placeholder={t("reasonOptional")} className="input w-full py-1 text-sm" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setFixing(false)} className="px-2 py-1 text-sm text-zinc-500">
                {t("cancel")}
              </button>
              <PendingSubmit
                pendingLabel={t("sending")}
                className="rounded-md bg-brand px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-60"
              >
                {t("request")}
              </PendingSubmit>
            </div>
          </form>
        )}
      </div>
    ) : null;

  if (!enabled) {
    return (
      <div className="space-y-2">
        <p className="text-sm text-zinc-500">
          {clockedInAt
            ? t("clockedInAt", { time: formatClockTime(clockedInAt, locale) })
            : t("timeClockOff")}
        </p>
        {fixForm}
      </div>
    );
  }

  if (mode === "none" || !punchTarget) {
    return (
      <div className="space-y-2">
        {summary && <p className="text-sm text-zinc-600 dark:text-zinc-300">{summary}</p>}
        {fixForm}
      </div>
    );
  }

  const isOut = mode === "out";
  const pendingLabel = isOut ? t("clockingOut") : t("clockingIn");
  const label = isOut ? t("clockOut") : t("clockIn");

  return (
    <div className="space-y-3">
      {isOut && (
        <div className="rounded-xl border border-emerald-600/30 bg-emerald-500/10 p-4">
          <p className="text-xs font-bold uppercase tracking-wide text-emerald-800 dark:text-emerald-200">
            {t("onTheClock")}
          </p>
          {coveredEventNames.length > 0 && (
            <p className="mt-1 text-sm font-semibold text-zinc-900 dark:text-white">
              {coveredEventNames.join(" · ")}
            </p>
          )}
          {clockedInAt && (
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-300">
              {t("clockedInAt", { time: formatClockTime(clockedInAt, locale) })}
              {runningLabel ? ` · ${runningLabel}` : ""}
            </p>
          )}
        </div>
      )}

      <button
        type="button"
        disabled={pending}
        onClick={onPunch}
        className={`w-full rounded-xl px-4 py-4 text-base font-bold text-white disabled:opacity-60 ${
          isOut
            ? "bg-zinc-800 hover:bg-zinc-900 dark:bg-zinc-200 dark:text-zinc-900 dark:hover:bg-white"
            : "bg-emerald-600 hover:bg-emerald-700"
        }`}
      >
        {pending ? pendingLabel : label}
      </button>

      {summary && <p className="text-sm text-zinc-600 dark:text-zinc-300">{summary}</p>}
      {err && <p className="text-sm text-red-600 dark:text-red-400">{err}</p>}
      {fixForm}
    </div>
  );
}
