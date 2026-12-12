/** Defensive read of company_settings.event_page_v2 (missing column → false). */

export function readEventPageV2Flag(
  settings: { event_page_v2?: boolean | null } | null | undefined,
  selectError?: { message?: string; code?: string } | null,
): boolean {
  if (selectError?.message?.includes("event_page_v2")) return false;
  if (selectError?.code === "42703") return false; // undefined_column
  return !!settings?.event_page_v2;
}
