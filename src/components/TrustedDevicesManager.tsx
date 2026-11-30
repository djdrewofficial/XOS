"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { revokeAllTrustedDevices, revokeTrustedDevice } from "@/app/(app)/account/trustedDeviceActions";
import { TRUSTED_DEVICE_TTL_SEC, type TrustedDeviceSummary } from "@/lib/trustedDevice";

function formatWhen(iso: string | null): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Unknown";
  return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

const days = Math.round(TRUSTED_DEVICE_TTL_SEC / (24 * 60 * 60));

export default function TrustedDevicesManager({
  ready,
  devices,
}: {
  ready: boolean;
  devices: TrustedDeviceSummary[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!ready) {
    return (
      <div className="rounded-lg border border-amber-300/70 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100">
        <p className="mb-1 font-semibold">One-time setup needed</p>
        <p>
          Run migration{" "}
          <code className="rounded bg-black/5 px-1.5 py-0.5 dark:bg-white/10">00243_staff_trusted_devices.sql</code>{" "}
          in the Supabase SQL editor, then refresh.
        </p>
      </div>
    );
  }

  async function revokeOne(id: string) {
    setError(null);
    setBusy(id);
    const result = await revokeTrustedDevice(id);
    setBusy(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    router.refresh();
  }

  async function revokeAll() {
    setError(null);
    setBusy("all");
    const result = await revokeAllTrustedDevices();
    setBusy(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        Browsers you chose to remember skip the passkey or code prompt for {days} days. Sign-out keeps the
        memory; revoke here to end it right away. A new or unknown browser still has to verify.
      </p>
      {devices.length === 0 ? (
        <p className="text-sm text-zinc-500">No remembered devices yet. You will see the choice after you verify on the next sign-in.</p>
      ) : (
        <ul className="space-y-3">
          {devices.map((device) => (
            <li key={device.id} className="rounded-lg border border-zinc-200 p-3 dark:border-white/10">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-zinc-800 dark:text-zinc-100">
                    {device.name}
                    {device.current ? (
                      <span className="ml-2 text-xs font-medium text-brand dark:text-brand-lighter">This browser</span>
                    ) : null}
                  </p>
                  <p className="mt-1 text-xs text-zinc-500">
                    Added {formatWhen(device.createdAt)} · Last used {formatWhen(device.lastUsedAt)} · Expires{" "}
                    {formatWhen(device.expiresAt)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void revokeOne(device.id)}
                  disabled={busy !== null}
                  className="text-xs font-semibold text-red-600 hover:underline disabled:opacity-50 dark:text-red-400"
                >
                  {busy === device.id ? "Revoking…" : "Revoke"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {devices.length > 0 && (
        <button
          type="button"
          onClick={() => void revokeAll()}
          disabled={busy !== null}
          className="text-xs font-semibold text-zinc-600 hover:underline disabled:opacity-50 dark:text-zinc-400"
        >
          {busy === "all" ? "Revoking…" : "Revoke all remembered devices"}
        </button>
      )}
      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}
