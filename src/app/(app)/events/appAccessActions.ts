"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getMe, requireModule } from "@/lib/auth";
import { requireOffice } from "@/lib/fieldStaff";
import { AccessError, emailJoinCodeToHolder, removeCoupleMember, resendEventInvite, resetJoinLink, revokeEventInvite } from "@/lib/eventAccessServer";
import type { LinkRole } from "@/lib/eventAccess";

async function staffUserId(): Promise<string> {
  const supabase = await createClient();
  await requireModule("events", "edit", { mode: "throw", supabase });
  // Join links, invites and resets are office-only even when a field-staff
  // tier has been granted events=edit.
  requireOffice(await getMe(supabase));
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Sign in required.");
  return user.id;
}

function message(err: unknown): string {
  if (err instanceof AccessError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return "Something went wrong. Try again.";
}

export async function revokeAppInvite(eventId: string, inviteId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const userId = await staffUserId();
    await revokeEventInvite({ eventId, inviteId, userId });
    revalidatePath(`/events/${eventId}`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: message(err) };
  }
}

export async function resendAppInvite(eventId: string, inviteId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const userId = await staffUserId();
    await resendEventInvite({ eventId, inviteId, userId });
    revalidatePath(`/events/${eventId}`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: message(err) };
  }
}

export async function removeAppMember(eventId: string, clientId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const userId = await staffUserId();
    await removeCoupleMember({ eventId, clientId, userId });
    revalidatePath(`/events/${eventId}`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: message(err) };
  }
}

export async function resetAppJoinLink(
  eventId: string,
  role: LinkRole,
): Promise<{ ok: boolean; error?: string; url?: string }> {
  try {
    const userId = await staffUserId();
    const link = await resetJoinLink(eventId, role, userId);
    revalidatePath(`/events/${eventId}`);
    return { ok: true, url: link.url };
  } catch (err) {
    return { ok: false, error: message(err) };
  }
}

/** Returns the full join URL for clipboard only. Callers must not render it. */
export async function copyAppJoinLink(
  eventId: string,
  role: LinkRole,
): Promise<{ ok: boolean; error?: string; url?: string }> {
  try {
    await staffUserId();
    const { loadJoinLinks } = await import("@/lib/eventAccessServer");
    const state = await loadJoinLinks(eventId);
    if (state.setup) return { ok: false, error: "Join links need a one-time database setup." };
    if (state.error) return { ok: false, error: state.error };
    const link = state.links.find((row) => row.role === role);
    if (!link?.url) return { ok: false, error: `No ${role} link yet.` };
    return { ok: true, url: link.url };
  } catch (err) {
    return { ok: false, error: message(err) };
  }
}

export async function emailAppJoinCode(
  eventId: string,
  reset: boolean,
): Promise<{ ok: boolean; error?: string; emailed?: string }> {
  try {
    const userId = await staffUserId();
    const result = await emailJoinCodeToHolder({ eventId, userId, reset });
    revalidatePath(`/events/${eventId}`);
    return { ok: true, emailed: result.emailed };
  } catch (err) {
    return { ok: false, error: message(err) };
  }
}
