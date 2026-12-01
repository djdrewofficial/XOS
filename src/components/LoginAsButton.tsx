"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { startStaffImpersonation } from "@/app/(app)/staff/employees/impersonationActions";

/** Office-only "Log in as" control for an employee who already has a staff login. */
export default function LoginAsButton({
  employeeId,
  unavailableReason,
  landing = "/",
}: {
  employeeId: string;
  /** When set, the button is disabled and this reason is shown. */
  unavailableReason?: string | null;
  landing?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  if (unavailableReason) {
    return (
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{unavailableReason}</p>
    );
  }

  function run() {
    setError(null);
    startTransition(async () => {
      const result = await startStaffImpersonation(employeeId);
      if (!result.ok) {
        setError(result.error ?? "Couldn't start Log in as.");
        return;
      }
      router.push(landing);
      router.refresh();
    });
  }

  return (
    <div className="space-y-2">
      <button
        type="button"
        disabled={pending}
        onClick={run}
        className="btn-primary px-4 py-1.5 text-xs disabled:opacity-50"
      >
        {pending ? "Opening…" : "Log in as this employee"}
      </button>
      <p className="text-xs text-zinc-500 dark:text-zinc-400">
        Opens XOS as this employee so you can check what they see. Does not use their password, passkey, or 2FA.
        Outbound messages and login changes stay blocked until you return.
      </p>
      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}
