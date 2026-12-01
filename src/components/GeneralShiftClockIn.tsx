"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { selfPunchGeneralShift } from "@/app/(app)/time-clock/actions";
import type { StaffHomeWorkType } from "@/lib/staffHomeLoader";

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

/** Few-tap clock-in for warehouse / errands (no fake event). */
export default function GeneralShiftClockIn({
  enabled = true,
  workTypes,
  workTypesAvailable,
  onCancel,
}: {
  enabled?: boolean;
  workTypes: StaffHomeWorkType[];
  workTypesAvailable: boolean;
  onCancel?: () => void;
}) {
  const router = useRouter();
  const [workTypeId, setWorkTypeId] = useState(workTypes[0]?.id ?? "");
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();

  if (!enabled) {
    return <p className="text-sm text-zinc-500">Time clock off</p>;
  }

  if (!workTypesAvailable) {
    return (
      <div className="rounded-xl border border-dashed border-zinc-300 p-4 text-sm text-zinc-600 dark:border-white/15 dark:text-zinc-300">
        General shifts need a one-time setup (work types migration). Ask the office to apply it, then
        you can clock in for warehouse or errands here.
        {onCancel && (
          <button type="button" onClick={onCancel} className="mt-2 block text-xs underline">
            Back to event clock-in
          </button>
        )}
      </div>
    );
  }

  if (workTypes.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-zinc-300 p-4 text-sm text-zinc-600 dark:border-white/15">
        No work types are set up yet. Ask the office to add Warehouse / Errands in Settings → Work Types.
      </div>
    );
  }

  function onPunch() {
    if (!workTypeId) {
      setErr("Pick what you are working on.");
      return;
    }
    setErr(null);
    start(async () => {
      try {
        const geo = await readGeo();
        const fd = new FormData();
        fd.set("work_type_id", workTypeId);
        if (note.trim()) fd.set("note", note.trim());
        fd.set("lat", geo.lat);
        fd.set("lng", geo.lng);
        fd.set("accuracy_m", geo.accuracy_m);
        fd.set("location_missing", geo.location_missing);
        fd.set("punched_at", new Date().toISOString());
        await selfPunchGeneralShift(fd);
        router.refresh();
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Punch failed.");
      }
    });
  }

  return (
    <div className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-white/10 dark:bg-zinc-950">
      <div>
        <p className="text-[10px] font-bold uppercase tracking-wide text-zinc-500">What are you working on?</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {workTypes.map((wt) => {
            const active = wt.id === workTypeId;
            return (
              <button
                key={wt.id}
                type="button"
                onClick={() => setWorkTypeId(wt.id)}
                className={`rounded-lg px-3 py-2 text-sm font-semibold transition-colors ${
                  active
                    ? "bg-emerald-600 text-white"
                    : "border border-zinc-200 text-zinc-700 hover:border-brand dark:border-white/15 dark:text-zinc-200"
                }`}
              >
                {wt.name}
              </button>
            );
          })}
        </div>
      </div>
      <label className="block">
        <span className="text-[10px] font-bold uppercase tracking-wide text-zinc-500">Note (optional)</span>
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="e.g. buying dry ice"
          className="input mt-1 w-full py-2 text-sm"
          maxLength={200}
        />
      </label>
      <button
        type="button"
        disabled={pending || !workTypeId}
        onClick={onPunch}
        className="w-full rounded-xl bg-emerald-600 px-4 py-4 text-base font-bold text-white hover:bg-emerald-700 disabled:opacity-60"
      >
        {pending ? "Clocking in…" : "Clock in"}
      </button>
      {onCancel && (
        <button type="button" onClick={onCancel} className="w-full text-center text-xs text-zinc-500 underline">
          Back to event clock-in
        </button>
      )}
      {err && <p className="text-sm text-red-600 dark:text-red-400">{err}</p>}
    </div>
  );
}
