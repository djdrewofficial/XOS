"use client";

import { useState, useTransition } from "react";
import { generateLibraryPairingCode } from "@/app/(app)/settings/library/actions";

export default function LibraryPairingPanel() {
  const [label, setLabel] = useState("Studio MacBook");
  const [code, setCode] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 items-end">
        <label className="block text-xs text-zinc-500">
          Device label
          <input
            className="input mt-1 block w-56"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            maxLength={120}
          />
        </label>
        <button
          type="button"
          className="btn-primary px-4 py-2 text-sm"
          disabled={pending}
          onClick={() => {
            setError(null);
            start(async () => {
              try {
                const result = await generateLibraryPairingCode(label);
                setCode(result.code);
                setExpiresAt(result.expiresAt);
              } catch (e) {
                setError(e instanceof Error ? e.message : "Failed");
              }
            });
          }}
        >
          {pending ? "Generating…" : "Generate code"}
        </button>
      </div>
      {code && (
        <div className="rounded-lg border border-brand/30 bg-brand/5 p-4">
          <div className="text-xs uppercase tracking-wide text-zinc-500 mb-1">Enter in the Mac app</div>
          <div className="font-mono text-2xl tracking-widest text-brand dark:text-brand-lighter">{code}</div>
          {expiresAt && (
            <div className="mt-1 text-xs text-zinc-500">
              Expires {new Date(expiresAt).toLocaleTimeString()} · shown once
            </div>
          )}
        </div>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );
}
