/** Call sync_event_gear_requirements when event_page_v2 is on. Soft-fails if the RPC is missing. */

import type { SupabaseClient } from "@supabase/supabase-js";

export async function syncEventGearRequirements(
  supabase: SupabaseClient,
  eventId: string,
): Promise<{ skipped?: boolean; error?: string } | null> {
  if (typeof supabase.rpc !== "function") {
    return { skipped: true, error: "rpc_unavailable" };
  }
  try {
    const { data, error } = await supabase.rpc("sync_event_gear_requirements", {
      p_event_id: eventId,
    });
    if (error) {
      // Column / function missing before migration: leave classic gear alone.
      if (/sync_event_gear_requirements|event_gear_requirements|42703|42883/i.test(error.message)) {
        return { skipped: true, error: error.message };
      }
      return { error: error.message };
    }
    return (data as { skipped?: boolean }) ?? null;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { skipped: true, error: msg };
  }
}
