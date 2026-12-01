"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { endStaffImpersonation } from "@/app/(app)/staff/employees/impersonationActions";

/** Persistent chrome while an office admin is viewing XOS as another employee. */
export default function ImpersonationBanner({
  targetLabel,
  actorLabel,
}: {
  targetLabel: string;
  actorLabel: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function exit() {
    setError(null);
    startTransition(async () => {
      const result = await endStaffImpersonation();
      if (!result.ok) {
        setError(result.error ?? "Couldn't return to your account.");
        return;
      }
      router.push("/");
      router.refresh();
    });
  }

  return (
    <div
      className="flex flex-wrap items-center gap-2 border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-100"
      role="status"
    >
      <span className="rounded bg-amber-600 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
        Log in as
      </span>
      <p className="min-w-0 flex-1">
        Viewing as <span className="font-semibold">{targetLabel}</span>
        <span className="text-amber-800/80 dark:text-amber-200/80">
          {" "}
          (signed in as you: {actorLabel}). Outbound email, SMS, contracts, schedule sends, and login changes are blocked.
        </span>
      </p>
      <button
        type="button"
        onClick={exit}
        disabled={pending}
        className="rounded-md bg-amber-700 px-3 py-1 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-50 dark:bg-amber-600 dark:hover:bg-amber-500"
      >
        {pending ? "Returning…" : "Return to my account"}
      </button>
      {error && <p className="w-full text-xs text-red-700 dark:text-red-300">{error}</p>}
    </div>
  );
}
