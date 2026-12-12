import type { AttentionChip } from "./attention";
import type { ListMoneyDisplay } from "./money";
import type { BuiltinViewId } from "./views";
import type { EventListQuery } from "./params";

export type EventListCrewMember = {
  employeeId: string | null;
  firstName: string;
  lastName: string;
  initials: string;
  notifiedAt: string | null;
};

export type EventListRow = {
  id: string;
  eventNumber: number | null;
  name: string;
  eventDate: string | null;
  dateLabel: string;
  relativeLabel: string;
  eventType: string | null;
  clientName: string | null;
  clientPhone: string | null;
  venueName: string | null;
  statusName: string | null;
  statusColor: string | null;
  statusFg: string | null;
  statusIsLeads: boolean;
  money: ListMoneyDisplay;
  crew: EventListCrewMember[];
  attentionChips: AttentionChip[];
  /** True when the row should show the amber edge. */
  needsAttention: boolean;
};

export type EventListViewCount = {
  id: BuiltinViewId | `saved:${string}`;
  label: string;
  count: number | null;
  href: string;
  active: boolean;
  isSaved?: boolean;
  isShared?: boolean;
  /** Saved view owned by the viewer (they may delete it). */
  isOwn?: boolean;
};

export type EventListFilterOption = { id: string; label: string };

export type EventListPageData = {
  query: EventListQuery;
  todayYmd: string;
  todayLabel: string;
  rows: EventListRow[];
  totalMatched: number;
  viewCounts: EventListViewCount[];
  statusOptions: EventListFilterOption[];
  venueOptions: EventListFilterOption[];
  crewOptions: EventListFilterOption[];
  typeOptions: EventListFilterOption[];
  moneyFree: boolean;
  workflowsEnabled: boolean;
  canShareViews: boolean;
  savedViews: Array<{ id: string; name: string; isShared: boolean; isOwn: boolean; filters: Record<string, unknown> }>;
};
