/**
 * Batch App Migration Sender — list upcoming booked events and send the
 * "Switch from Vibo" email/SMS templates in controlled batches.
 *
 * Email uses sendTemplateEmail (merge tags, branded_shell, join-link fill via
 * processOutbox). SMS mirrors sendAppDemo's queue path so <app_host_link> is
 * filled before HighLevel drain (queueTemplateSend.sendSms strips angled tags).
 */
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { companyLocalDate, DEFAULT_COMPANY_TZ } from "@/lib/companyTimezone";
import { placeAppStoreLink, placeJoinLinkTags } from "@/lib/eventAccess";
import { ensureJoinLinks } from "@/lib/eventAccessServer";
import { XPRESS_IOS_APP_STORE_URL } from "@/lib/demoModeCopy";
import { sendTemplateEmail } from "@/lib/queueTemplateSend";
import { isPhoneOptedOut } from "@/lib/smsOptOut";
import { processSmsOutbox } from "@/lib/highlevel";
import {
  APP_MIGRATION_EMAIL_TEMPLATE_ID,
  APP_MIGRATION_EMAIL_TEMPLATE_NAME,
  APP_MIGRATION_SMS_TEMPLATE_ID,
  APP_MIGRATION_SMS_TEMPLATE_NAME,
  clientDisplayName,
  decideChannelSend,
  filterMigrationEvents,
  hasViboLink,
  isVillaEvent,
  limitMigrationEvents,
  migrationSmsPurpose,
  resolveMigrationSendChannels,
  smsTemplateFingerprint,
  summarizeMigrationEvents,
  validateSendPayload,
  type AppStatusFilter,
  type BookingTypeFilter,
  type MigrationEventRow,
  type MigrationEventSendResult,
  type MigrationSendSummary,
  type MigrationStatusFilter,
  type MigrationSummary,
  type MigrationTemplateOpt,
} from "@/lib/appMigrationLogic";

export * from "@/lib/appMigrationLogic";

type One<T> = T | T[] | null | undefined;
function first<T>(v: One<T>): T | null {
  if (!v) return null;
  return Array.isArray(v) ? (v[0] ?? null) : v;
}

async function renderTags(admin: SupabaseClient, eventId: string, template: string): Promise<string> {
  const { data, error } = await admin.rpc("render_merge_tags", { p_event_id: eventId, p_template: template });
  if (error) throw new Error(error.message);
  return (data as string) ?? template;
}

export async function loadMigrationTemplates(admin: SupabaseClient): Promise<{
  emailTemplates: MigrationTemplateOpt[];
  smsTemplates: MigrationTemplateOpt[];
  defaultEmailTemplateId: string | null;
  defaultSmsTemplateId: string | null;
}> {
  const { data, error } = await admin
    .from("email_templates")
    .select("id, name, is_sms")
    .eq("is_active", true)
    .order("name");
  if (error) throw new Error(error.message);
  const all = (data ?? []) as { id: string; name: string; is_sms: boolean | null }[];
  const emailTemplates = all
    .filter((t) => !t.is_sms)
    .map((t) => ({ id: t.id, name: t.name, is_sms: false }));
  const smsTemplates = all
    .filter((t) => t.is_sms === true)
    .map((t) => ({ id: t.id, name: t.name, is_sms: true }));

  const defaultEmail =
    emailTemplates.find((t) => t.id === APP_MIGRATION_EMAIL_TEMPLATE_ID)?.id ??
    emailTemplates.find((t) => t.name === APP_MIGRATION_EMAIL_TEMPLATE_NAME)?.id ??
    null;
  const defaultSms =
    smsTemplates.find((t) => t.id === APP_MIGRATION_SMS_TEMPLATE_ID)?.id ??
    smsTemplates.find((t) => t.name === APP_MIGRATION_SMS_TEMPLATE_NAME)?.id ??
    null;

  return { emailTemplates, smsTemplates, defaultEmailTemplateId: defaultEmail, defaultSmsTemplateId: defaultSms };
}

export async function listMigrationEvents(
  admin: SupabaseClient,
  opts: {
    from?: string | null;
    to?: string | null;
    includePast?: boolean;
    emailTemplateId?: string | null;
    smsTemplateId?: string | null;
    todayYmd?: string;
  } = {},
): Promise<{ events: MigrationEventRow[]; todayYmd: string }> {
  const { data: tzRow } = await admin.from("company_settings").select("timezone").eq("id", true).maybeSingle();
  const todayYmd = opts.todayYmd ?? companyLocalDate((tzRow?.timezone as string) || DEFAULT_COMPANY_TZ);

  const { data: statuses, error: stErr } = await admin
    .from("event_statuses")
    .select("id")
    .eq("is_booked_group", true);
  if (stErr) throw new Error(stErr.message);
  const bookedIds = (statuses ?? []).map((s) => s.id as string);
  if (bookedIds.length === 0) return { events: [], todayYmd };

  let q = admin
    .from("events")
    .select(
      "id, name, event_date, custom_fields, planning_seeded, demo_mode, archived_at, client_id, status_id, venue_id, client:clients(id, first_name, last_name, email, cell_phone), status:event_statuses(name), venue:venues(name)",
    )
    .is("archived_at", null)
    .eq("demo_mode", false)
    .in("status_id", bookedIds)
    .order("event_date", { ascending: true });

  const from = opts.includePast ? (opts.from ?? null) : (opts.from ?? todayYmd);
  const to = opts.to ?? null;
  if (from) q = q.gte("event_date", from);
  if (to) q = q.lte("event_date", to);

  const { data: events, error } = await q;
  if (error) throw new Error(error.message);
  const list = events ?? [];
  if (list.length === 0) return { events: [], todayYmd };

  const eventIds = list.map((e) => e.id as string);
  const emailTemplateId = opts.emailTemplateId?.trim() || null;
  const smsTemplateId = opts.smsTemplateId?.trim() || null;

  const [joinLinksRes, membersRes, songsRes, answersRes, emailLogsRes, smsLogsRes, smsTplRes] = await Promise.all([
    admin.from("event_join_links").select("event_id").in("event_id", eventIds),
    admin.from("event_app_members").select("event_id").in("event_id", eventIds),
    admin.from("planning_songs").select("event_id").in("event_id", eventIds),
    admin.from("planning_question_answers").select("event_id").in("event_id", eventIds),
    emailTemplateId
      ? admin
          .from("email_log")
          .select("event_id, created_at, sent_at, status")
          .eq("template_id", emailTemplateId)
          .in("event_id", eventIds)
          .not("status", "in", "(failed,blocked)")
      : Promise.resolve({
          data: [] as { event_id: string; created_at: string; sent_at: string | null; status: string }[],
          error: null,
        }),
    smsTemplateId
      ? admin
          .from("sms_log")
          .select("event_id, created_at, sent_at, status, purpose, body")
          .in("event_id", eventIds)
          .not("status", "in", "(failed,blocked)")
      : Promise.resolve({
          data: [] as {
            event_id: string;
            created_at: string;
            sent_at: string | null;
            status: string;
            purpose: string | null;
            body: string | null;
          }[],
          error: null,
        }),
    smsTemplateId
      ? admin.from("email_templates").select("body_html").eq("id", smsTemplateId).maybeSingle()
      : Promise.resolve({ data: null as { body_html?: string | null } | null, error: null }),
  ]);

  if (joinLinksRes.error) throw new Error(joinLinksRes.error.message);
  if (membersRes.error) throw new Error(membersRes.error.message);
  if (songsRes.error) throw new Error(songsRes.error.message);
  if (answersRes.error) throw new Error(answersRes.error.message);
  if (emailLogsRes.error) throw new Error(emailLogsRes.error.message);
  if (smsLogsRes.error) throw new Error(smsLogsRes.error.message);

  const joinSet = new Set((joinLinksRes.data ?? []).map((r) => r.event_id as string));
  const memberCount = new Map<string, number>();
  for (const row of membersRes.data ?? []) {
    const id = row.event_id as string;
    memberCount.set(id, (memberCount.get(id) ?? 0) + 1);
  }
  const songCount = new Map<string, number>();
  for (const row of songsRes.data ?? []) {
    const id = row.event_id as string;
    songCount.set(id, (songCount.get(id) ?? 0) + 1);
  }
  const answerSet = new Set((answersRes.data ?? []).map((r) => r.event_id as string));

  const emailSentAt = new Map<string, string>();
  for (const row of emailLogsRes.data ?? []) {
    const id = row.event_id as string;
    const at = (row.sent_at as string | null) || (row.created_at as string);
    const prev = emailSentAt.get(id);
    if (!prev || at < prev) emailSentAt.set(id, at);
  }

  const purpose = smsTemplateId ? migrationSmsPurpose(smsTemplateId) : null;
  const fingerprint = smsTemplateFingerprint(smsTplRes.data?.body_html ?? null);
  const smsSentAt = new Map<string, string>();
  for (const row of smsLogsRes.data ?? []) {
    const id = row.event_id as string;
    const matchesPurpose = purpose && row.purpose === purpose;
    const matchesBody =
      fingerprint && typeof row.body === "string" && row.body.toLowerCase().includes(fingerprint.toLowerCase());
    if (!matchesPurpose && !matchesBody) continue;
    const at = (row.sent_at as string | null) || (row.created_at as string);
    const prev = smsSentAt.get(id);
    if (!prev || at < prev) smsSentAt.set(id, at);
  }

  const rows: MigrationEventRow[] = list.map((e) => {
    const client = first(
      e.client as One<{
        first_name?: string | null;
        last_name?: string | null;
        email?: string | null;
        cell_phone?: string | null;
      }>,
    );
    const status = first(e.status as One<{ name?: string | null }>);
    const venue = first(e.venue as One<{ name?: string | null }>);
    const statusName = status?.name ?? null;
    const venueName = venue?.name ?? null;
    const songs = songCount.get(e.id as string) ?? 0;
    const planningSeeded = Boolean(e.planning_seeded);
    const hasAnswers = answerSet.has(e.id as string);
    return {
      id: e.id as string,
      name: (e.name as string) || "Untitled event",
      event_date: (e.event_date as string | null) ?? null,
      status_name: statusName,
      venue_name: venueName,
      is_villa: isVillaEvent(statusName, venueName),
      client_name: clientDisplayName(client),
      client_email: client?.email?.trim() || null,
      client_cell: client?.cell_phone?.trim() || null,
      has_vibo_link: hasViboLink(e.custom_fields),
      has_join_link: joinSet.has(e.id as string),
      app_joined_count: memberCount.get(e.id as string) ?? 0,
      xos_song_count: songs,
      has_xos_planning: planningSeeded || songs > 0 || hasAnswers,
      migration_email_sent_at: emailSentAt.get(e.id as string) ?? null,
      migration_sms_sent_at: smsSentAt.get(e.id as string) ?? null,
    };
  });

  return { events: rows, todayYmd };
}

async function sendMigrationSms(
  admin: SupabaseClient,
  eventId: string,
  templateId: string,
  clientId: string | null,
): Promise<void> {
  const { data: tpl, error: tplErr } = await admin
    .from("email_templates")
    .select("id, body_html, is_active, is_sms, sms_marketing")
    .eq("id", templateId)
    .eq("is_active", true)
    .eq("is_sms", true)
    .maybeSingle();
  if (tplErr) throw new Error(tplErr.message);
  if (!tpl) throw new Error("SMS template not found.");

  const { data: client } = clientId
    ? await admin.from("clients").select("cell_phone").eq("id", clientId).maybeSingle()
    : { data: null };
  const toPhone = (client?.cell_phone ?? "").trim();
  if (!toPhone) throw new Error("No mobile number to text.");
  if (await isPhoneOptedOut(admin, toPhone)) throw new Error("This number is opted out (STOP).");

  const links = await ensureJoinLinks(admin, eventId, null);
  const hostUrl = links.find((l) => l.role === "host")?.url ?? "";
  if (!hostUrl) throw new Error("Could not create the host join link.");

  const rendered = await renderTags(admin, eventId, tpl.body_html ?? "");
  const { data: plain } = await admin.rpc("xos_html_to_sms", { p_html: rendered });
  let body = ((plain as string) || rendered).trim();
  body = placeJoinLinkTags(body, { host: hostUrl, guest: null });
  body = placeAppStoreLink(body, XPRESS_IOS_APP_STORE_URL);
  if (!body) throw new Error("SMS body is empty.");

  const purpose = migrationSmsPurpose(templateId);
  const insert = await admin
    .from("sms_log")
    .insert({
      event_id: eventId,
      client_id: clientId,
      to_number: toPhone,
      body,
      status: "queued",
      is_marketing: Boolean(tpl.sms_marketing),
      bypass_comms_pause: true,
      purpose,
    })
    .select("id")
    .single();

  let queuedId = insert.data?.id as string | undefined;
  if (insert.error) {
    const fallback = await admin
      .from("sms_log")
      .insert({
        event_id: eventId,
        client_id: clientId,
        to_number: toPhone,
        body,
        status: "queued",
        is_marketing: Boolean(tpl.sms_marketing),
        bypass_comms_pause: true,
      })
      .select("id")
      .single();
    if (fallback.error) throw new Error(fallback.error.message);
    queuedId = fallback.data?.id as string;
  }
  if (!queuedId) throw new Error("SMS queue failed.");
  await processSmsOutbox(admin, { onlyIds: [queuedId] });
}

async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }
  const n = Math.max(1, Math.min(concurrency, items.length || 1));
  await Promise.all(Array.from({ length: n }, () => worker()));
  return results;
}

export type MigrationEventsPayload = {
  todayYmd: string;
  events: MigrationEventRow[];
  allEvents: MigrationEventRow[];
  summary: MigrationSummary;
  emailTemplates: MigrationTemplateOpt[];
  smsTemplates: MigrationTemplateOpt[];
  defaultEmailTemplateId: string | null;
  defaultSmsTemplateId: string | null;
};

/** Shared list/status payload for GET /api/app-migration/events and MCP. */
export async function loadMigrationEventsPayload(
  admin: SupabaseClient,
  opts: {
    from?: string | null;
    to?: string | null;
    includePast?: boolean;
    bookingType?: BookingTypeFilter | string | null;
    appStatus?: AppStatusFilter | string | null;
    migrationStatus?: MigrationStatusFilter | string | null;
    search?: string | null;
    emailTemplateId?: string | null;
    smsTemplateId?: string | null;
    limit?: number | null;
  } = {},
): Promise<MigrationEventsPayload> {
  const templates = await loadMigrationTemplates(admin);
  const emailId = opts.emailTemplateId?.trim() || templates.defaultEmailTemplateId;
  const smsId = opts.smsTemplateId?.trim() || templates.defaultSmsTemplateId;

  const { events, todayYmd } = await listMigrationEvents(admin, {
    from: opts.from,
    to: opts.to,
    includePast: opts.includePast === true,
    emailTemplateId: emailId,
    smsTemplateId: smsId,
  });

  const bookingType = (opts.bookingType as BookingTypeFilter) || "all";
  const appStatus = (opts.appStatus as AppStatusFilter) || "all";
  const migrationStatus = (opts.migrationStatus as MigrationStatusFilter) || "all";
  const search = opts.search ?? "";
  const emailEnabled = Boolean(emailId);
  const smsEnabled = Boolean(smsId);

  const filtered =
    bookingType === "all" && appStatus === "all" && migrationStatus === "all" && !search.trim()
      ? events
      : filterMigrationEvents(events, {
          bookingType,
          appStatus,
          migrationStatus,
          search,
          emailEnabled,
          smsEnabled,
        });

  const summary = summarizeMigrationEvents(events, { emailEnabled, smsEnabled });
  const limited = limitMigrationEvents(filtered, opts.limit);

  return {
    todayYmd,
    events: limited,
    allEvents: events,
    summary,
    emailTemplates: templates.emailTemplates,
    smsTemplates: templates.smsTemplates,
    defaultEmailTemplateId: templates.defaultEmailTemplateId,
    defaultSmsTemplateId: templates.defaultSmsTemplateId,
  };
}

export type PreparedMigrationSend = {
  eventIds: string[];
  emailTemplateId: string | null;
  smsTemplateId: string | null;
  sendEmail: boolean;
  sendSms: boolean;
  skipAlreadySent: boolean;
  defaultEmailTemplateId: string | null;
  defaultSmsTemplateId: string | null;
};

/**
 * Resolve + validate a migration batch the same way for the HTTP API and MCP.
 * Does not send — callers pass the result into sendMigrationBatch / preview.
 */
export async function prepareMigrationSend(
  admin: SupabaseClient,
  input: {
    eventIds: unknown;
    sendEmail?: boolean;
    sendSms?: boolean;
    emailTemplateId?: string | null;
    smsTemplateId?: string | null;
    skipAlreadySent?: boolean;
  },
): Promise<{ ok: true; prepared: PreparedMigrationSend } | { ok: false; error: string; status: number }> {
  const templates = await loadMigrationTemplates(admin);
  const channels = resolveMigrationSendChannels({
    sendEmail: input.sendEmail,
    sendSms: input.sendSms,
    emailTemplateId: input.emailTemplateId,
    smsTemplateId: input.smsTemplateId,
    defaultEmailTemplateId: templates.defaultEmailTemplateId,
    defaultSmsTemplateId: templates.defaultSmsTemplateId,
  });
  if (!channels.ok) return channels;

  const validated = validateSendPayload({
    eventIds: input.eventIds,
    emailTemplateId: channels.emailTemplateId,
    smsTemplateId: channels.smsTemplateId,
  });
  if (!validated.ok) return validated;

  return {
    ok: true,
    prepared: {
      eventIds: validated.eventIds,
      emailTemplateId: channels.emailTemplateId,
      smsTemplateId: channels.smsTemplateId,
      sendEmail: channels.sendEmail,
      sendSms: channels.sendSms,
      skipAlreadySent: input.skipAlreadySent !== false,
      defaultEmailTemplateId: templates.defaultEmailTemplateId,
      defaultSmsTemplateId: templates.defaultSmsTemplateId,
    },
  };
}

/** Preview payload for MCP confirm receipts — no outbox writes. */
export async function previewMigrationBatch(
  admin: SupabaseClient,
  prepared: PreparedMigrationSend,
): Promise<{
  event_count: number;
  event_ids: string[];
  send_email: boolean;
  send_sms: boolean;
  email_template_id: string | null;
  sms_template_id: string | null;
  skip_already_sent: boolean;
  events: { id: string; name: string; event_date: string | null; client_name: string | null }[];
  effect: string;
}> {
  const { data, error } = await admin
    .from("events")
    .select("id, name, event_date, client:clients(first_name, last_name)")
    .in("id", prepared.eventIds);
  if (error) throw new Error(error.message);

  const byId = new Map(
    (data ?? []).map((row) => {
      const client = first(
        row.client as One<{ first_name?: string | null; last_name?: string | null }>,
      );
      return [
        row.id as string,
        {
          id: row.id as string,
          name: (row.name as string) || "Untitled event",
          event_date: (row.event_date as string | null) ?? null,
          client_name: clientDisplayName(client),
        },
      ] as const;
    }),
  );

  const events = prepared.eventIds.map(
    (id) => byId.get(id) ?? { id, name: id, event_date: null, client_name: null },
  );

  const channels: string[] = [];
  if (prepared.sendEmail) channels.push("email");
  if (prepared.sendSms) channels.push("SMS");

  return {
    event_count: prepared.eventIds.length,
    event_ids: prepared.eventIds,
    send_email: prepared.sendEmail,
    send_sms: prepared.sendSms,
    email_template_id: prepared.emailTemplateId,
    sms_template_id: prepared.smsTemplateId,
    skip_already_sent: prepared.skipAlreadySent,
    events,
    effect: `Queue App Migration ${channels.join(" + ")} for ${prepared.eventIds.length} explicit event id(s).`,
  };
}

export async function sendMigrationBatch(
  admin: SupabaseClient,
  input: {
    eventIds: string[];
    emailTemplateId?: string | null;
    smsTemplateId?: string | null;
    sendEmail?: boolean;
    sendSms?: boolean;
    skipAlreadySent?: boolean;
    concurrency?: number;
    /** When set, skips prepareMigrationSend (already validated). */
    prepared?: PreparedMigrationSend;
  },
): Promise<MigrationSendSummary> {
  let emailTemplateId = input.emailTemplateId?.trim() || null;
  let smsTemplateId = input.smsTemplateId?.trim() || null;
  let eventIds = input.eventIds;
  let skipAlreadySent = input.skipAlreadySent !== false;

  if (input.prepared) {
    emailTemplateId = input.prepared.emailTemplateId;
    smsTemplateId = input.prepared.smsTemplateId;
    eventIds = input.prepared.eventIds;
    skipAlreadySent = input.prepared.skipAlreadySent;
  } else if (input.sendEmail !== undefined || input.sendSms !== undefined) {
    const prepared = await prepareMigrationSend(admin, input);
    if (!prepared.ok) throw new Error(prepared.error);
    emailTemplateId = prepared.prepared.emailTemplateId;
    smsTemplateId = prepared.prepared.smsTemplateId;
    eventIds = prepared.prepared.eventIds;
    skipAlreadySent = prepared.prepared.skipAlreadySent;
  }

  const validated = validateSendPayload({
    eventIds,
    emailTemplateId,
    smsTemplateId,
  });
  if (!validated.ok) throw new Error(validated.error);

  const concurrency = input.concurrency ?? 3;

  const { data: eventRows, error: evErr } = await admin
    .from("events")
    .select("id, name, client_id, custom_fields, client:clients(email, cell_phone, first_name, last_name)")
    .in("id", validated.eventIds);
  if (evErr) throw new Error(evErr.message);
  const metaById = new Map(
    (eventRows ?? []).map((e) => {
      const client = first(
        e.client as One<{
          email?: string | null;
          cell_phone?: string | null;
          first_name?: string | null;
          last_name?: string | null;
        }>,
      );
      return [
        e.id as string,
        {
          name: (e.name as string) || "Untitled event",
          client_id: (e.client_id as string | null) ?? null,
          client_email: client?.email?.trim() || null,
          client_cell: client?.cell_phone?.trim() || null,
        },
      ] as const;
    }),
  );

  const emailSentAt = new Map<string, string>();
  if (emailTemplateId) {
    const { data: logs, error } = await admin
      .from("email_log")
      .select("event_id, created_at, sent_at, status")
      .eq("template_id", emailTemplateId)
      .in("event_id", validated.eventIds)
      .not("status", "in", "(failed,blocked)");
    if (error) throw new Error(error.message);
    for (const row of logs ?? []) {
      const id = row.event_id as string;
      const at = (row.sent_at as string | null) || (row.created_at as string);
      const prev = emailSentAt.get(id);
      if (!prev || at < prev) emailSentAt.set(id, at);
    }
  }

  const smsSentAt = new Map<string, string>();
  if (smsTemplateId) {
    const purpose = migrationSmsPurpose(smsTemplateId);
    const { data: tpl } = await admin.from("email_templates").select("body_html").eq("id", smsTemplateId).maybeSingle();
    const fingerprint = smsTemplateFingerprint(tpl?.body_html ?? null);
    const { data: logs, error } = await admin
      .from("sms_log")
      .select("event_id, created_at, sent_at, status, purpose, body")
      .in("event_id", validated.eventIds)
      .not("status", "in", "(failed,blocked)");
    if (error) throw new Error(error.message);
    for (const row of logs ?? []) {
      const id = row.event_id as string;
      const matchesPurpose = row.purpose === purpose;
      const matchesBody =
        fingerprint && typeof row.body === "string" && row.body.toLowerCase().includes(fingerprint.toLowerCase());
      if (!matchesPurpose && !matchesBody) continue;
      const at = (row.sent_at as string | null) || (row.created_at as string);
      const prev = smsSentAt.get(id);
      if (!prev || at < prev) smsSentAt.set(id, at);
    }
  }

  const results = await mapPool(validated.eventIds, concurrency, async (eventId) => {
    const meta = metaById.get(eventId);
    const eventName = meta?.name ?? eventId;
    if (!meta) {
      return {
        eventId,
        eventName,
        email: "none" as const,
        sms: "none" as const,
        reason: "Event not found.",
      };
    }

    const emailDecision = decideChannelSend({
      enabled: Boolean(emailTemplateId),
      alreadySentAt: emailSentAt.get(eventId) ?? null,
      skipAlreadySent,
      hasContact: Boolean(meta.client_email),
      missingContactReason: "No client email on file.",
    });
    const smsDecision = decideChannelSend({
      enabled: Boolean(smsTemplateId),
      alreadySentAt: smsSentAt.get(eventId) ?? null,
      skipAlreadySent,
      hasContact: Boolean(meta.client_cell),
      missingContactReason: "No client cell on file.",
    });

    let email: MigrationEventSendResult["email"] =
      emailDecision.action === "none" ? "none" : emailDecision.action === "skip" ? "skipped" : "sent";
    let sms: MigrationEventSendResult["sms"] =
      smsDecision.action === "none" ? "none" : smsDecision.action === "skip" ? "skipped" : "sent";
    const reasons: string[] = [];
    if (emailDecision.action === "skip" && emailDecision.reason) reasons.push(`Email: ${emailDecision.reason}`);
    if (smsDecision.action === "skip" && smsDecision.reason) reasons.push(`SMS: ${smsDecision.reason}`);

    try {
      if (emailDecision.action === "send" && emailTemplateId) {
        await sendTemplateEmail(admin, {
          eventId,
          templateId: emailTemplateId,
          to: "primary_client",
        });
        email = "sent";
      }
    } catch (err) {
      email = "error";
      reasons.push(`Email: ${err instanceof Error ? err.message : "Send failed."}`);
    }

    try {
      if (smsDecision.action === "send" && smsTemplateId) {
        await sendMigrationSms(admin, eventId, smsTemplateId, meta.client_id);
        sms = "sent";
      }
    } catch (err) {
      sms = "error";
      reasons.push(`SMS: ${err instanceof Error ? err.message : "Send failed."}`);
    }

    return {
      eventId,
      eventName,
      email,
      sms,
      reason: reasons.length ? reasons.join(" ") : undefined,
    };
  });

  let emailsSent = 0;
  let smsSent = 0;
  let skipped = 0;
  let failed = 0;
  for (const r of results) {
    if (r.email === "sent") emailsSent += 1;
    if (r.sms === "sent") smsSent += 1;
    if (r.email === "skipped") skipped += 1;
    if (r.sms === "skipped") skipped += 1;
    if (r.email === "error" || r.sms === "error") failed += 1;
    if (r.email === "none" && r.sms === "none" && r.reason) failed += 1;
  }

  return { emailsSent, smsSent, skipped, failed, results };
}
