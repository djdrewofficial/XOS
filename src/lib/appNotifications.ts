/* Couple-app push notifications + in-app popups / custom screens.
   Mirrors scheduled email/SMS: templates define title/body/trigger; a runs table
   dedupes; per-recipient rows queue in app_notification_log; Expo drain lives
   in processAppNotificationOutbox() and is called from /api/cron/send-outbox.

   DJ content: primary DJ = first event_staff ordered by (role ILIKE '%dj%') DESC
   then name — same as <djemployee1_*> / <dj_calendar_link>. Embed HTML is never
   resolved into email; only into authenticated screen payloads. */

import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendExpoPush } from "@/lib/notify";
import { zonedParts } from "@/lib/scheduledComms";
import {
  APP_NOTIF_TABS,
  applyDjMergeTags,
  applyManualNotifPrefs,
  appNotifTargetDate,
  deepLinkForMessage,
  deepLinkForScreen,
  deepLinkForTab,
  decideAppNotifScreenAccess,
  allowedOriginsForScreen,
  parseScreenDeepLink,
  pickPrimaryDjRow,
  renderManualTextWithoutEvent,
  resolveManualAudienceFromFacts,
  shouldSendAppNotifications,
  stripUnresolvedMergeTags,
  type AppNotifAudience,
  type AppNotifEmbedSource,
  type AppNotifSource,
  type AppNotifTab,
  type AppNotifTapAction,
  type AppNotifTrigger,
  type AppScreenButton,
  type EventGateFact,
  type EventMemberFact,
  type ManualAudienceSpec,
  type ManualNotifPref,
  type ManualRecipient,
} from "@/lib/appNotificationsLogic";

export {
  APP_NOTIF_TABS,
  allowedOriginsForScreen,
  applyDjMergeTags,
  applyManualNotifPrefs,
  appNotifTargetDate,
  deepLinkForMessage,
  deepLinkForScreen,
  deepLinkForTab,
  parseScreenDeepLink,
  renderManualTextWithoutEvent,
  resolveManualAudienceFromFacts,
  shouldSendAppNotifications,
  stripUnresolvedMergeTags,
};
export type {
  AppNotifAudience,
  AppNotifEmbedSource,
  AppNotifSource,
  AppNotifTab,
  AppNotifTapAction,
  AppNotifTrigger,
  AppScreenButton,
  ManualAudienceSpec,
  ManualRecipient,
};

export type AppNotificationScreen = {
  id: string;
  name: string;
  heading: string;
  body_html: string;
  buttons: AppScreenButton[];
  embed_source: AppNotifEmbedSource;
  custom_embed_html: string | null;
  is_active: boolean;
};

export type AppNotificationTemplate = {
  id: string;
  name: string;
  title: string;
  body: string;
  is_active: boolean;
  audience: AppNotifAudience;
  trigger_type: AppNotifTrigger;
  schedule_days: number | null;
  schedule_direction: "before" | "after" | null;
  schedule_anchor: string;
  schedule_send_time: string;
  status_ids: string[];
  sched_status_ids: string[];
  tap_action: AppNotifTapAction;
  tap_tab: string | null;
  tap_screen_id: string | null;
  show_as_popup: boolean;
  send_push: boolean;
  allow_demo_mode: boolean;
};

export type PrimaryDj = {
  employeeId: string | null;
  name: string;
  bookingUrl: string;
  bookingEmbedHtml: string;
};

export type ResolvedScreen = {
  id: string;
  name: string;
  heading: string;
  body_html: string;
  buttons: AppScreenButton[];
  embed_html: string | null;
  dj: { name: string; booking_url: string };
  render: {
    mode: "webview_sandbox";
    allowed_origins: string[];
    open_links: "external";
  };
};

const ANCHOR_COLS: Record<string, string> = {
  event_date: "event_date",
  booked_date: "booked_date",
  initial_contact_date: "initial_contact_date",
  contract_sent_date: "contract_sent_date",
  contract_due_date: "contract_due_date",
  contract_signed_date: "contract_signed_date",
  quote_sent_date: "quote_sent_date",
};

/** Primary DJ for an event — same ordering as merge tags. */
export async function resolvePrimaryDj(admin: SupabaseClient, eventId: string): Promise<PrimaryDj> {
  const [{ data: staff }, { data: company }] = await Promise.all([
    admin
      .from("event_staff")
      .select(
        "employee_id, role, employees(id, first_name, last_name, stage_name, booking_url, planning_meeting_url, booking_embed_html)",
      )
      .eq("event_id", eventId),
    admin
      .from("company_settings")
      .select("company_name, default_booking_url, default_booking_embed_html")
      .eq("id", true)
      .maybeSingle(),
  ]);

  type Emp = {
    id: string;
    first_name: string | null;
    last_name: string | null;
    stage_name: string | null;
    booking_url: string | null;
    planning_meeting_url: string | null;
    booking_embed_html: string | null;
  };
  const rows = ((staff ?? []) as { employee_id: string; role: string | null; employees: Emp | Emp[] | null }[])
    .map((r) => {
      const emp = Array.isArray(r.employees) ? r.employees[0] : r.employees;
      return emp
        ? {
            role: r.role ?? "",
            stageName: emp.stage_name,
            firstName: emp.first_name,
            emp,
          }
        : null;
    })
    .filter(Boolean) as { role: string; stageName: string | null; firstName: string | null; emp: Emp }[];

  const pick = pickPrimaryDjRow(rows)?.emp ?? null;
  const companyName = (company?.company_name as string | null) ?? "Xpress Entertainment";
  const defaultUrl = (company?.default_booking_url as string | null) ?? "";
  const defaultEmbed = (company?.default_booking_embed_html as string | null) ?? "";

  if (!pick) {
    return {
      employeeId: null,
      name: companyName,
      bookingUrl: defaultUrl,
      bookingEmbedHtml: defaultEmbed,
    };
  }

  const name =
    (pick.stage_name && pick.stage_name.trim()) ||
    [pick.first_name, pick.last_name].filter(Boolean).join(" ").trim() ||
    companyName;

  return {
    employeeId: pick.id,
    name,
    bookingUrl:
      (pick.booking_url && pick.booking_url.trim()) ||
      (pick.planning_meeting_url && pick.planning_meeting_url.trim()) ||
      defaultUrl,
    bookingEmbedHtml: (pick.booking_embed_html && pick.booking_embed_html.trim()) || defaultEmbed,
  };
}

export async function renderAppNotifText(
  admin: SupabaseClient,
  eventId: string,
  template: string,
  dj?: PrimaryDj,
): Promise<string> {
  const { data } = await admin.rpc("render_merge_tags", { p_event_id: eventId, p_template: template });
  const base = typeof data === "string" ? data : template;
  const primary = dj ?? (await resolvePrimaryDj(admin, eventId));
  return applyDjMergeTags(base, primary, { allowEmbed: false });
}

export async function resolveScreenForEvent(
  admin: SupabaseClient,
  screenId: string,
  eventId: string,
): Promise<ResolvedScreen | null> {
  const { data: screen } = await admin
    .from("app_notification_screens")
    .select("id, name, heading, body_html, buttons, embed_source, custom_embed_html, is_active")
    .eq("id", screenId)
    .maybeSingle();
  if (!screen || !screen.is_active) return null;

  const dj = await resolvePrimaryDj(admin, eventId);
  const heading = await renderAppNotifText(admin, eventId, screen.heading ?? "", dj);
  const body_html = await renderAppNotifText(admin, eventId, screen.body_html ?? "", dj);

  let embed_html: string | null = null;
  if (screen.embed_source === "dj_booking_embed") {
    embed_html = dj.bookingEmbedHtml || null;
  } else if (screen.embed_source === "custom_html" && screen.custom_embed_html) {
    embed_html = applyDjMergeTags(screen.custom_embed_html, dj, { allowEmbed: true });
  }

  const buttons = Array.isArray(screen.buttons) ? (screen.buttons as AppScreenButton[]) : [];

  return {
    id: screen.id,
    name: screen.name,
    heading,
    body_html,
    buttons,
    embed_html,
    dj: { name: dj.name, booking_url: dj.bookingUrl },
    render: {
      mode: "webview_sandbox",
      allowed_origins: allowedOriginsForScreen(embed_html),
      open_links: "external",
    },
  };
}

type Recipient = { authUserId: string; role: "host" | "guest" };

export async function resolveAppNotifRecipients(
  admin: SupabaseClient,
  eventId: string,
  audience: AppNotifAudience,
): Promise<Recipient[]> {
  const wantHosts = audience === "hosts" || audience === "hosts_and_guests";
  const wantGuests = audience === "guests" || audience === "hosts_and_guests";
  const byUser = new Map<string, Recipient>();

  const { data: members } = await admin.from("event_app_members").select("auth_user_id, role").eq("event_id", eventId);
  for (const m of (members ?? []) as { auth_user_id: string; role: string }[]) {
    if (m.role === "host" && wantHosts) byUser.set(m.auth_user_id, { authUserId: m.auth_user_id, role: "host" });
    if (m.role === "guest" && wantGuests) byUser.set(m.auth_user_id, { authUserId: m.auth_user_id, role: "guest" });
  }

  if (wantHosts) {
    const [{ data: ev }, { data: ecs }] = await Promise.all([
      admin.from("events").select("client_id").eq("id", eventId).maybeSingle(),
      admin.from("event_clients").select("client_id").eq("event_id", eventId),
    ]);
    const clientIds = new Set<string>();
    if (ev?.client_id) clientIds.add(ev.client_id as string);
    for (const row of ecs ?? []) if (row.client_id) clientIds.add(row.client_id as string);
    if (clientIds.size) {
      const { data: accts } = await admin
        .from("accounts")
        .select("auth_user_id, client_id")
        .in("client_id", [...clientIds])
        .eq("account_type", "client");
      for (const a of (accts ?? []) as { auth_user_id: string }[]) {
        if (!byUser.has(a.auth_user_id)) byUser.set(a.auth_user_id, { authUserId: a.auth_user_id, role: "host" });
      }
    }
  }

  return [...byUser.values()];
}

async function resolveCompanyDjDefaults(admin: SupabaseClient): Promise<PrimaryDj> {
  const { data: company } = await admin
    .from("company_settings")
    .select("company_name, default_booking_url, default_booking_embed_html")
    .eq("id", true)
    .maybeSingle();
  return {
    employeeId: null,
    name: (company?.company_name as string | null) ?? "Xpress Entertainment",
    bookingUrl: (company?.default_booking_url as string | null) ?? "",
    bookingEmbedHtml: (company?.default_booking_embed_html as string | null) ?? "",
  };
}

/** Resolve DJ booking fields from an employee id (manual/test screens with no event DJ). */
export async function resolveDjFromEmployee(
  admin: SupabaseClient,
  employeeId: string | null | undefined,
): Promise<PrimaryDj | null> {
  if (!employeeId) return null;
  const [{ data: emp }, company] = await Promise.all([
    admin
      .from("employees")
      .select("id, first_name, last_name, stage_name, booking_url, planning_meeting_url, booking_embed_html")
      .eq("id", employeeId)
      .maybeSingle(),
    resolveCompanyDjDefaults(admin),
  ]);
  if (!emp) return null;
  const name =
    (emp.stage_name && String(emp.stage_name).trim()) ||
    [emp.first_name, emp.last_name].filter(Boolean).join(" ").trim() ||
    company.name;
  return {
    employeeId: emp.id as string,
    name,
    bookingUrl:
      (emp.booking_url && String(emp.booking_url).trim()) ||
      (emp.planning_meeting_url && String(emp.planning_meeting_url).trim()) ||
      company.bookingUrl,
    bookingEmbedHtml:
      (emp.booking_embed_html && String(emp.booking_embed_html).trim()) || company.bookingEmbedHtml,
  };
}

/** Resolve DJ from a staff auth user (sender or the viewer testing on their own device). */
export async function resolveDjFromAuthUser(
  admin: SupabaseClient,
  authUserId: string | null | undefined,
): Promise<PrimaryDj | null> {
  if (!authUserId) return null;
  const { data: emp } = await admin.from("employees").select("id").eq("auth_user_id", authUserId).maybeSingle();
  if (emp?.id) return resolveDjFromEmployee(admin, emp.id as string);
  const { data: acct } = await admin
    .from("accounts")
    .select("employee_id")
    .eq("auth_user_id", authUserId)
    .eq("account_type", "staff")
    .maybeSingle();
  return resolveDjFromEmployee(admin, acct?.employee_id as string | null);
}

export type ResolveScreenOpts = {
  /** Prefer this event's primary DJ when set. */
  eventId?: string | null;
  /** Manual send: auth user who queued the notification. */
  sentByAuthUserId?: string | null;
  /** Viewer auth user — used so staff test-to-me resolves their own booking embed. */
  viewerAuthUserId?: string | null;
  /** Explicit employee override (future screen field / MCP). */
  employeeId?: string | null;
};

/**
 * Resolve a custom screen with optional event context.
 * DJ embed fallback when there is no event DJ: explicit employee → sender → viewer → company defaults.
 */
export async function resolveScreenOptionalEvent(
  admin: SupabaseClient,
  screenId: string,
  eventIdOrOpts: string | null | ResolveScreenOpts,
): Promise<ResolvedScreen | null> {
  const opts: ResolveScreenOpts =
    typeof eventIdOrOpts === "string" || eventIdOrOpts === null
      ? { eventId: eventIdOrOpts }
      : eventIdOrOpts;

  if (opts.eventId) {
    // Still allow sender/viewer embed to win when the event has no DJ embed.
    const fromEvent = await resolveScreenForEvent(admin, screenId, opts.eventId);
    if (fromEvent?.embed_html) return fromEvent;
    // Fall through to enrich empty embeds from sender/viewer when event DJ had none.
    if (fromEvent && !fromEvent.embed_html) {
      const fallbackDj =
        (await resolveDjFromEmployee(admin, opts.employeeId)) ||
        (await resolveDjFromAuthUser(admin, opts.sentByAuthUserId)) ||
        (await resolveDjFromAuthUser(admin, opts.viewerAuthUserId));
      if (fallbackDj?.bookingEmbedHtml) {
        return {
          ...fromEvent,
          embed_html: fallbackDj.bookingEmbedHtml,
          dj: {
            name: fromEvent.dj.name || fallbackDj.name,
            booking_url: fromEvent.dj.booking_url || fallbackDj.bookingUrl,
          },
          render: {
            ...fromEvent.render,
            allowed_origins: allowedOriginsForScreen(fallbackDj.bookingEmbedHtml),
          },
        };
      }
      return fromEvent;
    }
    if (fromEvent) return fromEvent;
  }

  const { data: screen } = await admin
    .from("app_notification_screens")
    .select("id, name, heading, body_html, buttons, embed_source, custom_embed_html, is_active")
    .eq("id", screenId)
    .maybeSingle();
  if (!screen || !screen.is_active) return null;

  const dj =
    (await resolveDjFromEmployee(admin, opts.employeeId)) ||
    (await resolveDjFromAuthUser(admin, opts.sentByAuthUserId)) ||
    (await resolveDjFromAuthUser(admin, opts.viewerAuthUserId)) ||
    (await resolveCompanyDjDefaults(admin));

  const heading = renderManualTextWithoutEvent(screen.heading ?? "", dj);
  const body_html = renderManualTextWithoutEvent(screen.body_html ?? "", dj);

  let embed_html: string | null = null;
  if (screen.embed_source === "dj_booking_embed") {
    embed_html = dj.bookingEmbedHtml || null;
  } else if (screen.embed_source === "custom_html" && screen.custom_embed_html) {
    embed_html = stripUnresolvedMergeTags(
      applyDjMergeTags(screen.custom_embed_html, dj, { allowEmbed: true }),
    );
  }

  const buttons = Array.isArray(screen.buttons) ? (screen.buttons as AppScreenButton[]) : [];
  return {
    id: screen.id,
    name: screen.name,
    heading,
    body_html,
    buttons,
    embed_html,
    dj: { name: dj.name, booking_url: dj.bookingUrl },
    render: {
      mode: "webview_sandbox",
      allowed_origins: allowedOriginsForScreen(embed_html),
      open_links: "external",
    },
  };
}

/**
 * Authorize a couple-app screen fetch.
 * `contextId` is the client's `eventId` query param — build 34 always sends one.
 * It may be a real event id OR (for null-event manual sends) the message log id
 * encoded into the deep link as `?eventId=<messageId>`.
 */
export async function authorizeAppNotifScreenAccess(
  admin: SupabaseClient,
  opts: {
    screenId: string;
    callerUserId: string;
    callerAccountType: "staff" | "client" | "event_guest";
    contextId: string | null;
    resolveEventRole: (
      userId: string,
      accountType: "staff" | "client" | "event_guest",
      eventId: string,
    ) => Promise<"staff" | "host" | "guest" | null>;
  },
): Promise<
  | { ok: true; eventId: string | null; sentByAuthUserId: string | null; messageId: string | null }
  | { ok: false; status: 403 | 404; error: string }
> {
  const { screenId, callerUserId, callerAccountType, contextId } = opts;

  let contextAsMessage: {
    screenId: string | null;
    eventId: string | null;
    sentByAuthUserId: string | null;
    messageId: string;
  } | null = null;
  let eventRole: "staff" | "host" | "guest" | null = null;

  if (contextId) {
    // Build 34 compat: null-event deep links put the message log id in eventId=.
    const { data: asMessage } = await admin
      .from("app_notification_log")
      .select("id, screen_id, event_id, auth_user_id, sent_by_auth_user_id, status")
      .eq("id", contextId)
      .maybeSingle();
    if (asMessage && asMessage.auth_user_id === callerUserId) {
      contextAsMessage = {
        screenId: (asMessage.screen_id as string | null) ?? null,
        eventId: (asMessage.event_id as string | null) ?? null,
        sentByAuthUserId: (asMessage.sent_by_auth_user_id as string | null) ?? null,
        messageId: asMessage.id as string,
      };
    } else {
      eventRole = await opts.resolveEventRole(callerUserId, callerAccountType, contextId);
    }
  }

  const { data: owned } = await admin
    .from("app_notification_log")
    .select("id, event_id, sent_by_auth_user_id")
    .eq("auth_user_id", callerUserId)
    .eq("screen_id", screenId)
    .in("status", ["queued", "sent", "opened"])
    .order("queued_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const decision = decideAppNotifScreenAccess({
    screenId,
    contextId,
    callerIsStaff: callerAccountType === "staff",
    contextAsMessage,
    eventRole,
    ownedForScreen: owned
      ? {
          messageId: owned.id as string,
          eventId: (owned.event_id as string | null) ?? null,
          sentByAuthUserId: (owned.sent_by_auth_user_id as string | null) ?? null,
        }
      : null,
  });
  if (!decision.ok) return { ok: false, status: 403, error: "You don't have access to that." };
  return decision;
}

async function loadDisplayNames(admin: SupabaseClient, authUserIds: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (!authUserIds.length) return names;
  const { data: accts } = await admin
    .from("accounts")
    .select("auth_user_id, account_type, client_id, employee_id, event_guest_id, email")
    .in("auth_user_id", authUserIds);
  const clientIds = new Set<string>();
  const empIds = new Set<string>();
  const guestIds = new Set<string>();
  for (const a of accts ?? []) {
    if (a.client_id) clientIds.add(a.client_id as string);
    if (a.employee_id) empIds.add(a.employee_id as string);
    if (a.event_guest_id) guestIds.add(a.event_guest_id as string);
  }
  const [{ data: clients }, { data: emps }, { data: guests }] = await Promise.all([
    clientIds.size
      ? admin.from("clients").select("id, first_name, last_name").in("id", [...clientIds])
      : Promise.resolve({ data: [] as { id: string; first_name: string | null; last_name: string | null }[] }),
    empIds.size
      ? admin.from("employees").select("id, first_name, last_name, stage_name").in("id", [...empIds])
      : Promise.resolve({
          data: [] as { id: string; first_name: string | null; last_name: string | null; stage_name: string | null }[],
        }),
    guestIds.size
      ? admin.from("event_guests").select("id, name").in("id", [...guestIds])
      : Promise.resolve({ data: [] as { id: string; name: string | null }[] }),
  ]);
  const clientMap = new Map(
    (clients ?? []).map((c) => [c.id, [c.first_name, c.last_name].filter(Boolean).join(" ").trim()]),
  );
  const empMap = new Map(
    (emps ?? []).map((e) => [
      e.id,
      (e.stage_name && e.stage_name.trim()) || [e.first_name, e.last_name].filter(Boolean).join(" ").trim(),
    ]),
  );
  const guestMap = new Map((guests ?? []).map((g) => [g.id, (g.name ?? "").trim()]));
  for (const a of accts ?? []) {
    let name = "";
    if (a.account_type === "staff" && a.employee_id) name = empMap.get(a.employee_id as string) ?? "";
    else if (a.account_type === "client" && a.client_id) name = clientMap.get(a.client_id as string) ?? "";
    else if (a.account_type === "event_guest" && a.event_guest_id) name = guestMap.get(a.event_guest_id as string) ?? "";
    if (!name && a.email) name = a.email as string;
    if (name) names.set(a.auth_user_id as string, name);
  }
  return names;
}

/** DB-backed resolution for manual audience modes. */
export async function resolveManualAppNotifRecipients(
  admin: SupabaseClient,
  spec: ManualAudienceSpec,
): Promise<ManualRecipient[]> {
  if (spec.mode === "all") {
    const { data: tokens } = await admin.from("app_device_tokens").select("auth_user_id").eq("is_active", true);
    const tokenUserIds = [...new Set(((tokens ?? []) as { auth_user_id: string }[]).map((t) => t.auth_user_id))];
    const names = await loadDisplayNames(admin, tokenUserIds);
    return resolveManualAudienceFromFacts(spec, { tokenUserIds, names });
  }

  if (spec.mode === "users" || spec.mode === "test_to_me") {
    const ids = [...new Set((spec.authUserIds ?? []).filter(Boolean))];
    const names = await loadDisplayNames(admin, ids);
    return resolveManualAudienceFromFacts(spec, { authUserIds: ids, names });
  }

  // events / filter
  let eventQuery = admin
    .from("events")
    .select(
      "id, archived_at, demo_mode, status_id, event_date, event_statuses(name, is_lost_sale_group)",
    )
    .limit(2000);
  if (spec.mode === "events" && spec.eventIds?.length) {
    eventQuery = eventQuery.in("id", spec.eventIds);
  } else if (spec.mode === "filter") {
    eventQuery = eventQuery.is("archived_at", null);
    if (spec.eventDateFrom) eventQuery = eventQuery.gte("event_date", spec.eventDateFrom);
    if (spec.eventDateTo) eventQuery = eventQuery.lte("event_date", spec.eventDateTo);
    if (spec.statusIds?.length) eventQuery = eventQuery.in("status_id", spec.statusIds);
  }

  const { data: eventRows } = await eventQuery;
  const events: EventGateFact[] = ((eventRows ?? []) as {
    id: string;
    archived_at: string | null;
    demo_mode: boolean | null;
    status_id: string | null;
    event_date: string | null;
    event_statuses: { name?: string; is_lost_sale_group?: boolean } | { name?: string; is_lost_sale_group?: boolean }[] | null;
  }[]).map((ev) => {
    const st = Array.isArray(ev.event_statuses) ? ev.event_statuses[0] : ev.event_statuses;
    return {
      eventId: ev.id,
      archived_at: ev.archived_at,
      demo_mode: ev.demo_mode,
      status_id: ev.status_id,
      event_date: ev.event_date,
      status_name: st?.name ?? null,
      is_lost_sale_group: Boolean(st?.is_lost_sale_group),
    };
  });

  const eventIds = events.map((e) => e.eventId);
  if (!eventIds.length) return [];

  const members: EventMemberFact[] = [];
  // event_app_members
  const { data: appMembers } = await admin
    .from("event_app_members")
    .select("event_id, auth_user_id, role")
    .in("event_id", eventIds);
  for (const m of (appMembers ?? []) as { event_id: string; auth_user_id: string; role: string }[]) {
    if (m.role === "host" || m.role === "guest") {
      members.push({ eventId: m.event_id, authUserId: m.auth_user_id, role: m.role });
    }
  }

  // Client accounts as hosts (same as resolveAppNotifRecipients)
  const membership = spec.membership ?? "hosts_and_guests";
  if (membership === "hosts" || membership === "hosts_and_guests") {
    const [{ data: evClients }, { data: ecs }] = await Promise.all([
      admin.from("events").select("id, client_id").in("id", eventIds),
      admin.from("event_clients").select("event_id, client_id").in("event_id", eventIds),
    ]);
    const clientsByEvent = new Map<string, Set<string>>();
    for (const ev of evClients ?? []) {
      if (!ev.client_id) continue;
      const set = clientsByEvent.get(ev.id as string) ?? new Set();
      set.add(ev.client_id as string);
      clientsByEvent.set(ev.id as string, set);
    }
    for (const row of ecs ?? []) {
      if (!row.client_id) continue;
      const set = clientsByEvent.get(row.event_id as string) ?? new Set();
      set.add(row.client_id as string);
      clientsByEvent.set(row.event_id as string, set);
    }
    const allClientIds = [...new Set([...clientsByEvent.values()].flatMap((s) => [...s]))];
    if (allClientIds.length) {
      const { data: accts } = await admin
        .from("accounts")
        .select("auth_user_id, client_id")
        .in("client_id", allClientIds)
        .eq("account_type", "client");
      const byClient = new Map<string, string[]>();
      for (const a of (accts ?? []) as { auth_user_id: string; client_id: string }[]) {
        const list = byClient.get(a.client_id) ?? [];
        list.push(a.auth_user_id);
        byClient.set(a.client_id, list);
      }
      for (const [eventId, clientSet] of clientsByEvent) {
        for (const clientId of clientSet) {
          for (const uid of byClient.get(clientId) ?? []) {
            members.push({ eventId, authUserId: uid, role: "host" });
          }
        }
      }
    }
  }

  const userIds = [...new Set(members.map((m) => m.authUserId))];
  const names = await loadDisplayNames(admin, userIds);
  for (const m of members) m.displayName = names.get(m.authUserId);

  return resolveManualAudienceFromFacts(spec, { events, members, names });
}

async function loadEventGate(admin: SupabaseClient, eventId: string) {
  const { data: ev } = await admin
    .from("events")
    .select(
      "archived_at, demo_mode, status_id, event_date, booked_date, initial_contact_date, contract_sent_date, contract_due_date, contract_signed_date, quote_sent_date, event_statuses(name, is_lost_sale_group)",
    )
    .eq("id", eventId)
    .maybeSingle();
  if (!ev) return null;
  const st = ev.event_statuses as
    | { name?: string; is_lost_sale_group?: boolean }
    | { name?: string; is_lost_sale_group?: boolean }[]
    | null;
  const status = Array.isArray(st) ? st[0] : st;
  return {
    archived_at: (ev.archived_at as string | null) ?? null,
    demo_mode: Boolean(ev.demo_mode),
    status_id: (ev.status_id as string | null) ?? null,
    status_name: status?.name ?? null,
    is_lost_sale_group: Boolean(status?.is_lost_sale_group),
    anchors: {
      event_date: (ev.event_date as string | null) ?? null,
      booked_date: (ev.booked_date as string | null) ?? null,
      initial_contact_date: (ev.initial_contact_date as string | null) ?? null,
      contract_sent_date: (ev.contract_sent_date as string | null) ?? null,
      contract_due_date: (ev.contract_due_date as string | null) ?? null,
      contract_signed_date: (ev.contract_signed_date as string | null) ?? null,
      quote_sent_date: (ev.quote_sent_date as string | null) ?? null,
    },
  };
}

async function queueForRecipients(
  admin: SupabaseClient,
  opts: {
    template: AppNotificationTemplate;
    eventId: string;
    recipients: Recipient[];
    dedupePrefix: string;
    source?: AppNotifSource;
    sentByAuthUserId?: string | null;
  },
): Promise<{ queued: number; ids: string[] }> {
  const dj = await resolvePrimaryDj(admin, opts.eventId);
  const title = await renderAppNotifText(admin, opts.eventId, opts.template.title, dj);
  const body = await renderAppNotifText(admin, opts.eventId, opts.template.body, dj);

  const prefsRows = opts.recipients.length
    ? (
        await admin
          .from("app_notification_prefs")
          .select("auth_user_id, push_enabled, popup_enabled")
          .in(
            "auth_user_id",
            opts.recipients.map((r) => r.authUserId),
          )
      ).data
    : [];
  const prefs = new Map(
    ((prefsRows ?? []) as { auth_user_id: string; push_enabled: boolean; popup_enabled: boolean }[]).map((p) => [
      p.auth_user_id,
      p,
    ]),
  );

  const ids: string[] = [];
  for (const r of opts.recipients) {
    const pref = prefs.get(r.authUserId);
    const pushOk = pref?.push_enabled !== false;
    const popupOk = pref?.popup_enabled !== false;
    if (!pushOk && !popupOk) continue;
    if (!opts.template.send_push && !opts.template.show_as_popup) continue;

    const id = crypto.randomUUID();
    const deep_link =
      opts.template.tap_action === "screen" && opts.template.tap_screen_id
        ? deepLinkForScreen(opts.template.tap_screen_id, opts.eventId)
        : opts.template.tap_action === "tab" && opts.template.tap_tab
          ? deepLinkForTab(opts.template.tap_tab)
          : deepLinkForMessage(id);

    const row = {
      id,
      template_id: opts.template.id,
      screen_id: opts.template.tap_screen_id,
      event_id: opts.eventId,
      auth_user_id: r.authUserId,
      audience_role: r.role,
      title,
      body,
      tap_action: opts.template.tap_action,
      tap_tab: opts.template.tap_tab,
      deep_link,
      show_as_popup: opts.template.show_as_popup && popupOk,
      send_push: opts.template.send_push && pushOk,
      status: "queued",
      dedupe_key: `${opts.dedupePrefix}:${r.authUserId}`,
      source: opts.source ?? "schedule",
      sent_by_auth_user_id: opts.sentByAuthUserId ?? null,
    };
    const { error } = await admin.from("app_notification_log").insert(row);
    if (error) {
      if (/duplicate|unique/i.test(error.message)) continue;
      throw new Error(error.message);
    }
    ids.push(id);
  }
  return { queued: ids.length, ids };
}

export async function queueAppNotificationTemplate(
  admin: SupabaseClient,
  templateId: string,
  eventId: string,
  opts: { triggerKey?: string; force?: boolean } = {},
): Promise<{ queued: number; skipped?: string; ids: string[] }> {
  const { data: tpl } = await admin.from("app_notification_templates").select("*").eq("id", templateId).maybeSingle();
  if (!tpl) return { queued: 0, skipped: "template_missing", ids: [] };
  const template = tpl as AppNotificationTemplate;
  if (!template.is_active && !opts.force) return { queued: 0, skipped: "inactive", ids: [] };

  const gate = await loadEventGate(admin, eventId);
  if (!gate) return { queued: 0, skipped: "event_missing", ids: [] };
  const send = shouldSendAppNotifications({
    ...gate,
    allow_demo_mode: template.allow_demo_mode,
  });
  if (!send.ok) return { queued: 0, skipped: send.reason, ids: [] };

  const triggerKey = opts.triggerKey ?? `manual:${new Date().toISOString().slice(0, 10)}`;
  if (!opts.force) {
    const { data: existing } = await admin
      .from("app_notification_runs")
      .select("id, status")
      .eq("template_id", templateId)
      .eq("event_id", eventId)
      .eq("trigger_key", triggerKey)
      .maybeSingle();
    if (existing && existing.status !== "pending") {
      return { queued: 0, skipped: `already_${existing.status}`, ids: [] };
    }
  }

  const recipients = await resolveAppNotifRecipients(admin, eventId, template.audience);
  if (recipients.length === 0) {
    await admin.from("app_notification_runs").upsert(
      { template_id: templateId, event_id: eventId, trigger_key: triggerKey, status: "sent" },
      { onConflict: "template_id,event_id,trigger_key" },
    );
    return { queued: 0, skipped: "no_recipients", ids: [] };
  }

  const source: AppNotifSource = triggerKey.startsWith("helper:")
    ? "helper"
    : triggerKey.startsWith("status:")
      ? "status_change"
      : triggerKey.startsWith("mcp:")
        ? "mcp"
        : triggerKey.startsWith("staff_test:")
          ? "staff_test"
          : triggerKey.startsWith("manual:")
            ? "manual"
            : "schedule";

  const result = await queueForRecipients(admin, {
    template,
    eventId,
    recipients,
    dedupePrefix: `${templateId}:${eventId}:${triggerKey}`,
    source,
  });

  await admin.from("app_notification_runs").upsert(
    { template_id: templateId, event_id: eventId, trigger_key: triggerKey, status: "sent" },
    { onConflict: "template_id,event_id,trigger_key" },
  );
  return result;
}

export async function runAppNotificationsOnStatusChange(
  admin: SupabaseClient,
  eventId: string,
  statusId: string,
): Promise<{ templates: number; queued: number }> {
  const { data: templates } = await admin
    .from("app_notification_templates")
    .select("*")
    .eq("is_active", true)
    .eq("trigger_type", "status_change");
  let queued = 0;
  let matched = 0;
  for (const raw of templates ?? []) {
    const t = raw as AppNotificationTemplate;
    if (!(t.status_ids ?? []).includes(statusId)) continue;
    matched++;
    const r = await queueAppNotificationTemplate(admin, t.id, eventId, { triggerKey: `status:${statusId}` });
    queued += r.queued;
  }
  return { templates: matched, queued };
}

export async function queueAppNotificationsFromHelperActions(
  admin: SupabaseClient,
  eventId: string,
  actions: { type?: string; template_id?: string }[],
): Promise<{ queued: number }> {
  let queued = 0;
  for (let i = 0; i < actions.length; i++) {
    const act = actions[i];
    if (act?.type !== "send_app_notification" || !act.template_id) continue;
    const r = await queueAppNotificationTemplate(admin, act.template_id, eventId, {
      triggerKey: `helper:${act.template_id}:${i}`,
    });
    queued += r.queued;
  }
  return { queued };
}

export async function runScheduledAppNotifications(
  admin: SupabaseClient,
): Promise<{ matched: number; queued: number; skipped: number }> {
  const { data: settings } = await admin.from("company_settings").select("timezone").eq("id", true).maybeSingle();
  const tz = (settings?.timezone as string) || "America/New_York";
  const parts = zonedParts(new Date(), tz);
  const today = parts.date;
  const nowHm = parts.time.slice(0, 5);

  const { data: templates } = await admin
    .from("app_notification_templates")
    .select("*")
    .eq("is_active", true)
    .eq("trigger_type", "schedule");

  let matched = 0;
  let queued = 0;
  let skipped = 0;

  // Static column list so the Supabase client can type the select.
  const { data: events } = await admin
    .from("events")
    .select(
      "id, archived_at, demo_mode, status_id, event_date, booked_date, initial_contact_date, contract_sent_date, contract_due_date, contract_signed_date, quote_sent_date, event_statuses(name, is_lost_sale_group)",
    )
    .is("archived_at", null)
    .limit(2000);

  for (const raw of templates ?? []) {
    const t = raw as AppNotificationTemplate;
    if (t.schedule_days == null || !t.schedule_direction) continue;
    const sendTime = (t.schedule_send_time || "09:00:00").toString().slice(0, 5);
    if (nowHm < sendTime) continue;

    const anchorCol = ANCHOR_COLS[t.schedule_anchor] ?? "event_date";

    for (const ev of events ?? []) {
      const anchor = (ev as Record<string, unknown>)[anchorCol] as string | null;
      if (!anchor) continue;
      const target = appNotifTargetDate({
        anchorDate: anchor,
        days: t.schedule_days,
        direction: t.schedule_direction,
      });
      if (target !== today) continue;

      if ((t.sched_status_ids?.length ?? 0) > 0 && ev.status_id && !t.sched_status_ids.includes(ev.status_id as string)) {
        skipped++;
        continue;
      }

      const st = ev.event_statuses as
        | { name?: string; is_lost_sale_group?: boolean }
        | { name?: string; is_lost_sale_group?: boolean }[]
        | null;
      const status = Array.isArray(st) ? st[0] : st;
      const gate = shouldSendAppNotifications({
        archived_at: null,
        demo_mode: Boolean(ev.demo_mode),
        status_name: status?.name ?? null,
        is_lost_sale_group: Boolean(status?.is_lost_sale_group),
        allow_demo_mode: t.allow_demo_mode,
      });
      if (!gate.ok) {
        skipped++;
        continue;
      }

      matched++;
      const r = await queueAppNotificationTemplate(admin, t.id, ev.id as string, { triggerKey: target });
      queued += r.queued;
      if (r.skipped) skipped++;
    }
  }

  return { matched, queued, skipped };
}

export async function processAppNotificationOutbox(
  admin: SupabaseClient,
  limit = 50,
): Promise<{ sent: number; failed: number; error?: string }> {
  const { data: rows, error } = await admin
    .from("app_notification_log")
    .select("id, auth_user_id, title, body, deep_link, screen_id, event_id, send_push, show_as_popup, status")
    .eq("status", "queued")
    .order("queued_at", { ascending: true })
    .limit(limit);
  if (error) return { sent: 0, failed: 0, error: error.message };

  let sent = 0;
  let failed = 0;

  for (const row of (rows ?? []) as {
    id: string;
    auth_user_id: string;
    title: string;
    body: string;
    deep_link: string;
    screen_id: string | null;
    event_id: string | null;
    send_push: boolean;
    show_as_popup: boolean;
  }[]) {
    try {
      if (row.send_push) {
        const { data: tokens } = await admin
          .from("app_device_tokens")
          .select("expo_push_token")
          .eq("auth_user_id", row.auth_user_id)
          .eq("is_active", true);
        const list = ((tokens ?? []) as { expo_push_token: string }[])
          .map((t) => t.expo_push_token)
          .filter(Boolean);
        if (list.length) {
          // deepLink stays the scheme URL (may carry ?eventId= for build 34).
          // Extra fields help newer clients; never put an https URL here — build 34
          // would open it in Safari via Linking / Universal Links.
          await sendExpoPush(
            list.map((to) => ({
              to,
              title: row.title,
              body: row.body,
              sound: "default",
              data: {
                deepLink: row.deep_link,
                messageId: row.id,
                screenId: row.screen_id,
                eventId: row.event_id,
              },
            })),
          );
        }
      }
      await admin
        .from("app_notification_log")
        .update({ status: "sent", sent_at: new Date().toISOString() })
        .eq("id", row.id)
        .eq("status", "queued");
      sent++;
    } catch (err) {
      failed++;
      await admin
        .from("app_notification_log")
        .update({
          status: "failed",
          error_message: err instanceof Error ? err.message : String(err),
        })
        .eq("id", row.id)
        .eq("status", "queued");
    }
  }

  return { sent, failed };
}

export async function listPendingAppMessages(admin: SupabaseClient, authUserId: string, eventId: string) {
  // Event-scoped messages plus global broadcasts (event_id is null).
  const [{ data: eventRows }, { data: globalRows }] = await Promise.all([
    admin
      .from("app_notification_log")
      .select(
        "id, title, body, deep_link, tap_action, tap_tab, screen_id, show_as_popup, status, queued_at, sent_at, opened_at, dismissed_at, event_id",
      )
      .eq("auth_user_id", authUserId)
      .eq("event_id", eventId)
      .in("status", ["queued", "sent", "opened"])
      .order("queued_at", { ascending: false })
      .limit(50),
    admin
      .from("app_notification_log")
      .select(
        "id, title, body, deep_link, tap_action, tap_tab, screen_id, show_as_popup, status, queued_at, sent_at, opened_at, dismissed_at, event_id",
      )
      .eq("auth_user_id", authUserId)
      .is("event_id", null)
      .in("status", ["queued", "sent", "opened"])
      .order("queued_at", { ascending: false })
      .limit(50),
  ]);

  type LogRow = {
    id: string;
    title: string;
    body: string;
    deep_link: string;
    tap_action: string;
    tap_tab: string | null;
    screen_id: string | null;
    show_as_popup: boolean;
    status: string;
    queued_at: string;
    sent_at: string | null;
    opened_at: string | null;
    dismissed_at: string | null;
    event_id: string | null;
  };
  const byId = new Map<string, LogRow>();
  for (const row of [...(globalRows ?? []), ...(eventRows ?? [])] as LogRow[]) {
    byId.set(row.id, row);
  }
  const data = [...byId.values()].sort((a, b) => String(b.queued_at).localeCompare(String(a.queued_at))).slice(0, 50);

  const messages = data.map((r) => ({
    id: r.id as string,
    title: r.title as string,
    body: r.body as string,
    deep_link: r.deep_link as string,
    tap_action: r.tap_action as string,
    tap_tab: (r.tap_tab as string | null) ?? null,
    screen_id: (r.screen_id as string | null) ?? null,
    show_as_popup: Boolean(r.show_as_popup),
    status: r.status as string,
    queued_at: r.queued_at as string,
    sent_at: (r.sent_at as string | null) ?? null,
    event_id: (r.event_id as string | null) ?? null,
  }));

  const popups = messages
    .filter((m) => {
      const raw = data.find((d) => d.id === m.id);
      return m.show_as_popup && (m.status === "sent" || m.status === "queued") && !raw?.dismissed_at && !raw?.opened_at;
    })
    .map((m) => ({
      id: m.id,
      title: m.title,
      body: m.body,
      deep_link: m.deep_link,
      screen_id: m.screen_id,
    }));

  return { messages, popups };
}

export async function markAppNotification(
  admin: SupabaseClient,
  authUserId: string,
  messageId: string,
  action: "opened" | "dismissed",
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { data: row } = await admin
    .from("app_notification_log")
    .select("id, auth_user_id, status")
    .eq("id", messageId)
    .maybeSingle();
  if (!row || row.auth_user_id !== authUserId) return { ok: false, error: "not_found" };

  const patch =
    action === "opened"
      ? { status: "opened", opened_at: new Date().toISOString() }
      : { status: "dismissed", dismissed_at: new Date().toISOString() };

  const { error } = await admin.from("app_notification_log").update(patch).eq("id", messageId);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

export async function previewAppNotification(admin: SupabaseClient, templateId: string, eventId: string) {
  const { data: tpl } = await admin.from("app_notification_templates").select("*").eq("id", templateId).maybeSingle();
  if (!tpl) throw new Error("Template not found.");
  const template = tpl as AppNotificationTemplate;
  const gateEv = await loadEventGate(admin, eventId);
  if (!gateEv) throw new Error("Event not found.");
  const gate = shouldSendAppNotifications({ ...gateEv, allow_demo_mode: template.allow_demo_mode });
  const dj = await resolvePrimaryDj(admin, eventId);
  const title = await renderAppNotifText(admin, eventId, template.title, dj);
  const body = await renderAppNotifText(admin, eventId, template.body, dj);
  const screen =
    template.tap_action === "screen" && template.tap_screen_id
      ? await resolveScreenForEvent(admin, template.tap_screen_id, eventId)
      : null;
  const recipients = await resolveAppNotifRecipients(admin, eventId, template.audience);
  return { title, body, dj, screen, recipients, gate };
}

export type ManualNotifPayload = {
  title: string;
  body: string;
  tap_action: AppNotifTapAction;
  tap_tab?: string | null;
  tap_screen_id?: string | null;
  show_as_popup: boolean;
  send_push: boolean;
};

async function loadPrefsForUsers(admin: SupabaseClient, authUserIds: string[]): Promise<ManualNotifPref[]> {
  if (!authUserIds.length) return [];
  const { data } = await admin
    .from("app_notification_prefs")
    .select("auth_user_id, push_enabled, popup_enabled")
    .in("auth_user_id", authUserIds);
  return ((data ?? []) as { auth_user_id: string; push_enabled: boolean; popup_enabled: boolean }[]).map((p) => ({
    authUserId: p.auth_user_id,
    pushEnabled: p.push_enabled,
    popupEnabled: p.popup_enabled,
  }));
}

async function renderManualCopy(
  admin: SupabaseClient,
  text: string,
  eventId: string | null | undefined,
  djCache: Map<string, PrimaryDj>,
  companyDj: PrimaryDj,
): Promise<string> {
  if (!eventId) return renderManualTextWithoutEvent(text, companyDj);
  let dj = djCache.get(eventId);
  if (!dj) {
    dj = await resolvePrimaryDj(admin, eventId);
    djCache.set(eventId, dj);
  }
  const rendered = await renderAppNotifText(admin, eventId, text, dj);
  return stripUnresolvedMergeTags(rendered);
}

/** Preview recipients + sample copy for a manual broadcast. Never queues. */
export async function previewManualAppNotification(
  admin: SupabaseClient,
  payload: ManualNotifPayload,
  audience: ManualAudienceSpec,
): Promise<{
  title: string;
  body: string;
  recipients: ManualRecipient[];
  recipient_count: number;
  sample_names: string[];
  skipped_opt_out: number;
  screen: ResolvedScreen | null;
}> {
  if (!payload.send_push && !payload.show_as_popup) {
    throw new Error("Enable push and/or in-app popup.");
  }
  if (payload.tap_action === "tab") {
    const tab = payload.tap_tab ?? "";
    if (!(APP_NOTIF_TABS as readonly string[]).includes(tab)) throw new Error("Pick a valid app tab.");
  }
  if (payload.tap_action === "screen" && !payload.tap_screen_id) {
    throw new Error("Pick a custom screen for the tap action.");
  }

  const raw = await resolveManualAppNotifRecipients(admin, audience);
  const prefs = await loadPrefsForUsers(
    admin,
    raw.map((r) => r.authUserId),
  );
  const { kept, skippedOptOut } = applyManualNotifPrefs(raw, prefs, {
    sendPush: payload.send_push,
    showAsPopup: payload.show_as_popup,
  });

  const companyDj = await resolveCompanyDjDefaults(admin);
  const djCache = new Map<string, PrimaryDj>();
  const sampleEventId = kept.find((r) => r.eventId)?.eventId ?? null;
  const title = await renderManualCopy(admin, payload.title, sampleEventId, djCache, companyDj);
  const body = await renderManualCopy(admin, payload.body, sampleEventId, djCache, companyDj);
  const screen =
    payload.tap_action === "screen" && payload.tap_screen_id
      ? await resolveScreenOptionalEvent(admin, payload.tap_screen_id, sampleEventId)
      : null;

  const sample_names = kept
    .map((r) => r.displayName || r.authUserId.slice(0, 8))
    .filter(Boolean)
    .slice(0, 12);

  return {
    title,
    body,
    recipients: kept,
    recipient_count: kept.length,
    sample_names,
    skipped_opt_out: skippedOptOut,
    screen,
  };
}

/**
 * Queue a manual broadcast into app_notification_log.
 * Caller must enforce admin permission + explicit confirm in UI/MCP.
 */
export async function queueManualAppNotification(
  admin: SupabaseClient,
  payload: ManualNotifPayload,
  audience: ManualAudienceSpec,
  opts: {
    sentByAuthUserId?: string | null;
    source: Extract<AppNotifSource, "manual" | "mcp" | "staff_test">;
    /** Unique suffix for dedupe (e.g. ISO timestamp). */
    triggerKey?: string;
    drain?: boolean;
  },
): Promise<{
  queued: number;
  ids: string[];
  broadcast_id: string;
  recipient_count: number;
  skipped_opt_out: number;
  drain?: { sent: number; failed: number; error?: string };
}> {
  const preview = await previewManualAppNotification(admin, payload, audience);
  const triggerKey = opts.triggerKey ?? `${opts.source}:${new Date().toISOString()}`;
  const broadcastId = crypto.randomUUID();
  const sentBy = opts.sentByAuthUserId ?? null;

  const { error: bErr } = await admin.from("app_notification_broadcasts").insert({
    id: broadcastId,
    title: payload.title,
    body: payload.body,
    audience: audience as unknown as Record<string, unknown>,
    recipient_count: preview.recipient_count,
    sent_by_auth_user_id: sentBy,
    source: opts.source,
    tap_action: payload.tap_action,
    tap_tab: payload.tap_tab ?? null,
    tap_screen_id: payload.tap_screen_id ?? null,
    show_as_popup: payload.show_as_popup,
    send_push: payload.send_push,
  });
  if (bErr) throw new Error(bErr.message);

  const companyDj = await resolveCompanyDjDefaults(admin);
  const djCache = new Map<string, PrimaryDj>();
  const prefs = await loadPrefsForUsers(
    admin,
    preview.recipients.map((r) => r.authUserId),
  );
  const prefMap = new Map(prefs.map((p) => [p.authUserId, p]));
  const ids: string[] = [];

  for (const r of preview.recipients) {
    const pref = prefMap.get(r.authUserId);
    const pushOk = pref?.pushEnabled !== false;
    const popupOk = pref?.popupEnabled !== false;
    const send_push = payload.send_push && pushOk;
    const show_as_popup = payload.show_as_popup && popupOk;
    if (!send_push && !show_as_popup) continue;

    const title = await renderManualCopy(admin, payload.title, r.eventId, djCache, companyDj);
    const body = await renderManualCopy(admin, payload.body, r.eventId, djCache, companyDj);
    const id = crypto.randomUUID();
    // Prefer real event id; for null-event manual/test sends encode the message id
    // as ?eventId= so xpress-client build 34 still fetches the screen.
    const deep_link =
      payload.tap_action === "screen" && payload.tap_screen_id
        ? deepLinkForScreen(payload.tap_screen_id, r.eventId ?? id)
        : payload.tap_action === "tab" && payload.tap_tab
          ? deepLinkForTab(payload.tap_tab)
          : deepLinkForMessage(id);

    const row = {
      id,
      template_id: null,
      screen_id: payload.tap_screen_id ?? null,
      event_id: r.eventId ?? null,
      auth_user_id: r.authUserId,
      audience_role: r.role,
      title,
      body,
      tap_action: payload.tap_action,
      tap_tab: payload.tap_tab ?? null,
      deep_link,
      show_as_popup,
      send_push,
      status: "queued",
      dedupe_key: `broadcast:${broadcastId}:${triggerKey}:${r.authUserId}`,
      source: opts.source,
      sent_by_auth_user_id: sentBy,
      broadcast_id: broadcastId,
    };
    const { error } = await admin.from("app_notification_log").insert(row);
    if (error) {
      if (/duplicate|unique/i.test(error.message)) continue;
      throw new Error(error.message);
    }
    ids.push(id);
  }

  let drain: { sent: number; failed: number; error?: string } | undefined;
  if (opts.drain) {
    drain = await processAppNotificationOutbox(admin, Math.max(ids.length, 50));
  }

  return {
    queued: ids.length,
    ids,
    broadcast_id: broadcastId,
    recipient_count: preview.recipient_count,
    skipped_opt_out: preview.skipped_opt_out,
    drain,
  };
}

/** Send a test push to one auth user's couple-app device tokens (typically the admin). */
export async function queueAppNotificationTestToUser(
  admin: SupabaseClient,
  payload: ManualNotifPayload,
  authUserId: string,
  opts: { sentByAuthUserId?: string | null; source?: "staff_test" | "mcp"; drain?: boolean },
) {
  return queueManualAppNotification(
    admin,
    payload,
    { mode: "test_to_me", authUserIds: [authUserId] },
    {
      sentByAuthUserId: opts.sentByAuthUserId ?? authUserId,
      source: opts.source ?? "staff_test",
      drain: opts.drain ?? true,
    },
  );
}
