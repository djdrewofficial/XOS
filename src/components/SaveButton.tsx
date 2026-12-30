"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { shouldFlashSaved } from "@/lib/saveButtonFlash";

/* Platform-wide save feedback: every server-action submit button shows
   "Saving…" while pending, then a brand-purple "✓ Saved" pulse for ~2s.
   Must be rendered inside the <form> it submits (useFormStatus).

   Optional `success`: when provided, only flash Saved if the latest submit
   succeeded. Omit it to keep the legacy behavior (any completed submit =
   Saved) used by most settings forms that throw on error. */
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

  useEffect(() => {
    if (pending) {
      wasPending.current = true;
      setSaved(false);
      return;
    }

    const finished = wasPending.current && !pending;
    wasPending.current = false;
    if (!finished) return;

    if (!shouldFlashSaved(success)) {
      setSaved(false);
      return;
    }

    setSaved(true);
    const t = setTimeout(() => setSaved(false), 2200);
    return () => clearTimeout(t);
  }, [pending, success]);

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
