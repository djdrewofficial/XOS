/** Defensive read of company_settings.event_page_v2 (missing column → false). */

type SelectError = { message?: string; code?: string } | null | undefined;

/** True when a select failed only because migration 00259 has not added the column yet. */
export function isEventPageV2ColumnMissing(selectError: SelectError): boolean {
  if (!selectError) return false;
  if (selectError.code === "42703") return true; // undefined_column
  return !!selectError.message?.includes("event_page_v2");
}

export function readEventPageV2Flag(
  settings: { event_page_v2?: boolean | null } | null | undefined,
  selectError?: SelectError,
): boolean {
  if (isEventPageV2ColumnMissing(selectError)) return false;
  return !!settings?.event_page_v2;
}
