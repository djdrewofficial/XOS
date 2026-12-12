"use client";

import { useRef, useState, useTransition } from "react";
import { markStaff } from "@/app/(app)/events/actions";
import { crewStatusSteps, type StaffStatusInput } from "@/lib/crewGear/crewStatus";

/**
 * Compact status line: done steps as green ticks; next step is a button.
 * Notify / Confirm open a confirm dialog before stamping (and any send).
 */
export default function CrewStatusLine({
  eventId,
  staffId,
  status,
}: {
  eventId: string;
  staffId: string;
  status: StaffStatusInput;
}) {
  const steps = crewStatusSteps(status);
  const [pending, start] = useTransition();
  const [confirmStep, setConfirmStep] = useState<(typeof steps)[number] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // Blocks a second click that lands before React re-renders with pending=true.
  const inFlight = useRef(false);

  function runMark(step: (typeof steps)[number]) {
    if (!step.markField || inFlight.current) return;
    inFlight.current = true;
    setErr(null);
    start(async () => {
      try {
        await markStaff(eventId, staffId, step.markField!);
        setConfirmStep(null);
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Could not update status.");
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        {steps.map((step) => {
          if (step.done) {
            return (
              <span
                key={step.id}
                className="inline-flex items-center gap-0.5 rounded-md bg-emerald-500/15 px-1.5 py-0.5 font-semibold text-emerald-700 dark:text-emerald-300"
                title={step.at ? new Date(step.at).toLocaleString() : undefined}
              >
                ✓ {step.label}
              </span>
            );
          }
          if (step.isNext && step.markField) {
            return (
              <button
                key={step.id}
                type="button"
                disabled={pending}
                onClick={() => (step.needsConfirm ? setConfirmStep(step) : runMark(step))}
                className="rounded-md bg-brand/15 px-2 py-0.5 font-semibold text-brand hover:bg-brand/25 dark:text-brand-lighter"
              >
                {step.label}
              </button>
            );
          }
          return (
            <span key={step.id} className="px-1.5 py-0.5 text-zinc-400">
              {step.label}
            </span>
          );
        })}
      </div>
      {err && <p className="mt-1 text-[11px] text-red-600">{err}</p>}

      {confirmStep && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onClick={() => setConfirmStep(null)}>
          <div
            role="dialog"
            aria-label={`Confirm ${confirmStep.label}`}
            className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl dark:bg-zinc-950"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-bold text-zinc-900 dark:text-white">
              Mark as {confirmStep.label.toLowerCase()}?
            </h3>
            <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
              {confirmStep.id === "notified"
                ? "This records that they were told about the gig. No message is sent from here."
                : "This marks them confirmed and sends the Staff confirmed notification to whoever is set up for it in Notifications."}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={() => setConfirmStep(null)}>
                Cancel
              </button>
              <button
                type="button"
                disabled={pending}
                className="btn-primary px-3 py-1.5 text-xs"
                onClick={() => runMark(confirmStep)}
              >
                {pending ? "Saving…" : "Confirm"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
