"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  decidePrepSong,
  prepareExportPayload,
  rematchPrep,
  startOrSelectPrepRun,
} from "@/app/(app)/prep/[eventId]/actions";

type Candidate = {
  trackId: string;
  score: number;
  rank: number;
  relativePath: string;
  bpm: number | null;
  durationMs: number | null;
  versionLabel: string | null;
  playCountSerato?: number;
  lastPlayedAt?: string | null;
};

type Song = {
  planningSongId: string;
  title: string;
  artist: string | null;
  mustPlay: boolean;
  doNotPlay: boolean;
  durationMs: number | null;
  decision: "pick" | "skip" | "missing" | null;
  selectedTrackId: string | null;
  candidates: Candidate[];
};

type Section = {
  sectionId: string;
  name: string;
  sortOrder: number;
  missingCount: number;
  songs: Song[];
};

function fmtDur(ms: number | null) {
  if (ms == null || ms <= 0) return "—";
  const s = Math.round(ms / 1000);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function fmtLastPlayed(iso: string | null | undefined) {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export default function PrepBoard({
  eventId,
  eventName,
  devices,
  selectedDeviceId,
  prepRunId,
  sections,
}: {
  eventId: string;
  eventName: string;
  devices: { id: string; label: string }[];
  selectedDeviceId: string | null;
  prepRunId: string | null;
  sections: Section[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [activeSection, setActiveSection] = useState<string | "missing">(
    sections[0]?.sectionId ?? "missing",
  );
  const [message, setMessage] = useState<string | null>(null);
  const [exportJson, setExportJson] = useState<string | null>(null);
  const [crateName, setCrateName] = useState(eventName.trim() || "XOS Prep");
  const [copiedRunId, setCopiedRunId] = useState(false);

  const totalMissing = useMemo(
    () => sections.reduce((n, s) => n + s.missingCount, 0),
    [sections],
  );

  const visibleSongs = useMemo(() => {
    if (activeSection === "missing") {
      return sections.flatMap((s) =>
        s.songs
          .filter(
            (song) =>
              !song.doNotPlay &&
              (song.decision === "missing" || (!song.decision && song.candidates.length === 0)),
          )
          .map((song) => ({ ...song, sectionName: s.name })),
      );
    }
    const sec = sections.find((s) => s.sectionId === activeSection);
    return (sec?.songs ?? [])
      .filter((s) => !s.doNotPlay)
      .map((song) => ({ ...song, sectionName: sec?.name ?? "" }));
  }, [activeSection, sections]);

  if (!devices.length) {
    return (
      <div className="rounded-lg border border-zinc-200 p-6 text-sm dark:border-white/10">
        No paired computers. Pair a Mac under{" "}
        <a href="/account/library" className="text-brand underline">
          My Account → Music Library
        </a>
        , scan your folders, then come back here.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs text-zinc-500">
            Computer
            <select
              className="input ml-2"
              value={selectedDeviceId ?? ""}
              onChange={(e) => {
                const id = e.target.value;
                start(async () => {
                  await startOrSelectPrepRun(eventId, id);
                  router.push(`/prep/${eventId}?device=${id}`);
                  router.refresh();
                });
              }}
            >
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>
          {selectedDeviceId && (
            <button
              type="button"
              className="btn-ghost px-3 py-2 text-xs"
              disabled={pending}
              onClick={() => {
                start(async () => {
                  const { prepRunId: id } = await startOrSelectPrepRun(eventId, selectedDeviceId);
                  setMessage("Matches regenerated.");
                  router.push(`/prep/${eventId}?device=${selectedDeviceId}&run=${id}`);
                  router.refresh();
                });
              }}
            >
              {prepRunId ? "Regenerate matches" : "Run matching"}
            </button>
          )}
          {prepRunId && (
            <button
              type="button"
              className="btn-ghost px-3 py-2 text-xs"
              disabled={pending}
              onClick={() => {
                start(async () => {
                  await rematchPrep(eventId, prepRunId);
                  setMessage("Matches refreshed.");
                  router.refresh();
                });
              }}
            >
              Refresh
            </button>
          )}
          {prepRunId && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-500">
              <span className="whitespace-nowrap">Prep run</span>
              <code className="max-w-[14rem] truncate rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-700 dark:bg-white/10 dark:text-zinc-200 sm:max-w-none">
                {prepRunId}
              </code>
              <button
                type="button"
                className="btn-ghost px-2 py-1 text-xs"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(prepRunId);
                    setCopiedRunId(true);
                    setTimeout(() => setCopiedRunId(false), 1500);
                  } catch {
                    setMessage("Could not copy prep run ID.");
                  }
                }}
              >
                {copiedRunId ? "Copied" : "Copy"}
              </button>
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs text-zinc-500">
            Crate name
            <input
              className="input ml-2 w-44 sm:w-56"
              value={crateName}
              onChange={(e) => setCrateName(e.target.value)}
              placeholder={eventName || "XOS Prep"}
              maxLength={120}
            />
          </label>
          <button
            type="button"
            className="btn-primary px-4 py-2 text-sm"
            disabled={pending || !prepRunId}
            onClick={() => {
              if (!prepRunId) return;
              const name = crateName.trim() || eventName.trim() || "XOS Prep";
              start(async () => {
                const payload = await prepareExportPayload(
                  eventId,
                  prepRunId,
                  "serato_crate",
                  name,
                );
                setExportJson(JSON.stringify(payload, null, 2));
                setMessage(
                  `Export ready (${payload.selections.length} tracks). Paste into the Mac app or use the app’s Export pull.`,
                );
              });
            }}
          >
            Export to Serato crate
          </button>
          <button
            type="button"
            className="btn-ghost px-4 py-2 text-sm"
            disabled={pending || !prepRunId}
            onClick={() => {
              if (!prepRunId) return;
              const name = crateName.trim() || eventName.trim() || "XOS Prep";
              start(async () => {
                const payload = await prepareExportPayload(eventId, prepRunId, "m3u8", name);
                setExportJson(JSON.stringify(payload, null, 2));
                setMessage(`m3u8 export ready (${payload.selections.length} tracks).`);
              });
            }}
          >
            Export m3u8
          </button>
        </div>
      </div>

      {message && <p className="text-sm text-zinc-600 dark:text-zinc-300">{message}</p>}

      <div className="flex flex-col md:flex-row gap-4">
        <nav className="md:w-44 shrink-0 space-y-1">
          {sections.map((s) => (
            <button
              key={s.sectionId}
              type="button"
              onClick={() => setActiveSection(s.sectionId)}
              className={`block w-full rounded-lg px-3 py-2 text-left text-sm ${
                activeSection === s.sectionId
                  ? "bg-brand/10 text-brand dark:text-brand-lighter"
                  : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-white/5"
              }`}
            >
              {s.name}
              {s.missingCount > 0 ? (
                <span className="ml-1 text-xs text-amber-600">({s.missingCount})</span>
              ) : null}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setActiveSection("missing")}
            className={`block w-full rounded-lg px-3 py-2 text-left text-sm ${
              activeSection === "missing"
                ? "bg-amber-500/10 text-amber-700 dark:text-amber-300"
                : "text-amber-700 dark:text-amber-300"
            }`}
          >
            Missing ({totalMissing})
          </button>
        </nav>

        <div className="min-w-0 flex-1 divide-y divide-zinc-200 dark:divide-white/10 rounded-lg border border-zinc-200 dark:border-white/10">
          {!prepRunId && (
            <div className="p-6 text-sm text-zinc-500">
              Choose a computer and click <strong>Run matching</strong> to score local files against this event&apos;s requests.
            </div>
          )}
          {prepRunId && visibleSongs.length === 0 && (
            <div className="p-6 text-sm text-zinc-500">No songs in this view.</div>
          )}
          {visibleSongs.map((song) => (
            <div key={song.planningSongId} className="p-4">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="font-semibold text-sm">{song.title}</span>
                <span className="text-xs text-zinc-500">{song.artist}</span>
                {song.mustPlay && (
                  <span className="text-[10px] uppercase tracking-wide text-brand">Must-play</span>
                )}
                {"sectionName" in song && activeSection === "missing" && (
                  <span className="text-[10px] text-zinc-400">{song.sectionName}</span>
                )}
              </div>
              {song.candidates.length === 0 ? (
                <div className="mt-2 text-xs text-amber-600">No local file found on this computer</div>
              ) : (
                <ul className="mt-2 space-y-2">
                  {song.candidates.map((c) => {
                    const picked = song.selectedTrackId === c.trackId && song.decision === "pick";
                    const skipped = song.decision === "skip";
                    const lastPlayed = fmtLastPlayed(c.lastPlayedAt);
                    const plays = c.playCountSerato ?? 0;
                    return (
                      <li
                        key={c.trackId}
                        className="flex flex-wrap items-center gap-2 border-t border-zinc-100 pt-2 text-xs dark:border-white/5"
                      >
                        <span className="font-mono flex-1 min-w-[12rem] break-all">{c.relativePath}</span>
                        <span className="text-zinc-500">
                          Score {Math.round(c.score)}
                          {c.bpm != null ? ` · ${c.bpm} BPM` : ""}
                          {` · ${fmtDur(c.durationMs)}`}
                          {c.versionLabel && c.versionLabel !== "unknown"
                            ? ` · ${c.versionLabel}`
                            : ""}
                          {plays > 0 ? ` · ${plays} Serato play${plays === 1 ? "" : "s"}` : ""}
                          {lastPlayed ? ` · last ${lastPlayed}` : ""}
                        </span>
                        <button
                          type="button"
                          className={`rounded-full border px-2.5 py-0.5 ${
                            picked
                              ? "border-brand bg-brand/10 text-brand"
                              : "border-zinc-300 dark:border-white/20"
                          }`}
                          disabled={pending || !prepRunId}
                          onClick={() => {
                            start(async () => {
                              await decidePrepSong(
                                eventId,
                                prepRunId!,
                                song.planningSongId,
                                "pick",
                                c.trackId,
                              );
                              router.refresh();
                            });
                          }}
                        >
                          Pick
                        </button>
                        <button
                          type="button"
                          className={`rounded-full border px-2.5 py-0.5 ${
                            skipped
                              ? "border-zinc-500 bg-zinc-100 dark:bg-white/10"
                              : "border-zinc-300 dark:border-white/20"
                          }`}
                          disabled={pending || !prepRunId}
                          onClick={() => {
                            start(async () => {
                              await decidePrepSong(
                                eventId,
                                prepRunId!,
                                song.planningSongId,
                                "skip",
                                null,
                              );
                              router.refresh();
                            });
                          }}
                        >
                          Skip
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ))}
        </div>
      </div>

      {exportJson && (
        <details className="rounded-lg border border-zinc-200 p-3 text-xs dark:border-white/10">
          <summary className="cursor-pointer text-zinc-500">Export payload (for Mac app)</summary>
          <pre className="mt-2 overflow-auto max-h-64 whitespace-pre-wrap">{exportJson}</pre>
        </details>
      )}
    </div>
  );
}
