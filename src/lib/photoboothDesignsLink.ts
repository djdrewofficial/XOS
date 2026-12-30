/** Default photo-strip designs CTA (staff-editable on /settings/photobooth). */
export const DEFAULT_PHOTOBOOTH_DESIGNS_URL = "https://xpressdjs.com/photobooth-templates/";
export const DEFAULT_PHOTOBOOTH_DESIGNS_LABEL = "Browse photo-strip designs";

/** Max backdrop image size (12MB). Keep client + server checks in sync. */
export const MAX_BACKDROP_BYTES = 12 * 1024 * 1024;

/** Normalize staff-entered URL: blank → hide button; invalid → null. */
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
