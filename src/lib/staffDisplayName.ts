/**
 * One rule for staff labels across event page v2 (and shared crew helpers):
 * stage name wins when set; legal name is secondary for office hover / detail.
 * Client-facing surfaces use stage only (or legal when no stage).
 */

export type StaffNameFields = {
  first_name?: string | null;
  last_name?: string | null;
  stage_name?: string | null;
};

/** Legal / HR name: first + last. Empty string when neither is set. */
export function staffLegalName(e: StaffNameFields): string {
  return [e.first_name, e.last_name].filter(Boolean).join(" ").trim();
}

/**
 * Primary display name: stage name if set, otherwise legal name.
 * Use this for day-of / client-facing / crew chips.
 */
export function staffDisplayName(e: StaffNameFields, fallback = "Staff"): string {
  const stage = e.stage_name?.trim();
  if (stage) return stage;
  return staffLegalName(e) || fallback;
}

/**
 * Office label: stage first, with legal name when it differs (for title/hover).
 * `primary` is what to render; `secondary` is the legal name when useful.
 */
export function staffOfficeName(e: StaffNameFields, fallback = "Staff"): {
  primary: string;
  secondary: string | null;
  title: string;
} {
  const legal = staffLegalName(e);
  const stage = e.stage_name?.trim() || null;
  const primary = stage || legal || fallback;
  const secondary = stage && legal && legal.toLowerCase() !== stage.toLowerCase() ? legal : null;
  const title = secondary ? `${primary} (${secondary})` : primary;
  return { primary, secondary, title };
}
