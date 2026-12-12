/** Defensive read of company_settings.payer_model_enabled (missing column → false). */

type SelectError = { message?: string; code?: string } | null | undefined;

/** True when a select failed only because migration 00261 has not added the column yet. */
export function isPayerModelColumnMissing(selectError: SelectError): boolean {
  if (!selectError) return false;
  if (selectError.code === "42703") return true; // undefined_column
  return !!selectError.message?.includes("payer_model_enabled");
}

export function readPayerModelFlag(
  settings: { payer_model_enabled?: boolean | null } | null | undefined,
  selectError?: SelectError,
): boolean {
  if (isPayerModelColumnMissing(selectError)) return false;
  return !!settings?.payer_model_enabled;
}

/** Owner (master_admin) or admin may toggle the payer model and edit billing partners. */
export function canEditPayerModel(me: { accountType: string; role: string } | null | undefined): boolean {
  return !!me && me.accountType === "staff" && (me.role === "master_admin" || me.role === "admin");
}
