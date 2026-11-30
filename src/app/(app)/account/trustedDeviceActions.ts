"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import {
  rememberTrustedDeviceForRequest,
  revokeAllTrustedDevicesForSession,
  revokeTrustedDeviceForSession,
} from "@/lib/trustedDeviceServer";

function requestFromHeaders(h: Headers): Request {
  // Only the User-Agent is needed for the device name. Path is unused.
  return new Request("http://localhost/trusted-device", {
    headers: { "user-agent": h.get("user-agent") ?? "" },
  });
}

/** Opt in to remember this browser after a successful passkey or 2FA. */
export async function rememberThisDevice(): Promise<{ ok: true } | { ok: false; error: string }> {
  const h = await headers();
  const result = await rememberTrustedDeviceForRequest(requestFromHeaders(h));
  if (result.ok) revalidatePath("/account/security");
  return result;
}

export async function revokeTrustedDevice(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await revokeTrustedDeviceForSession(id);
  if (result.ok) revalidatePath("/account/security");
  return result;
}

export async function revokeAllTrustedDevices(): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await revokeAllTrustedDevicesForSession();
  if (result.ok) revalidatePath("/account/security");
  return result;
}
