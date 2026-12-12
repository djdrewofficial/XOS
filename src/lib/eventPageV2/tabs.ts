/**
 * Event page v2 tab keys and legacy deep-link redirects (Phase 1).
 *
 * Old ?tab= values keep working: they resolve to the new tab that holds the
 * same content. New keys are the only ones rendered in the v2 tab strip.
 */

export const EVENT_V2_TABS = [
  "overview",
  "client",
  "money",
  "crew",
  "planning",
  "messages",
  "files",
  "activity",
  "photobooth",
] as const;

export type EventV2Tab = (typeof EVENT_V2_TABS)[number];

/** Classic (pre-v2) tab keys that still appear in bookmarks and emails. */
export const EVENT_LEGACY_TABS = [
  "client",
  "details",
  "booking",
  "financials",
  "staff",
  "vendors",
  "logistics",
  "photobooth",
  "documents",
  "comms",
  "notes",
] as const;

export type EventLegacyTab = (typeof EVENT_LEGACY_TABS)[number];

/**
 * Where each classic tab's content lives in v2.
 * - details → overview (edit drawer) — deep links land on Overview
 * - booking → activity (event log was the bulk of Booking; dates live on Overview)
 * - notes → planning
 * - financials → money
 * - staff/vendors/logistics → crew
 * - documents → files
 * - comms → messages
 */
export const LEGACY_TAB_TO_V2: Record<EventLegacyTab, EventV2Tab> = {
  client: "client",
  details: "overview",
  booking: "activity",
  financials: "money",
  staff: "crew",
  vendors: "crew",
  logistics: "crew",
  photobooth: "photobooth",
  documents: "files",
  comms: "messages",
  notes: "planning",
};

/** Map a request ?tab= value onto a v2 tab. Unknown / empty → overview. */
export function resolveEventV2Tab(
  raw: string | null | undefined,
  opts?: { hasPhotobooth?: boolean },
): EventV2Tab {
  const tab = (raw ?? "").trim();
  if (!tab) return "overview";

  if ((EVENT_V2_TABS as readonly string[]).includes(tab)) {
    const v2 = tab as EventV2Tab;
    if (v2 === "photobooth" && opts?.hasPhotobooth === false) return "overview";
    return v2;
  }

  if ((EVENT_LEGACY_TABS as readonly string[]).includes(tab)) {
    const mapped = LEGACY_TAB_TO_V2[tab as EventLegacyTab];
    if (mapped === "photobooth" && opts?.hasPhotobooth === false) return "overview";
    return mapped;
  }

  return "overview";
}

/** True when the raw ?tab= was a classic key that should redirect to a new key. */
export function isLegacyEventTab(raw: string | null | undefined): boolean {
  const tab = (raw ?? "").trim();
  if (!tab) return false;
  if ((EVENT_V2_TABS as readonly string[]).includes(tab)) return false;
  return (EVENT_LEGACY_TABS as readonly string[]).includes(tab);
}

/** Labels shown in the v2 tab strip (photobooth is conditional). */
export const EVENT_V2_TAB_LABELS: Record<Exclude<EventV2Tab, "photobooth">, string> = {
  overview: "Overview",
  client: "Client",
  money: "Money",
  crew: "Crew & Gear",
  planning: "Planning",
  messages: "Messages",
  files: "Files",
  activity: "Activity",
};

export const EVENT_V2_TAB_ORDER: Exclude<EventV2Tab, "photobooth">[] = [
  "overview",
  "client",
  "money",
  "crew",
  "planning",
  "messages",
  "files",
  "activity",
];
