"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { SAVE_BUTTON_FLASH_MS, shouldFlashSaved } from "@/lib/saveButtonFlash";

/* Platform-wide save feedback: every server-action submit button shows
   "Saving…" while pending, then a brand-purple "✓ Saved" pulse for ~2s.
   Must be rendered inside the <form> it submits (useFormStatus).

   Optional `success`: when provided, only flash Saved if the latest submit
   succeeded. Omit it to keep the legacy behavior (any completed submit =
   Saved) used by most settings forms that throw on error.

   The flash timer lives in a ref and is NOT cleared by the effect cleanup on
   dep changes — clearing it there left `saved` true forever (pointer-events-none
   Saved button) whenever `success` updated after pending, React Strict Mode
   re-ran the effect, or a revalidate remounted deps. Only a new submit or
   unmount cancels the timer. */
export default function SaveButton({
  children = "Save",
  className = "btn-primary",
  savedLabel = "Saved",
  disabled = false,
  success,
}: {
  children?: ReactNode;
  className?: string;
  savedLabel?: string;
  disabled?: boolean;
  /** When set, flash Saved only if true after pending ends. `false` suppresses it. */
  success?: boolean;
}) {
  const { pending } = useFormStatus();
  const [saved, setSaved] = useState(false);
  const wasPending = useRef(false);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function clearFlashTimer() {
    if (flashTimer.current != null) {
      clearTimeout(flashTimer.current);
      flashTimer.current = null;
    }
  }

  function startFlash() {
    clearFlashTimer();
    setSaved(true);
    flashTimer.current = setTimeout(() => {
      flashTimer.current = null;
      setSaved(false);
    }, SAVE_BUTTON_FLASH_MS);
  }

  useEffect(() => {
    if (pending) {
      wasPending.current = true;
      clearFlashTimer();
      setSaved(false);
      return;
    }

    if (wasPending.current) {
      wasPending.current = false;
      if (shouldFlashSaved(success)) startFlash();
      else {
        clearFlashTimer();
        setSaved(false);
      }
      return;
    }

    // Late failure signal after pending already cleared (success flipped false).
    if (success === false) {
      clearFlashTimer();
      setSaved(false);
    }
  }, [pending, success]);

  // Unmount only — do not clear the flash timer on ordinary effect re-runs.
  useEffect(() => () => clearFlashTimer(), []);

  if (pending) {
    return (
      <button disabled className={`${className} cursor-wait gap-2`}>
        <span className="inline-block size-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" />
        Saving…
      </button>
    );
  }

  if (saved) {
    return (
      <button
        type="button"
        className={`${className} pointer-events-none gap-1.5 saved-flash`}
        style={{ backgroundImage: "none", backgroundColor: "var(--color-brand, #4b328e)", color: "#fff" }}
      >
        <span className="text-base leading-none">✓</span> {savedLabel}
      </button>
    );
  }

  return (
    <button disabled={disabled} className={className}>
      {children}
    </button>
  );
}
