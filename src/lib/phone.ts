/* Phone helpers.
   - formatPhone: normalize on save to the dashed US form (612-555-1212), gated by
     company_settings.phone_format_enabled (General settings). Does not change
     already-stored rows by itself.
   - displayPhone: format for on-screen display only — (612) 555-1212 — without
     writing back to the database. */

function usTenDigits(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return digits;
  if (digits.length === 11 && digits.startsWith("1")) return digits.slice(1);
  return null;
}

export function formatPhone(raw: string | null): string | null {
  if (!raw) return raw;
  const digits = usTenDigits(raw);
  if (!digits) return raw; // international / extensions — leave as typed
  return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
}

/** Display-only US phone, e.g. (973) 479-9068. Leaves non-US values unchanged. */
export function displayPhone(raw: string | null | undefined): string {
  if (!raw) return "";
  const digits = usTenDigits(raw);
  if (!digits) return raw;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

/* Normalize to E.164 (+15551234567) for provider APIs and as the opt-out list
   key. Returns null when it isn't a recognizable US number. */
export function toE164(raw: string): string | null {
  const trimmed = (raw ?? "").trim();
  if (trimmed.startsWith("+")) return `+${trimmed.replace(/\D/g, "")}`;
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}
