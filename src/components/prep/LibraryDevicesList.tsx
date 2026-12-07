"use client";

import { useTransition } from "react";
import { revokeLibraryDevice } from "@/app/(app)/settings/library/actions";

export type LibraryDeviceRow = {
  id: string;
  label: string;
  hostname: string | null;
  appVersion: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  ownerName: string | null;
};

export default function LibraryDevicesList({
  devices,
  showOwner,
}: {
  devices: LibraryDeviceRow[];
  showOwner: boolean;
}) {
  const [pending, start] = useTransition();

  if (!devices.length) {
    return <p className="text-sm text-zinc-500">No paired computers yet.</p>;
  }

  return (
    <ul className="divide-y divide-zinc-200 dark:divide-white/10 rounded-lg border border-zinc-200 dark:border-white/10">
      {devices.map((d) => (
        <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
          <div>
            <div className="font-medium">
              {d.label}
              {d.revokedAt && (
                <span className="ml-2 text-xs font-normal text-red-600">Revoked</span>
              )}
            </div>
            <div className="text-xs text-zinc-500">
              {showOwner && d.ownerName ? `${d.ownerName} · ` : ""}
              {d.hostname || "hostname unknown"}
              {d.appVersion ? ` · v${d.appVersion}` : ""}
              {d.lastSeenAt ? ` · last seen ${new Date(d.lastSeenAt).toLocaleString()}` : ""}
            </div>
          </div>
          {!d.revokedAt && (
            <button
              type="button"
              className="btn-ghost px-3 py-1.5 text-xs text-red-600"
              disabled={pending}
              onClick={() => {
                if (!confirm(`Revoke “${d.label}”? The Mac app will need a new pairing code.`)) return;
                start(async () => {
                  await revokeLibraryDevice(d.id);
                });
              }}
            >
              Revoke
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
