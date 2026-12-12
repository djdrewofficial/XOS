"use client";

import { useMemo, useRef, useState, useTransition } from "react";
import { assignCaseToRequirement } from "@/app/(app)/events/gearActions";
import type { CasePickerRow } from "@/lib/crewGear/availability";

export default function AssignCasePicker({
  eventId,
  requirementId,
  gearTypeName,
  cases,
  canOverride,
  onClose,
}: {
  eventId: string;
  requirementId: string;
  gearTypeName: string;
  cases: CasePickerRow[];
  canOverride: boolean;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [qr, setQr] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const inFlight = useRef(false);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return cases;
    return cases.filter(
      (c) =>
        c.name.toLowerCase().includes(needle) ||
        (c.qr_code ?? "").toLowerCase().includes(needle),
    );
  }, [cases, q]);

  function matchQr() {
    const want = qr.trim().toLowerCase();
    if (!want) return;
    const hit = cases.find((c) => (c.qr_code ?? "").toLowerCase() === want);
    if (hit) {
      setSelected(hit.id);
      setErr(null);
    } else {
      setErr("No case matches that code.");
    }
  }

  function submit() {
    if (!selected) return;
    const row = cases.find((c) => c.id === selected);
    if (!row) return;
    if (!row.pickable && !canOverride) {
      setErr("That case is not available.");
      return;
    }
    if (row.blocked && canOverride && !overrideReason.trim()) {
      setErr("Enter a reason to override.");
      return;
    }
    if (inFlight.current) return;
    inFlight.current = true;
    setErr(null);
    const needsOverride = row.blocked;
    start(async () => {
      try {
        await assignCaseToRequirement(eventId, requirementId, selected, {
          overrideReason: needsOverride ? overrideReason.trim() || undefined : undefined,
        });
        onClose();
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Could not assign case.");
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-label={`Assign case for ${gearTypeName}`}
        className="flex max-h-[90vh] w-full max-w-lg flex-col rounded-t-2xl bg-white shadow-xl dark:bg-zinc-950 sm:rounded-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3 dark:border-white/10">
          <div>
            <h3 className="text-base font-bold text-zinc-900 dark:text-white">Assign case</h3>
            <p className="text-xs text-zinc-500">{gearTypeName}</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg px-2 py-1 text-zinc-400" aria-label="Close">
            ✕
          </button>
        </div>

        <div className="space-y-3 overflow-y-auto p-4">
          <div>
            <label className="label-xs">Search</label>
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Name or QR"
              className="input w-full"
            />
          </div>
          <div className="flex gap-2">
            <div className="min-w-0 flex-1">
              <label className="label-xs">Scan or enter QR</label>
              <input
                value={qr}
                onChange={(e) => setQr(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), matchQr())}
                placeholder="XS-…"
                className="input w-full"
              />
            </div>
            <button type="button" className="btn-ghost mt-5 px-3 text-xs" onClick={matchQr}>
              Match
            </button>
          </div>

          <ul className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
            {filtered.map((c) => {
              const blocked = c.blocked;
              return (
                <li key={c.id}>
                  <label
                    className={`flex cursor-pointer items-start gap-3 py-2.5 ${blocked && !canOverride ? "opacity-50" : ""}`}
                  >
                    <input
                      type="radio"
                      name="case"
                      className="mt-1"
                      disabled={blocked && !canOverride}
                      checked={selected === c.id}
                      onChange={() => setSelected(c.id)}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold text-zinc-900 dark:text-white">{c.name}</div>
                      <div className="text-[11px] text-zinc-500">
                        {c.contents_qty} units
                        {c.qr_code ? ` · ${c.qr_code}` : ""}
                      </div>
                      {c.takenBy && (
                        <div className="mt-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                          Taken by {c.takenBy.event_name}
                        </div>
                      )}
                      {c.overdue && (
                        <div className="mt-0.5 text-[11px] font-semibold text-red-600 dark:text-red-400">
                          Not checked in (overdue)
                        </div>
                      )}
                      {c.notCheckedIn && !c.overdue && (
                        <div className="mt-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                          Still checked out elsewhere
                        </div>
                      )}
                    </div>
                  </label>
                </li>
              );
            })}
            {filtered.length === 0 && (
              <li className="py-4 text-sm text-zinc-500">No cases of this type yet. Label them in Equipment.</li>
            )}
          </ul>

          {canOverride && selected && cases.find((c) => c.id === selected && c.blocked) && (
            <div>
              <label className="label-xs">Override reason (required)</label>
              <input
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                className="input w-full"
                placeholder="Why this case can be used anyway"
              />
            </div>
          )}

          {err && <p className="text-xs text-red-600">{err}</p>}
        </div>

        <div className="flex justify-end gap-2 border-t border-zinc-200 px-4 py-3 dark:border-white/10">
          <button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            disabled={!selected || pending}
            className="btn-primary px-3 py-1.5 text-xs"
            onClick={submit}
          >
            {pending ? "Assigning…" : "Assign"}
          </button>
        </div>
      </div>
    </div>
  );
}
