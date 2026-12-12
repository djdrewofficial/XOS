import type { SupabaseClient } from "@supabase/supabase-js";

/** Defensive read of company_settings.event_page_v2 (missing column → false). */

type SelectError = { message?: string; code?: string } | null | undefined;

/** True when a select failed only because migration 00259 has not added the column yet. */
export function isEventPageV2ColumnMissing(selectError: SelectError): boolean {
  if (!selectError) return false;
  if (selectError.code === "42703") return true; // undefined_column
  return !!selectError.message?.includes("event_page_v2");
}

/** Read company_settings.event_page_v2 (false when the row or column is missing). */
export async function loadEventPageV2Flag(supabase: SupabaseClient): Promise<boolean> {
  const { data, error } = await supabase.from("company_settings").select("event_page_v2").eq("id", true).maybeSingle();
  return readEventPageV2Flag(data as { event_page_v2?: boolean | null } | null, error);
}

/**
 * Flag read for callers that may be field staff. 00218 denies field staff every
 * row of company_settings, so a user-scoped read always says "off" for them.
 * Pass the service-role client; only this one boolean is read.
 */
export async function loadEventPageV2FlagForAnyStaff(admin: SupabaseClient): Promise<boolean> {
  return loadEventPageV2Flag(admin);
}

export function readEventPageV2Flag(
  settings: { event_page_v2?: boolean | null } | null | undefined,
  selectError?: SelectError,
): boolean {
  if (isEventPageV2ColumnMissing(selectError)) return false;
  return !!settings?.event_page_v2;
}
