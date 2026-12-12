/**
 * Which open event-page tab should load each dataset.
 *
 * The event page skips a query unless this tab is open. The tab is the one
 * that renders the control. Planning templates and the Spotify export render
 * on Details (classic) / Planning (v2). The add-on catalog, package list, and
 * trip tracker render on Financials (classic) / Money (v2). The event log
 * renders on Booking (classic) / Overview+Activity (v2).
 */
export const EVENT_DATASET_TAB = {
  eventLog: "booking",
  addonCatalog: "financials",
  packages: "financials",
  trips: "financials",
  vehicles: "financials",
  planningTemplates: "details",
  spotify: "details",
  plannerTimeline: "details",
} as const;

/** When event_page_v2 is on, a dataset may load for more than one tab. */
export const EVENT_DATASET_TABS_V2: Record<EventDataset, readonly string[]> = {
  eventLog: ["overview", "activity"],
  addonCatalog: ["money"],
  packages: ["money"],
  trips: ["money"],
  vehicles: ["money"],
  planningTemplates: ["planning", "overview"],
  spotify: ["planning"],
  plannerTimeline: ["planning"],
};

export type EventDataset = keyof typeof EVENT_DATASET_TAB;

export function loadsOnTab(
  activeTab: string,
  dataset: EventDataset,
  opts?: { eventPageV2?: boolean },
): boolean {
  if (opts?.eventPageV2) {
    return EVENT_DATASET_TABS_V2[dataset].includes(activeTab);
  }
  return EVENT_DATASET_TAB[dataset] === activeTab;
}
