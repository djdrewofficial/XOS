/** Default photo-strip designs CTA (staff-editable on /settings/photobooth). */
export const DEFAULT_PHOTOBOOTH_DESIGNS_URL = "https://xpressdjs.com/photobooth-templates/";
export const DEFAULT_PHOTOBOOTH_DESIGNS_LABEL = "Browse photo-strip designs";

/** Max backdrop image size (12MB). Keep client + server checks in sync. */
export const MAX_BACKDROP_BYTES = 12 * 1024 * 1024;

/** Normalize a typed URL for validation. Blank → null (caller decides hide vs reject). */
export function normalizePhotoboothDesignsUrl(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function normalizePhotoboothDesignsLabel(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  return trimmed || DEFAULT_PHOTOBOOTH_DESIGNS_LABEL;
}

/**
 * Persist staff URL input.
 * - blank → "" (explicit hide; not null, which means "unset → default")
 * - valid http(s) → normalized URL
 * - invalid → error
 */
export function photoboothDesignsUrlForStorage(
  raw: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: "" };
  const url = normalizePhotoboothDesignsUrl(trimmed);
  if (!url) return { ok: false, error: "Enter a valid URL (https://…)" };
  return { ok: true, value: url };
}

export type PhotoboothDesignsLinkRow = {
  photobooth_designs_url: string | null;
  photobooth_designs_label: string | null;
} | null;

/**
 * Resolve the CTA couples see.
 * - columns missing (migration not applied) → default URL + label
 * - URL null (unset) → default URL
 * - URL "" (staff cleared) → hide button
 * - URL set → normalized URL (invalid → hide)
 */
export function resolvePhotoboothDesignsCta(opts: {
  columnsMissing: boolean;
  row: PhotoboothDesignsLinkRow;
}): { designsUrl: string | null; designsLabel: string } {
  if (opts.columnsMissing || !opts.row) {
    return {
      designsUrl: DEFAULT_PHOTOBOOTH_DESIGNS_URL,
      designsLabel: DEFAULT_PHOTOBOOTH_DESIGNS_LABEL,
    };
  }

  const rawUrl = opts.row.photobooth_designs_url;
  let designsUrl: string | null;
  if (rawUrl == null) {
    designsUrl = DEFAULT_PHOTOBOOTH_DESIGNS_URL;
  } else if (rawUrl.trim() === "") {
    designsUrl = null;
  } else {
    designsUrl = normalizePhotoboothDesignsUrl(rawUrl);
  }

  return {
    designsUrl,
    designsLabel: normalizePhotoboothDesignsLabel(opts.row.photobooth_designs_label),
  };
}

/** Detect PostgREST "column does not exist" for the designs link fields. */
export function isPhotoboothDesignsColumnMissing(error: { message?: string; code?: string } | null | undefined): boolean {
  if (!error) return false;
  return (
    /photobooth_designs_/i.test(error.message ?? "") ||
    error.code === "PGRST204" ||
    /column/i.test(error.message ?? "")
  );
}
