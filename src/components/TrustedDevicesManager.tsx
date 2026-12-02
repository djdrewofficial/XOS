"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { revokeAllTrustedDevices, revokeTrustedDevice } from "@/app/(app)/account/trustedDeviceActions";
import { bcp47 } from "@/lib/locale";
import { TRUSTED_DEVICE_TTL_SEC, type TrustedDeviceSummary } from "@/lib/trustedDevice";

function formatWhen(
  iso: string | null,
  locale: string,
  labels: { never: string; unknown: string },
): string {
  if (!iso) return labels.never;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return labels.unknown;
  return d.toLocaleString(bcp47(locale), { dateStyle: "medium", timeStyle: "short" });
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
  const t = useTranslations("trustedDevices");
  const locale = useLocale();
  const labels = { never: t("never"), unknown: t("unknown") };
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!ready) {
    return (
      <div className="rounded-lg border border-amber-300/70 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100">
        <p className="mb-1 font-semibold">{t("setupNeeded")}</p>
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
        {t("intro", { days })}
      </p>
      {devices.length === 0 ? (
        <p className="text-sm text-zinc-500">{t("none")}</p>
      ) : (
        <ul className="space-y-3">
          {devices.map((device) => (
            <li key={device.id} className="rounded-lg border border-zinc-200 p-3 dark:border-white/10">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-zinc-800 dark:text-zinc-100">
                    {device.name}
                    {device.current ? (
                      <span className="ml-2 text-xs font-medium text-brand dark:text-brand-lighter">{t("thisBrowser")}</span>
                    ) : null}
                  </p>
                  <p className="mt-1 text-xs text-zinc-500">
                    {t("meta", {
                      added: formatWhen(device.createdAt, locale, labels),
                      lastUsed: formatWhen(device.lastUsedAt, locale, labels),
                      expires: formatWhen(device.expiresAt, locale, labels),
                    })}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void revokeOne(device.id)}
                  disabled={busy !== null}
                  className="text-xs font-semibold text-red-600 hover:underline disabled:opacity-50 dark:text-red-400"
                >
                  {busy === device.id ? t("revoking") : t("revoke")}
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
          {busy === "all" ? t("revoking") : t("revokeAll")}
        </button>
      )}
      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}
