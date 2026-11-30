"use client";

import { useEffect, useRef, useState } from "react";
import {
  cancelPasskeyCeremony,
  conditionalPasskeysAvailable,
  passkeysLookSupported,
  signInWithPasskey,
} from "@/lib/passkeyBrowser";
import { TRUSTED_DEVICE_TTL_SEC } from "@/lib/trustedDevice";

/** Passwordless staff sign-in. A successful passkey opens a Supabase session
    and counts as fully verified, so there is no second code after it.
    `choice` is one of the four first-screen buttons and does not open the
    prompt until the person presses it. */
export default function PasskeyLogin({
  onSignedIn,
  choice = false,
}: {
  onSignedIn: () => Promise<void>;
  choice?: boolean;
}) {
  const [supported, setSupported] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rememberDevice, setRememberDevice] = useState(true);
  const signedIn = useRef(onSignedIn);
  const rememberRef = useRef(rememberDevice);
  rememberRef.current = rememberDevice;
  const rememberDays = Math.round(TRUSTED_DEVICE_TTL_SEC / (24 * 60 * 60));

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const ok = passkeysLookSupported();
      if (!cancelled) setSupported(ok);
      if (choice || !ok || !(await conditionalPasskeysAvailable())) return;
      if (cancelled) return;
      const result = await signInWithPasskey(true, rememberRef.current);
      if (cancelled || (!result.ok && result.cancelled)) return;
      if (!result.ok) {
        if (result.error) setError(result.error);
        return;
      }
      await signedIn.current();
    })();
    return () => {
      cancelled = true;
      cancelPasskeyCeremony();
    };
  }, [choice]);

  if (!supported && !choice) return null;

  async function click() {
    setError(null);
    if (!passkeysLookSupported()) {
      setError("Passkeys are not available in this browser.");
      return;
    }
    setBusy(true);
    cancelPasskeyCeremony();
    const result = await signInWithPasskey(false, rememberDevice);
    if (!result.ok && result.cancelled) {
      setBusy(false);
      return;
    }
    if (!result.ok) {
      setError(result.error);
      setBusy(false);
      return;
    }
    await signedIn.current();
  }

  return (
    <div className="mb-5">
      <button type="button" onClick={click} disabled={busy} className={`${choice ? "btn-ghost" : "btn-primary"} w-full disabled:opacity-50`}>
        {busy ? "Waiting for the passkey…" : choice ? "Passkey" : "Sign in with a passkey"}
      </button>
      <label className="mt-3 flex items-start gap-2 text-xs text-zinc-600 dark:text-zinc-400">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={rememberDevice}
          onChange={(e) => setRememberDevice(e.target.checked)}
          disabled={busy}
        />
        <span>Remember this device for {rememberDays} days</span>
      </label>
      {choice ? null : (
        <p className="mt-2 text-center text-xs text-zinc-500">
          Face ID, Touch ID, a device PIN, or a passkey in 1Password or iCloud Keychain.
        </p>
      )}
      {error && <p className="mt-2 text-sm text-red-600 dark:text-red-400">{error}</p>}
      {choice ? null : (
        <div className="mt-5 flex items-center gap-3">
          <div className="h-px flex-1 bg-zinc-200 dark:bg-white/10" />
          <span className="text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-400">or</span>
          <div className="h-px flex-1 bg-zinc-200 dark:bg-white/10" />
        </div>
      )}
    </div>
  );
}
