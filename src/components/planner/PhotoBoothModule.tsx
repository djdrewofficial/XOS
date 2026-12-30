"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faCheck,
  faCamera,
  faImages,
  faUpRightFromSquare,
  faCircleCheck,
} from "@fortawesome/free-solid-svg-icons";
import { loadPhotoBooth, selectBackdrop } from "@/app/portal/plan/[eventId]/actions";
import type { BoothBackdrop, BoothDesign } from "@/app/portal/plan/[eventId]/plannerActionTypes";
import {
  DEFAULT_PHOTOBOOTH_DESIGNS_LABEL,
  DEFAULT_PHOTOBOOTH_DESIGNS_URL,
} from "@/lib/photoboothDesignsLink";

function fmtDate(iso: string | null): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  } catch {
    return "";
  }
}

export default function PhotoBoothModule({
  eventId,
  canEdit,
  isStaff,
}: {
  eventId: string;
  canEdit: boolean;
  isStaff: boolean;
}) {
  const [backdrops, setBackdrops] = useState<BoothBackdrop[]>([]);
  const [backdropId, setBackdropId] = useState<string | null>(null);
  const [design, setDesign] = useState<BoothDesign | null>(null);
  const [pickedBy, setPickedBy] = useState<string | null>(null);
  const [pickedAt, setPickedAt] = useState<string | null>(null);
  const [designsUrl, setDesignsUrl] = useState<string | null>(DEFAULT_PHOTOBOOTH_DESIGNS_URL);
  const [designsLabel, setDesignsLabel] = useState(DEFAULT_PHOTOBOOTH_DESIGNS_LABEL);

  const [, startSave] = useTransition();

  const refreshSelection = useCallback(async () => {
    const pb = await loadPhotoBooth(eventId);
    setBackdrops(pb.backdrops);
    setBackdropId(pb.selection?.backdrop_id ?? null);
    setDesign(pb.selection?.design ?? null);
    setPickedBy(pb.selection?.picked_by_name ?? null);
    setPickedAt(pb.selection?.updated_at ?? null);
    setDesignsUrl(pb.designsUrl);
    setDesignsLabel(pb.designsLabel || DEFAULT_PHOTOBOOTH_DESIGNS_LABEL);
  }, [eventId]);

  useEffect(() => {
    let alive = true;
    (async () => {
      const pb = await loadPhotoBooth(eventId);
      if (!alive) return;
      setBackdrops(pb.backdrops);
      setBackdropId(pb.selection?.backdrop_id ?? null);
      setDesign(pb.selection?.design ?? null);
      setPickedBy(pb.selection?.picked_by_name ?? null);
      setPickedAt(pb.selection?.updated_at ?? null);
      setDesignsUrl(pb.designsUrl);
      setDesignsLabel(pb.designsLabel || DEFAULT_PHOTOBOOTH_DESIGNS_LABEL);
    })();
    return () => {
      alive = false;
    };
  }, [eventId]);

  function chooseBackdrop(b: BoothBackdrop) {
    if (!canEdit) return;
    setBackdropId(b.id);
    startSave(async () => {
      await selectBackdrop(eventId, b.id);
      await refreshSelection();
    });
  }

  return (
    <div className="space-y-8">
      <div className="inline-flex items-center gap-2 rounded-full bg-brand/10 px-3 py-1 text-xs font-medium text-brand dark:text-brand-lighter">
        <FontAwesomeIcon icon={faCamera} /> Pick your backdrop — designs open on our website
      </div>

      {/* Prior in-app pick (legacy TemplatesBooth) — still shown if one exists. */}
      {design && (
        <div
          className={`flex items-center gap-3 rounded-2xl border p-3 ${
            isStaff
              ? "border-brand/40 bg-brand/[0.06] dark:border-brand-light/40"
              : "border-emerald-200 bg-emerald-50 dark:border-emerald-500/20 dark:bg-emerald-500/10"
          }`}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={design.src}
            alt=""
            className="h-16 w-12 shrink-0 rounded-lg border border-white/40 bg-white object-contain"
          />
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-semibold text-zinc-800 dark:text-zinc-100">
              <FontAwesomeIcon
                icon={faCircleCheck}
                className={isStaff ? "mr-1.5 text-brand dark:text-brand-lighter" : "mr-1.5 text-emerald-500"}
              />
              {isStaff ? "Couple's chosen design" : "Your chosen design"}
            </p>
            <p className="text-zinc-500 dark:text-zinc-400">
              {pickedBy ? `Picked by ${pickedBy}` : "Selected"}
              {pickedAt && ` · ${fmtDate(pickedAt)}`}
              {design.no_of_images ? ` · ${design.no_of_images}` : ""}
            </p>
          </div>
          {design.post_url && (
            <a
              href={design.post_url}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 text-xs font-semibold text-brand hover:underline dark:text-brand-lighter"
            >
              View <FontAwesomeIcon icon={faUpRightFromSquare} className="ml-0.5" />
            </a>
          )}
        </div>
      )}

      {/* ── Backdrop gallery ── */}
      <section>
        <h3 className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-brand dark:text-brand-lighter">
          <FontAwesomeIcon icon={faImages} /> Backdrop
          {backdropId && <span className="text-zinc-400">· selected</span>}
        </h3>
        {backdrops.length === 0 ? (
          <p className="rounded-xl border border-dashed border-zinc-300 p-6 text-center text-sm text-zinc-400 dark:border-white/10">
            No backdrops available yet — check back soon!
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            {backdrops.map((b) => {
              const sel = b.id === backdropId;
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => chooseBackdrop(b)}
                  disabled={!canEdit}
                  className={`group relative overflow-hidden rounded-2xl border-2 text-left transition disabled:cursor-default ${
                    sel
                      ? "border-brand ring-2 ring-brand/30"
                      : "border-zinc-200 hover:border-brand/50 dark:border-white/10"
                  }`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={b.image_url} alt={b.name} className="h-44 w-full object-cover" />
                  {sel && (
                    <span className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-brand text-white shadow">
                      <FontAwesomeIcon icon={faCheck} />
                    </span>
                  )}
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent p-2">
                    <p className="truncate text-xs font-semibold text-white">{b.name}</p>
                    {b.category && <p className="truncate text-[10px] text-white/70">{b.category}</p>}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* ── Designs CTA (opens website — no TemplatesBooth embed) ── */}
      <section>
        <h3 className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-brand dark:text-brand-lighter">
          <FontAwesomeIcon icon={faCamera} /> Photo-strip design
        </h3>
        {designsUrl ? (
          <div className="rounded-2xl border border-brand/20 bg-gradient-to-br from-brand/[0.06] to-transparent p-6 text-center dark:border-brand-light/20">
            <p className="mx-auto mb-4 max-w-md text-sm text-zinc-600 dark:text-zinc-300">
              Browse our photo-strip layouts on the website, then tell your planner which one you love.
            </p>
            <a
              href={designsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-primary inline-flex items-center gap-2 px-5 py-2.5 text-sm"
            >
              {designsLabel || DEFAULT_PHOTOBOOTH_DESIGNS_LABEL}
              <FontAwesomeIcon icon={faUpRightFromSquare} className="text-xs opacity-90" />
            </a>
          </div>
        ) : (
          <p className="rounded-xl border border-dashed border-zinc-300 p-6 text-center text-sm text-zinc-400 dark:border-white/10">
            Design browsing link isn&apos;t set yet
            {isStaff ? " — add it under Settings → Photo Booth." : "."}
          </p>
        )}
      </section>
    </div>
  );
}
