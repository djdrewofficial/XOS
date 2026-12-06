/* Pure helpers for couple-app notifications (no DB / server-only). */

import { CLIENT_APP_SCHEME, CLIENT_WEBVIEW_BASE_ORIGIN } from "@/lib/clientApp";

export const APP_NOTIF_TABS = [
  "home",
  "planning",
  "timeline",
  "payments",
  "documents",
  "music",
  "guests",
  "settings",
] as const;
export type AppNotifTab = (typeof APP_NOTIF_TABS)[number];

export type AppNotifAudience = "hosts" | "hosts_and_guests" | "guests";
export type AppNotifTrigger = "schedule" | "status_change" | "helper";
export type AppNotifTapAction = "tab" | "screen" | "none";
export type AppNotifEmbedSource = "none" | "dj_booking_embed" | "custom_html";
export type AppNotifSource = "schedule" | "status_change" | "helper" | "manual" | "mcp" | "staff_test";
export type ManualAudienceMode = "all" | "events" | "users" | "test_to_me" | "filter";
export type ManualRecipientRole = "host" | "guest" | "user";

export type AppScreenButton = {
  label: string;
  action: "tab" | "url" | "dismiss";
  tab?: string;
  url?: string;
};

export type PrimaryDjLite = {
  name: string;
  bookingUrl: string;
  bookingEmbedHtml: string;
};

/** Targeting for an admin/MCP manual send. */
export type ManualAudienceSpec = {
  mode: ManualAudienceMode;
  /** events mode — explicit event ids */
  eventIds?: string[];
  /** users / test_to_me — auth user ids */
  authUserIds?: string[];
  /** events / filter — hosts, guests, or both (default hosts_and_guests) */
  membership?: AppNotifAudience;
  /** When true, include cancelled/archived/lost-sale events the admin explicitly picked */
  includeCancelledArchived?: boolean;
  /** filter mode */
  eventDateFrom?: string | null;
  eventDateTo?: string | null;
  statusIds?: string[];
};

export type ManualRecipient = {
  authUserId: string;
  role: ManualRecipientRole;
  displayName?: string;
  /** First matching event used for merge tags when present */
  eventId?: string | null;
};

export type ManualNotifPref = {
  authUserId: string;
  pushEnabled: boolean;
  popupEnabled: boolean;
};

export type EventMemberFact = {
  eventId: string;
  authUserId: string;
  role: "host" | "guest";
  displayName?: string;
};

export type EventGateFact = {
  eventId: string;
  archived_at?: string | null;
  demo_mode?: boolean | null;
  status_name?: string | null;
  is_lost_sale_group?: boolean | null;
  event_date?: string | null;
  status_id?: string | null;
};

function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/** Calendar target day for a schedule template. */
export function appNotifTargetDate(opts: {
  anchorDate: string | null;
  days: number;
  direction: "before" | "after";
}): string | null {
  if (!opts.anchorDate) return null;
  const delta = opts.direction === "before" ? -opts.days : opts.days;
  return addDays(opts.anchorDate.slice(0, 10), delta);
}

export function deepLinkForMessage(logId: string): string {
  return `${CLIENT_APP_SCHEME}://message/${logId}`;
}

/**
 * Deep link to a custom notification screen.
 * When `contextId` is set (real event id OR, for null-event manual sends, the
 * message log id), it is appended as `?eventId=` so build 34 of xpress-client —
 * which refuses to fetch a screen without that query param — still calls the API.
 * The screens route treats a non-event uuid as a message-id ownership check.
 */
export function deepLinkForScreen(screenId: string, contextId?: string | null): string {
  const base = `${CLIENT_APP_SCHEME}://screen/${screenId}`;
  if (contextId && /^[0-9a-f-]{36}$/i.test(contextId)) {
    return `${base}?eventId=${encodeURIComponent(contextId)}`;
  }
  return base;
}

/** Split a screen deep link that may carry `?eventId=` (build 34 compat). */
export function parseScreenDeepLink(url: string): { screenId: string; contextId: string | null } | null {
  const raw = (url ?? "").trim();
  const prefix = `${CLIENT_APP_SCHEME}://screen/`;
  if (!raw.startsWith(prefix)) return null;
  const rest = raw.slice(prefix.length);
  const q = rest.indexOf("?");
  const screenPart = q >= 0 ? rest.slice(0, q) : rest;
  const screenId = screenPart.split("/")[0] ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(screenId)) return null;
  let contextId: string | null = null;
  if (q >= 0) {
    try {
      const params = new URLSearchParams(rest.slice(q + 1));
      const eid = params.get("eventId");
      if (eid && /^[0-9a-f-]{36}$/i.test(eid)) contextId = eid;
    } catch {
      /* ignore */
    }
  }
  return { screenId, contextId };
}

export function deepLinkForTab(tab: string): string {
  return `${CLIENT_APP_SCHEME}://tab/${tab}`;
}

/** Pure: should this event receive automated couple-app notifications? */
export function shouldSendAppNotifications(event: {
  archived_at?: string | null;
  demo_mode?: boolean | null;
  status_name?: string | null;
  is_lost_sale_group?: boolean | null;
  allow_demo_mode?: boolean;
}): { ok: true } | { ok: false; reason: string } {
  if (event.archived_at) return { ok: false, reason: "archived" };
  const name = (event.status_name ?? "").toLowerCase();
  if (name === "cancelled" || name.includes("cancel")) return { ok: false, reason: "cancelled" };
  if (event.is_lost_sale_group) return { ok: false, reason: "lost_sale" };
  if (event.demo_mode && !event.allow_demo_mode) return { ok: false, reason: "demo_mode" };
  return { ok: true };
}

/** Apply DJ-only tags after SQL render_merge_tags (embed never goes through SQL). */
export function applyDjMergeTags(
  text: string,
  dj: PrimaryDjLite,
  opts: { allowEmbed?: boolean } = {},
): string {
  let out = text
    .replace(/&lt;dj_name&gt;/gi, "<dj_name>")
    .replace(/&lt;dj_booking_url&gt;/gi, "<dj_booking_url>")
    .replace(/&lt;dj_booking_embed&gt;/gi, "<dj_booking_embed>")
    .replace(/<dj_name>/gi, dj.name)
    .replace(/<dj_booking_url>/gi, dj.bookingUrl);
  if (opts.allowEmbed) {
    out = out.replace(/<dj_booking_embed>/gi, dj.bookingEmbedHtml);
  } else {
    out = out.replace(/<dj_booking_embed>/gi, "");
  }
  return out;
}

/** Extract https origins from staff-authored embed HTML for WebView allowlisting. */
export function originsFromHtml(html: string): string[] {
  const origins = new Set<string>();
  const re = /https?:\/\/[^\s"'<>]+/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    try {
      origins.add(new URL(m[0]).origin);
    } catch {
      /* ignore */
    }
  }
  return [...origins].slice(0, 20);
}

/**
 * Origins the couple-app WebView may navigate to for a custom screen.
 * Always includes CLIENT_WEBVIEW_BASE_ORIGIN — build 34 loads HTML with that
 * baseUrl and opens Safari if it is missing from this list.
 */
export function allowedOriginsForScreen(embedHtml: string | null | undefined): string[] {
  const origins = new Set<string>([CLIENT_WEBVIEW_BASE_ORIGIN]);
  for (const o of originsFromHtml(embedHtml ?? "")) origins.add(o);
  return [...origins].slice(0, 20);
}

/** Sort event_staff rows the same way merge tags pick primary DJ. */
export function pickPrimaryDjRow<T extends { role: string; stageName: string | null; firstName: string | null }>(
  rows: T[],
): T | null {
  if (rows.length === 0) return null;
  const sorted = [...rows].sort((a, b) => {
    const aDj = /dj/i.test(a.role) ? 1 : 0;
    const bDj = /dj/i.test(b.role) ? 1 : 0;
    if (bDj !== aDj) return bDj - aDj;
    const an = (a.stageName || a.firstName || "").toLowerCase();
    const bn = (b.stageName || b.firstName || "").toLowerCase();
    return an.localeCompare(bn);
  });
  return sorted[0] ?? null;
}

export function dedupeKeyFor(templateId: string, eventId: string, triggerKey: string, authUserId: string): string {
  return `${templateId}:${eventId}:${triggerKey}:${authUserId}`;
}

/**
 * Pure auth decision for screen fetches (build 34 sends contextId as eventId=).
 * contextAsMessage: log row when contextId matched a message id the caller owns.
 * eventRole: membership when contextId is a real event.
 * ownedForScreen: caller's latest message for this screen (no context id path).
 */
export function decideAppNotifScreenAccess(input: {
  screenId: string;
  contextId: string | null;
  callerIsStaff: boolean;
  contextAsMessage: {
    screenId: string | null;
    eventId: string | null;
    sentByAuthUserId: string | null;
    messageId: string;
  } | null;
  eventRole: "staff" | "host" | "guest" | null;
  ownedForScreen: {
    messageId: string;
    eventId: string | null;
    sentByAuthUserId: string | null;
  } | null;
}):
  | { ok: true; eventId: string | null; sentByAuthUserId: string | null; messageId: string | null }
  | { ok: false; reason: "forbidden" } {
  if (input.contextId && input.contextAsMessage) {
    if (input.contextAsMessage.screenId && input.contextAsMessage.screenId !== input.screenId) {
      return { ok: false, reason: "forbidden" };
    }
    return {
      ok: true,
      eventId: input.contextAsMessage.eventId,
      sentByAuthUserId: input.contextAsMessage.sentByAuthUserId,
      messageId: input.contextAsMessage.messageId,
    };
  }
  if (input.contextId && (input.eventRole === "host" || input.eventRole === "guest" || input.eventRole === "staff")) {
    return {
      ok: true,
      eventId: input.contextId,
      sentByAuthUserId: input.ownedForScreen?.sentByAuthUserId ?? null,
      messageId: input.ownedForScreen?.messageId ?? null,
    };
  }
  if (input.contextId) return { ok: false, reason: "forbidden" };
  if (input.ownedForScreen) {
    return {
      ok: true,
      eventId: input.ownedForScreen.eventId,
      sentByAuthUserId: input.ownedForScreen.sentByAuthUserId,
      messageId: input.ownedForScreen.messageId,
    };
  }
  if (input.callerIsStaff) {
    return { ok: true, eventId: null, sentByAuthUserId: null, messageId: null };
  }
  return { ok: false, reason: "forbidden" };
}

/** Merge tags are snake_case with an underscore — never collide with HTML like <div>/<span>. */
const MERGE_TAG_TOKEN = "[a-z][a-z0-9]*_[a-z0-9_]+";

/** Strip leftover merge tags (and HTML-escaped forms) when there is no event context. */
export function stripUnresolvedMergeTags(text: string): string {
  const escaped = new RegExp(`&lt;(${MERGE_TAG_TOKEN})&gt;`, "gi");
  const plain = new RegExp(`<(${MERGE_TAG_TOKEN})>`, "gi");
  return text
    .replace(escaped, "")
    .replace(plain, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ *\n */g, "\n")
    .trim();
}

/** Apply company/DJ defaults then strip any remaining tags (no SQL merge). */
export function renderManualTextWithoutEvent(text: string, dj: PrimaryDjLite): string {
  return stripUnresolvedMergeTags(applyDjMergeTags(text, dj, { allowEmbed: false }));
}

export function recipientsFromAuthUsers(
  authUserIds: string[],
  names?: Map<string, string>,
): ManualRecipient[] {
  const seen = new Set<string>();
  const out: ManualRecipient[] = [];
  for (const id of authUserIds) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      authUserId: id,
      role: "user",
      displayName: names?.get(id),
      eventId: null,
    });
  }
  return out;
}

export function recipientsFromTokenHolders(
  tokenUserIds: string[],
  names?: Map<string, string>,
): ManualRecipient[] {
  return recipientsFromAuthUsers(tokenUserIds, names);
}

/** Keep events that pass the automated gate, unless the admin opted into cancelled/archived. */
export function filterEventsForManualAudience(
  events: EventGateFact[],
  opts: { includeCancelledArchived?: boolean; allowDemoMode?: boolean } = {},
): EventGateFact[] {
  if (opts.includeCancelledArchived) return events;
  return events.filter((ev) => {
    const gate = shouldSendAppNotifications({
      archived_at: ev.archived_at,
      demo_mode: ev.demo_mode,
      status_name: ev.status_name,
      is_lost_sale_group: ev.is_lost_sale_group,
      allow_demo_mode: opts.allowDemoMode,
    });
    return gate.ok;
  });
}

export function eventMatchesDateStatusFilter(
  event: EventGateFact,
  filter: { eventDateFrom?: string | null; eventDateTo?: string | null; statusIds?: string[] },
): boolean {
  const date = event.event_date?.slice(0, 10) ?? null;
  if (filter.eventDateFrom && (!date || date < filter.eventDateFrom.slice(0, 10))) return false;
  if (filter.eventDateTo && (!date || date > filter.eventDateTo.slice(0, 10))) return false;
  if ((filter.statusIds?.length ?? 0) > 0) {
    if (!event.status_id || !filter.statusIds!.includes(event.status_id)) return false;
  }
  return true;
}

/** Union hosts/guests across events; first event wins for merge-tag context. */
export function recipientsFromEventMembers(
  members: EventMemberFact[],
  membership: AppNotifAudience = "hosts_and_guests",
): ManualRecipient[] {
  const wantHosts = membership === "hosts" || membership === "hosts_and_guests";
  const wantGuests = membership === "guests" || membership === "hosts_and_guests";
  const byUser = new Map<string, ManualRecipient>();
  for (const m of members) {
    if (m.role === "host" && !wantHosts) continue;
    if (m.role === "guest" && !wantGuests) continue;
    if (byUser.has(m.authUserId)) continue;
    byUser.set(m.authUserId, {
      authUserId: m.authUserId,
      role: m.role,
      displayName: m.displayName,
      eventId: m.eventId,
    });
  }
  return [...byUser.values()];
}

/**
 * Apply push/popup prefs. Missing pref row = both enabled.
 * Drops recipients who opted out of every channel the send uses.
 */
export function applyManualNotifPrefs(
  recipients: ManualRecipient[],
  prefs: ManualNotifPref[],
  channels: { sendPush: boolean; showAsPopup: boolean },
): { kept: ManualRecipient[]; skippedOptOut: number } {
  const map = new Map(prefs.map((p) => [p.authUserId, p]));
  let skippedOptOut = 0;
  const kept: ManualRecipient[] = [];
  for (const r of recipients) {
    const pref = map.get(r.authUserId);
    const pushOk = pref?.pushEnabled !== false;
    const popupOk = pref?.popupEnabled !== false;
    const wantPush = channels.sendPush && pushOk;
    const wantPopup = channels.showAsPopup && popupOk;
    if (!wantPush && !wantPopup) {
      skippedOptOut++;
      continue;
    }
    kept.push(r);
  }
  return { kept, skippedOptOut };
}

/** Resolve the recipient set for a manual audience from preloaded facts (pure / testable). */
export function resolveManualAudienceFromFacts(
  spec: ManualAudienceSpec,
  facts: {
    tokenUserIds?: string[];
    authUserIds?: string[];
    members?: EventMemberFact[];
    events?: EventGateFact[];
    names?: Map<string, string>;
  },
): ManualRecipient[] {
  if (spec.mode === "all") {
    return recipientsFromTokenHolders(facts.tokenUserIds ?? [], facts.names);
  }
  if (spec.mode === "users" || spec.mode === "test_to_me") {
    const ids = spec.authUserIds?.length ? spec.authUserIds : facts.authUserIds ?? [];
    return recipientsFromAuthUsers(ids, facts.names);
  }

  const membership = spec.membership ?? "hosts_and_guests";
  let events = facts.events ?? [];
  if (spec.mode === "filter") {
    events = events.filter((ev) =>
      eventMatchesDateStatusFilter(ev, {
        eventDateFrom: spec.eventDateFrom,
        eventDateTo: spec.eventDateTo,
        statusIds: spec.statusIds,
      }),
    );
    // Filters skip cancelled/archived/lost-sale/demo unless the admin opts in.
    events = filterEventsForManualAudience(events, {
      includeCancelledArchived: spec.includeCancelledArchived,
      allowDemoMode: Boolean(spec.includeCancelledArchived),
    });
  } else if (spec.mode === "events" && spec.eventIds?.length) {
    // Explicit event picks are intentional — keep cancelled/archived the admin selected.
    const want = new Set(spec.eventIds);
    events = events.filter((ev) => want.has(ev.eventId));
  }

  const allowedEventIds = new Set(events.map((e) => e.eventId));
  const members = (facts.members ?? []).filter((m) => allowedEventIds.has(m.eventId));
  return recipientsFromEventMembers(members, membership);
}
