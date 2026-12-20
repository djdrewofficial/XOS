import type { SupabaseClient } from "@supabase/supabase-js";
import { inviteClientToXos, sendAccountInvite, sendPasswordReset } from "@/lib/accounts";
import { executeBookingHelper, previewHelperSms } from "@/lib/bookingHelperRun";
import { inviteEffect } from "@/lib/officeEdits";
import { RESET_APPROVAL_BODY } from "@/lib/oneTimeLink";
import { findOrCreateClient } from "@/lib/clients";
import { generateDocumentRow, loadEventBundle } from "@/lib/documentRender";
import { anonymizeClientRecord } from "@/lib/anonymizeClient";
import { effectiveOvertimeHourly, loadCatalogOvertimeHourly, updateEventFinancialsRecord } from "@/lib/eventFinancials";
import { archiveEventRecord, assertEventDeletable, unarchiveEventRecord } from "@/lib/eventLifecycle";
import { syncStaffToHighLevel, processSmsOutbox } from "@/lib/highlevel";
import { processOutbox } from "@/lib/mailgun";
import { applyPackageSelection, assignAddonEquipment } from "@/lib/packageSelection";
import { decidePaymentPayer, parseSchedulePlan, recordPayment, confirmPaymentRecord, restorePaymentRecord, saveRemainingScheduleRows, softRemovePayment, updatePaymentRecord, addScheduledPaymentPlan } from "@/lib/paymentOps";
import { AccessError, peekJoinLinks } from "@/lib/eventAccessServer";
import { loadEventPlanning } from "@/lib/planning";
import { assignAddonSections } from "@/lib/planning";
import { reseedEventPlanning } from "@/lib/planning";
import {
  addPlannerSongs,
  deletePlannerSongs,
  rematchPlannerSongs,
  savePlannerAnswers,
  updatePlannerSong,
} from "@/lib/planningMcpWrites";
import { disableEventDemoMode, enableEventDemoMode } from "@/lib/demoMode";
import { sendAppDemo } from "@/lib/sendAppDemo";
import {
  loadMigrationEventsPayload,
  prepareMigrationSend,
  previewMigrationBatch,
  sendMigrationBatch,
} from "@/lib/appMigration";
import type { LinkRole } from "@/lib/eventAccess";
import { runAutomations } from "@/lib/automations";
import { freezeTemplateEmail, previewSms, previewTemplateEmail, sendSms, sendTemplateEmail } from "@/lib/queueTemplateSend";
import { SCHEDULE_TEMPLATE_COLUMNS, mapTemplate, targetDateFor, templateMatchesEvent, zonedParts, type ScheduleEventFacts, type TemplateRow } from "@/lib/scheduledComms";
import { previewDocumentSend, sendDocumentForSignature, type DocumentSendRecipientInput } from "@/lib/sendForSignature";
import type { HelperRecipientConfig, RecipientMode } from "@/lib/helperRecipients";
import { isPhoneOptedOut } from "@/lib/smsOptOut";
import { parsePayerArg } from "@/lib/payer/mcpPayer";
import { assertSmsBody } from "../smsPolicy";
import { buildOutstanding } from "@/lib/reports/build";
import { canonicalJson, sha256 } from "../crypto";
import { assertEffectScopes, collectAutomationEffects, collectHelperEffects } from "../effects";
import { addEventClientMembership, listEventClientMemberships } from "../eventMembership";
import { INQUIRY_SOURCE_NAME_SCHEMA, insertEventWithInquirySource, updateEventWithInquirySource } from "../inquirySource";
import { createVendor, listVendors } from "../vendorOps";
import { McpScopeError, type ToolContext } from "../types";
import type { LiveTool } from "../protocol";
import type { JsonSchema } from "../validate";
import { payerTools } from "./payerTools";
import { eventFilterSchemaProperties, searchEvents, summarizeEvents } from "../eventQuery";

const UUID: JsonSchema = { type: "string", format: "uuid" };

function obj(properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema {
  return { type: "object", additionalProperties: false, properties, required };
}

async function queuedOutboxSnapshot(admin: SupabaseClient) {
  const [email, sms] = await Promise.all([
    query(admin.from("email_log").select("id, event_id, to_address, subject, body_html").eq("status", "queued")),
    query(admin.from("sms_log").select("id, event_id, to_number, body").eq("status", "queued")),
  ]);
  const emailRows = (email ?? []) as { id: string; event_id: string | null; to_address: string | null; subject: string | null; body_html: string | null }[];
  const smsRows = (sms ?? []) as { id: string; event_id: string | null; to_number: string | null; body: string | null }[];
  const total = emailRows.length + smsRows.length;
  if (total > 100) {
    throw new Error(`Refused: ${total} messages are queued. This tool will not send a queue it cannot list in full.`);
  }
  return {
    complete: true,
    total,
    email: emailRows.map((row) => ({ id: row.id, event_id: row.event_id, to: row.to_address, subject: row.subject, body: row.body_html })),
    sms: smsRows.map((row) => ({ id: row.id, event_id: row.event_id, to: row.to_number, body: row.body })),
  };
}

async function inboxReplySnapshot(admin: SupabaseClient, args: Record<string, unknown>) {
  const channel = s(args, "channel") ?? "SMS";
  const body = channel === "SMS" ? assertSmsBody(s(args, "body") ?? "") : (s(args, "body") ?? "");
  const { data } = await admin.from("hl_conversations").select("contact_name, phone, email").eq("id", s(args, "conversation_id")).maybeSingle();
  return {
    to_name: data?.contact_name ?? null,
    to: channel === "Email" ? data?.email ?? null : data?.phone ?? null,
    channel,
    body,
    classification: channel === "SMS" ? "freeform_is_marketing" : channel,
    complete: true,
  };
}

async function dueScheduledMessages(admin: SupabaseClient, eventId: string) {
  const [{ data: event, error: eventError }, { data: templates, error: templateError }, { data: settings }, { data: addons }, { data: staff }, { data: payments }] = await Promise.all([
    admin.from("events").select("name, event_date, booked_date, initial_contact_date, contract_sent_date, contract_due_date, contract_signed_date, quote_sent_date, status_id, event_type_id, package_id, salesperson_id").eq("id", eventId).maybeSingle(),
    admin.from("email_templates").select(`${SCHEDULE_TEMPLATE_COLUMNS}, schedule_enabled`).eq("is_active", true).eq("schedule_enabled", true),
    admin.from("company_settings").select("timezone").eq("id", true).maybeSingle(),
    admin.from("event_addons").select("addon_id").eq("event_id", eventId),
    admin.from("event_staff").select("employee_id, role").eq("event_id", eventId),
    admin.from("payments").select("amount").eq("event_id", eventId).is("deleted_at", null),
  ]);
  if (eventError) throw new Error(eventError.message);
  if (templateError) throw new Error(templateError.message);
  if (!event) throw new Error("Event not found.");
  const bundle = await loadEventBundle(admin, eventId);
  const today = zonedParts(new Date(), settings?.timezone || "America/New_York").date;
  const facts: ScheduleEventFacts = {
    eventDate: event.event_date,
    bookedDate: event.booked_date,
    initialContactDate: event.initial_contact_date,
    contractSentDate: event.contract_sent_date,
    contractDueDate: event.contract_due_date,
    contractSignedDate: event.contract_signed_date,
    quoteSentDate: event.quote_sent_date,
    statusId: event.status_id,
    eventTypeId: event.event_type_id,
    packageId: event.package_id,
    salespersonId: event.salesperson_id,
    addonIds: (addons ?? []).map((row) => row.addon_id as string),
    djEmployeeIds: (staff ?? [])
      .filter((row) => String(row.role ?? "").toLowerCase().includes("dj") && row.employee_id)
      .map((row) => row.employee_id as string),
    schedulerTotal: bundle?.total ?? 0,
    paymentsSum: (payments ?? []).reduce((sum, row) => sum + Number(row.amount ?? 0), 0),
  };
  const messages = [];
  for (const raw of templates ?? []) {
    const template = mapTemplate(raw as TemplateRow);
    if (!template || !templateMatchesEvent(template, facts, { todayYmd: today })) continue;
    const target = targetDateFor(template, facts);
    if (target !== today) continue;
    if (template.isSms) {
      const sms = await previewSms(admin, { eventId, templateId: template.id, to: "primary_client" });
      messages.push({ template_id: template.id, is_sms: true, to: sms.to, subject: null, body: sms.body, target_date: target });
    } else {
      const email = await previewTemplateEmail(admin, { eventId, templateId: template.id, to: "primary_client" });
      messages.push({ template_id: template.id, is_sms: false, to: email.to, subject: email.subject, body: email.body, target_date: target });
    }
  }
  return messages;
}

async function clientInviteSnapshot(admin: SupabaseClient, clientId: string) {
  const { data } = await admin.from("clients").select("email").eq("id", clientId).maybeSingle();
  const { data: settings } = await admin.from("company_settings").select("invite_template_id").eq("id", true).maybeSingle();
  const templateId = (settings?.invite_template_id as string | null) ?? null;
  const { data: template } = templateId
    ? await admin.from("email_templates").select("subject, body_html").eq("id", templateId).maybeSingle()
    : { data: null };
  return inviteEffect({ email: data?.email, templateSubject: template?.subject, templateBody: template?.body_html });
}

async function clientResetSnapshot(admin: SupabaseClient, clientId: string) {
  const { data } = await admin.from("clients").select("email").eq("id", clientId).maybeSingle();
  return inviteEffect({ email: data?.email, templateSubject: "Reset your XOS password", templateBody: RESET_APPROVAL_BODY });
}

function adminOf(ctx: ToolContext): SupabaseClient {
  if (!ctx.admin || typeof ctx.admin.from !== "function") throw new Error("Database client is not available.");
  return ctx.admin;
}

function pageMeta(rows: unknown, limit: number) {
  const items = Array.isArray(rows) ? rows : [];
  return { items, limit, returned: items.length, may_have_more: items.length >= limit };
}

async function query(q: PromiseLike<{ data: unknown; error: { message: string } | null }>) {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return stripSecrets(data);
}

function stripSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripSecrets);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (key === "access_token" || key === "pay_token" || key === "token_hash" || key === "token") continue;
      out[key] = stripSecrets(child);
    }
    return out;
  }
  return value;
}

function s(args: Record<string, unknown>, key: string): string | null {
  const value = args[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function uuidList(args: Record<string, unknown>, key: string): string[] {
  const value = args[key];
  if (!Array.isArray(value)) return [];
  return value.map(String).filter((id) => /^[0-9a-f-]{36}$/i.test(id));
}

function manualPayloadFromArgs(args: Record<string, unknown>) {
  const tap = s(args, "tap_action") ?? "none";
  return {
    title: s(args, "title") ?? "",
    body: s(args, "body") ?? "",
    tap_action: (tap === "tab" || tap === "screen" ? tap : "none") as "tab" | "screen" | "none",
    tap_tab: s(args, "tap_tab"),
    tap_screen_id: s(args, "tap_screen_id"),
    send_push: args.send_push !== false,
    show_as_popup: args.show_as_popup !== false,
  };
}

function manualAudienceFromArgs(args: Record<string, unknown>) {
  const mode = (s(args, "audience_mode") ?? "users") as
    | "all"
    | "events"
    | "users"
    | "filter"
    | "test_to_me";
  return {
    mode,
    eventIds: uuidList(args, "event_ids"),
    authUserIds: uuidList(args, "auth_user_ids"),
    membership: (s(args, "membership") as "hosts" | "hosts_and_guests" | "guests" | null) ?? "hosts_and_guests",
    includeCancelledArchived: args.include_cancelled_archived === true,
    eventDateFrom: s(args, "event_date_from"),
    eventDateTo: s(args, "event_date_to"),
    statusIds: uuidList(args, "status_ids"),
  };
}

async function resolveStaffAuthUserId(admin: SupabaseClient, args: Record<string, unknown>): Promise<string> {
  const authUserId = s(args, "auth_user_id");
  if (authUserId) return authUserId;
  const employeeId = s(args, "employee_id");
  if (!employeeId) throw new Error("Provide auth_user_id or employee_id for the test recipient.");
  const { data: emp } = await admin.from("employees").select("auth_user_id").eq("id", employeeId).maybeSingle();
  if (emp?.auth_user_id) return emp.auth_user_id as string;
  const { data: acct } = await admin
    .from("accounts")
    .select("auth_user_id")
    .eq("employee_id", employeeId)
    .eq("account_type", "staff")
    .maybeSingle();
  if (!acct?.auth_user_id) throw new Error("That employee has no linked auth user.");
  return acct.auth_user_id as string;
}

function documentRecipientInput(args: Record<string, unknown>): DocumentSendRecipientInput | null {
  const idsRaw = args.recipient_client_ids;
  const clientIds = Array.isArray(idsRaw)
    ? idsRaw.map((id) => String(id).trim()).filter(Boolean)
    : null;
  const modeRaw = s(args, "recipient_mode");
  const rolesRaw = args.recipient_roles;
  const roles = Array.isArray(rolesRaw) ? rolesRaw.map((r) => String(r).trim()).filter(Boolean) : undefined;
  const allowed: RecipientMode[] = ["default", "all", "primary", "contract_holder", "roles"];
  const recipients: HelperRecipientConfig | undefined =
    modeRaw && allowed.includes(modeRaw as RecipientMode)
      ? { mode: modeRaw as RecipientMode, roles }
      : undefined;
  if (!clientIds?.length && !recipients) return null;
  return {
    clientIds: clientIds?.length ? clientIds : null,
    recipients: recipients ?? null,
  };
}

function n(args: Record<string, unknown>, key: string): number {
  const value = args[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function actor(ctx: ToolContext) {
  return `mcp:${ctx.token.name}`.slice(0, 80);
}

async function requireHelperScopes(ctx: ToolContext, helperId: string) {
  const report = await collectHelperEffects(adminOf(ctx), helperId);
  assertEffectScopes(ctx.token.scopes, report);
  return report;
}

const limitProp: JsonSchema = { type: "integer", minimum: 1, maximum: 100 };

export const officeTools: LiveTool[] = [
  {
    name: "search",
    description: "Search events, clients, venues, vendors, staff, and packages by name, email, phone, or event number. Returns only categories this token can read.",
    scopes: [],
    confirm: false,
    inputSchema: obj({ q: { type: "string", minLength: 2, maxLength: 80 } }, ["q"]),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const q = s(args, "q") ?? "";
      const esc = q.replace(/[%,()]/g, "").trim();
      const like = `%${esc}%`;
      const num = q.replace(/^#/, "").trim();
      const eventOr = /^\d{1,12}$/.test(num) ? `event_number.eq.${num},legacy_djep_id.eq.${num},name.ilike.${like}` : `name.ilike.${like}`;
      const can = (scope: string) => ctx.token.scopes.includes(scope);
      const [events, clients, venues, vendors, staff, packages] = await Promise.all([
        can("read.events") ? query(admin.from("events").select("id, name, event_date, event_number").is("archived_at", null).or(eventOr).limit(8)) : [],
        can("read.clients") ? query(admin.from("clients").select("id, first_name, last_name, email").or(`first_name.ilike.${like},last_name.ilike.${like},email.ilike.${like}`).limit(8)) : [],
        can("read.venues") ? query(admin.from("venues").select("id, name, city").ilike("name", like).limit(6)) : [],
        can("read.vendors") ? query(admin.from("vendors").select("id, company_name").ilike("company_name", like).limit(6)) : [],
        can("read.staff") ? query(admin.from("employees").select("id, first_name, last_name").or(`first_name.ilike.${like},last_name.ilike.${like}`).limit(6)) : [],
        can("read.catalog") ? query(admin.from("packages").select("id, name").ilike("name", like).limit(6)) : [],
      ]);
      return { events, clients, venues, vendors, staff, packages };
    },
  },
  {
    name: "events_list",
    description:
      "List events with paging and filters. Prefer events_search for rich filters (date range, multiple statuses, event type, venue, client name). Rows include type/status/venue/client/package names. Pass include_balance true only with the money scope (never returns profit).",
    scopes: ["read.events"],
    confirm: false,
    inputSchema: obj(eventFilterSchemaProperties({ includePaging: true, includeBalance: true, includeSort: true })),
    async execute(args, ctx) {
      const money = ctx.token.scopes.includes("money");
      const page = await searchEvents(adminOf(ctx), args, { includeBalance: money });
      return {
        events: page.events,
        limit: page.limit,
        offset: page.offset,
        returned: page.returned,
        total: page.total,
        may_have_more: page.may_have_more,
        next_offset: page.next_offset,
        next_cursor: page.next_cursor,
      };
    },
  },
  {
    name: "events_search",
    description:
      "Read-only event search for agents. Date range, multiple statuses (id or name), event type, venue, archived mode, client name, sort, and offset/cursor paging (limit up to 500). Returns names on every row; optional balance_due with money scope. Use events_summary to count without listing rows.",
    scopes: ["read.events"],
    confirm: false,
    inputSchema: obj(eventFilterSchemaProperties({ includePaging: true, includeBalance: true, includeSort: true })),
    async execute(args, ctx) {
      const money = ctx.token.scopes.includes("money");
      const page = await searchEvents(adminOf(ctx), args, { includeBalance: money });
      return {
        events: page.events,
        limit: page.limit,
        offset: page.offset,
        returned: page.returned,
        total: page.total,
        may_have_more: page.may_have_more,
        next_offset: page.next_offset,
        next_cursor: page.next_cursor,
      };
    },
  },
  {
    name: "events_summary",
    description:
      "Read-only counts for events matching the same filters as events_search, grouped by status, event type, month, and/or venue. Use this to answer “how many 2027 weddings?” in one call instead of paging every day.",
    scopes: ["read.events"],
    confirm: false,
    inputSchema: obj({
      ...eventFilterSchemaProperties({ includePaging: false, includeBalance: false, includeSort: false }),
      group_by: {
        type: "array",
        items: { type: "string", enum: ["status", "event_type", "month", "venue"] },
        description: "Defaults to all four groupings when omitted.",
      },
    }),
    async execute(args, ctx) {
      return summarizeEvents(adminOf(ctx), args);
    },
  },
  {
    name: "events_get_join_links",
    description:
      "Return the live couple-app join link(s) for an event so you can share the host or guest URL with the client yourself. Read-only: does not create, reset, or rotate links, and does not send email, SMS, or notifications. If a role has no link yet, url is null with a note.",
    scopes: ["read.events"],
    confirm: false,
    revealJoinUrls: true,
    inputSchema: obj(
      {
        event_id: UUID,
        role: { type: "string", enum: ["host", "guest"], description: "Return only this role. Omit for both." },
      },
      ["event_id"],
    ),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const eventId = s(args, "event_id")!;
      const roleArg = s(args, "role");
      const roles: LinkRole[] = roleArg === "host" || roleArg === "guest" ? [roleArg] : ["host", "guest"];
      const { data: event, error } = await admin
        .from("events")
        .select("id, status:event_statuses(name)")
        .eq("id", eventId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!event) throw new Error("Event not found.");
      const statusName = (event.status as { name?: string } | null)?.name ?? null;
      const cancelled = statusName === "Cancelled";
      try {
        const peeked = await peekJoinLinks(admin, eventId, roles, ctx.now.getTime());
        return {
          event_id: eventId,
          cancelled,
          links: peeked.map((link) => ({
            role: link.role,
            url: link.url,
            expires_at: link.expiresAt,
            ...(link.url
              ? {}
              : {
                  note: cancelled
                    ? "This event is cancelled and has no join link for this role."
                    : "No join link for this role yet. Open the event App access panel in XOS to create one; this tool never creates links.",
                }),
          })),
          sends: false,
          writes: false,
        };
      } catch (err) {
        if (err instanceof AccessError && err.status === 503) {
          return {
            event_id: eventId,
            cancelled,
            setup: true,
            links: roles.map((role) => ({
              role,
              url: null,
              expires_at: null,
              note: "Join links need a one-time database setup before they can be shown.",
            })),
            sends: false,
            writes: false,
          };
        }
        if (err instanceof AccessError && err.status === 404) throw new Error("Event not found.");
        throw err;
      }
    },
  },
  {
    name: "events_get",
    description: "Get one event with its client memberships (event_clients), venue, status, package, add-ons, staff, and payment totals. Memberships include event_client_id for events_set_contract_holder, plus role/primary/holder flags and has_email/has_phone. With the money scope, also returns fee fields and effective_overtime_hourly (event override, else pinned package version, else live package).",
    scopes: ["read.events"],
    confirm: false,
    inputSchema: obj({ event_id: UUID }, ["event_id"]),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const id = s(args, "event_id");
      const clientCols = ctx.token.scopes.includes("read.clients")
        ? "id, first_name, last_name, email, cell_phone"
        : "id, first_name, last_name";
      const staffCols = ctx.token.scopes.includes("money.payroll")
        ? "id, employee_id, role, flat_wage, confirmed_at, declined_at"
        : "id, employee_id, role, confirmed_at, declined_at";
      const money = ctx.token.scopes.includes("money");
      const eventCols = money
        ? `id, name, event_number, event_date, setup_time, start_time, end_time, guest_count, status_id, event_type_id, venue_id, package_id, client_id, archived_at, comms_paused, demo_mode, package_price_override, package_price_locked, package_version_no, deposit_value, overtime_hourly, overtime_fee, travel_fee, discount1_amount, discount2_amount, client:clients(${clientCols}), venue:venues(id, name, city), status:event_statuses(id, name), package:packages(id, name, default_price, deposit_value, overtime_hourly)`
        : `id, name, event_number, event_date, setup_time, start_time, end_time, guest_count, status_id, event_type_id, venue_id, package_id, client_id, archived_at, comms_paused, demo_mode, client:clients(${clientCols}), venue:venues(id, name, city), status:event_statuses(id, name)`;
      const [event, addons, staff, payments, schedule, notes, memberships] = await Promise.all([
        query(admin.from("events").select(eventCols).eq("id", id).maybeSingle()),
        ctx.token.scopes.includes("read.catalog") ? query(admin.from("event_addons").select("id, addon_id, quantity, price_override, price_locked").eq("event_id", id)) : [],
        ctx.token.scopes.includes("read.staff") ? query(admin.from("event_staff").select(staffCols).eq("event_id", id)) : [],
        money ? query(admin.from("payments").select("id, amount, method, reason, status, paid_at, deleted_at").eq("event_id", id)) : [],
        money ? query(admin.from("scheduled_payments").select("id, seq, label, amount, due_date").eq("event_id", id).order("seq")) : [],
        query(admin.from("event_notes").select("id, kind, body, created_at").eq("event_id", id).order("created_at", { ascending: false }).limit(30)),
        listEventClientMemberships(admin, id!),
      ]);
      if (!event) throw new Error("Event not found.");
      const notePage = pageMeta(notes, 30);
      const out: Record<string, unknown> = {
        event,
        memberships,
        addons,
        staff,
        payments,
        schedule,
        notes: notePage.items,
        notes_limit: notePage.limit,
        notes_returned: notePage.returned,
        notes_may_have_more: notePage.may_have_more,
      };
      if (money) {
        const row = event as {
          overtime_hourly?: number | null;
          package_id?: string | null;
          package_version_no?: number | null;
        };
        const catalogOt = await loadCatalogOvertimeHourly(admin, row.package_id, row.package_version_no);
        out.effective_overtime_hourly = effectiveOvertimeHourly(row.overtime_hourly, catalogOt);
      }
      return out;
    },
  },
  {
    name: "events_form_options",
    description: "Reference lists for creating an event: types, statuses, every inquiry source (id, name, is_active), packages, add-ons, active staff. List sources first, pick a match, and create a new one only if nothing matches.",
    scopes: ["read.events"],
    confirm: false,
    inputSchema: obj({}),
    async execute(_args, ctx) {
      const admin = adminOf(ctx);
      const [types, statuses, sources, packages, addons, employees] = await Promise.all([
        query(admin.from("event_types").select("id, name").eq("is_active", true).order("name")),
        query(admin.from("event_statuses").select("id, name").eq("is_active", true).order("sort_order")),
        query(admin.from("inquiry_sources").select("id, name, is_active").order("name")),
        query(admin.from("packages").select(ctx.token.scopes.includes("read.catalog") ? "id, name, default_price" : "id, name").eq("is_active", true).order("display_order")),
        query(admin.from("addons").select(ctx.token.scopes.includes("read.catalog") ? "id, name, default_price" : "id, name").eq("is_active", true).order("display_order")),
        query(admin.from("employees").select("id, first_name, last_name").eq("is_active", true).order("first_name")),
      ]);
      return { types, statuses, sources, packages, addons, employees };
    },
  },
  {
    name: "events_create",
    description: "Create an event for an existing client. Applies the package's date price and default add-ons, the same way the simple Add Event form does. List sources with events_form_options first, pick a match (inquiry_source_id or exact case-sensitive inquiry_source_name), and create a new one with sources_save only if nothing matches. Does not run event-created automations; use events_set_status or helpers_run when you mean to message the client.",
    scopes: ["write.events"],
    confirm: false,
    inputSchema: obj({
      client_id: UUID,
      name: { type: "string", minLength: 1 },
      event_type_id: UUID,
      status_id: UUID,
      event_date: { type: "string" },
      venue_id: UUID,
      package_id: UUID,
      guest_count: { type: "integer", minimum: 0 },
      inquiry_source_id: UUID,
      inquiry_source_name: INQUIRY_SOURCE_NAME_SCHEMA,
    }, ["client_id", "name"]),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const created = await insertEventWithInquirySource(
        admin,
        {
          client_id: s(args, "client_id"),
          name: s(args, "name"),
          event_type_id: s(args, "event_type_id"),
          status_id: s(args, "status_id"),
          event_date: s(args, "event_date"),
          venue_id: s(args, "venue_id"),
          package_id: s(args, "package_id"),
          guest_count: args.guest_count ?? null,
        },
        args,
      );
      if (s(args, "package_id")) await applyPackageSelection(admin, created.id, s(args, "package_id")!, s(args, "event_date"), false);
      return created;
    },
  },
  {
    name: "events_update",
    description: "Update core event fields: name, date, times, guest count, venue, inquiry source (id or exact, case-sensitive name). List sources with events_form_options first, pick a match, and create a new one with sources_save only if nothing matches. Status is separate (events_set_status) because a status change can message the client. Booking-section updates also accept inquiry_source_id via events_record.",
    scopes: ["write.events"],
    confirm: false,
    inputSchema: obj({
      event_id: UUID,
      name: { type: "string" },
      event_date: { type: "string" },
      setup_time: { type: "string" },
      start_time: { type: "string" },
      end_time: { type: "string" },
      guest_count: { type: "integer", minimum: 0 },
      venue_id: UUID,
      internal_notes: { type: "string" },
      inquiry_source_id: UUID,
      inquiry_source_name: INQUIRY_SOURCE_NAME_SCHEMA,
    }, ["event_id"]),
    async execute(args, ctx) {
      const patch: Record<string, unknown> = {};
      for (const key of ["name", "event_date", "setup_time", "start_time", "end_time", "venue_id", "internal_notes"]) {
        if (key in args) patch[key] = s(args, key);
      }
      if ("guest_count" in args) patch.guest_count = args.guest_count;
      return updateEventWithInquirySource(adminOf(ctx), s(args, "event_id")!, patch, args);
    },
  },
  {
    name: "events_set_status",
    description: "Change an event's status and run the status-changed automations (the real booking-helper path, which may email or text the client).",
    scopes: ["write.events"],
    confirm: true,
    inputSchema: obj({ event_id: UUID, status_id: UUID }, ["event_id", "status_id"]),
    async authorize(args, ctx) {
      const report = await collectAutomationEffects(adminOf(ctx), s(args, "event_id")!, "status_changed", s(args, "status_id")!);
      assertEffectScopes(ctx.token.scopes, report);
    },
    async freeze(args, ctx) {
      return collectAutomationEffects(adminOf(ctx), s(args, "event_id")!, "status_changed", s(args, "status_id")!);
    },
    async preview(args, ctx) {
      const admin = adminOf(ctx);
      const { data: status } = await admin.from("event_statuses").select("name").eq("id", s(args, "status_id")).maybeSingle();
      const effects = await collectAutomationEffects(admin, s(args, "event_id")!, "status_changed", s(args, "status_id")!);
      return { will_set_status: status?.name ?? s(args, "status_id"), effects };
    },
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const id = s(args, "event_id")!;
      const statusId = s(args, "status_id")!;
      const { error } = await admin.from("events").update({ status_id: statusId }).eq("id", id);
      if (error) throw new Error(error.message);
      await runAutomations(admin, id, "status_changed", { statusId, drain: "event" });
      return { ok: true };
    },
  },
  {
    name: "events_set_comms_paused",
    description: "Pause or resume automated client email and SMS for one event. Staff notifications are not paused. A manual helper send still goes out.",
    scopes: ["write.events"],
    confirm: false,
    inputSchema: obj({ event_id: UUID, paused: { type: "boolean" } }, ["event_id", "paused"]),
    async execute(args, ctx) {
      const { error } = await adminOf(ctx).from("events").update({ comms_paused: args.paused === true }).eq("id", s(args, "event_id"));
      if (error) throw new Error(error.message);
      return { ok: true, paused: args.paused === true };
    },
  },
  {
    name: "events_send_app_demo",
    description:
      "Send App Demo: turn Event Demo Mode on if it is off (using existing enableEventDemoMode), ensure a host join link, then email and text the primary client their host join link plus the iPhone App Store link only. Honors SMS STOP and marketing consent. Skips cancelled, lost-sale, and archived events. Set force=true to replace existing real planning data when enabling Demo Mode.",
    scopes: ["write.planning", "comms.email", "comms.sms"],
    confirm: true,
    inputSchema: obj({ event_id: UUID, force: { type: "boolean" } }, ["event_id"]),
    async preview(args) {
      return {
        event_id: s(args, "event_id"),
        force: args.force === true,
        effect:
          "Enables Demo Mode if needed, then queues an email and SMS with the host join link and App Store URL.",
      };
    },
    async execute(args) {
      const result = await sendAppDemo(s(args, "event_id")!, { force: args.force === true, drain: true });
      if (!result.ok) throw new Error(result.error);
      return result;
    },
  },
  {
    name: "events_set_demo_mode",
    description:
      "Turn Event Demo Mode on or off for a prospect. ON clones the event's planning template (or Xpress Entertainment Wedding 2026 / the default when unset) and fills sample answers + songs flagged is_demo. OFF uses mode=clean_slate (default: wipe and blank template) or mode=keep_client (remove sample rows only). Never sends email or SMS, and never changes hide_financials or comms_paused. Set force=true to wipe prior demo/real planning data and reseed (including old hardcoded-section demo rows).",
    scopes: ["write.planning"],
    confirm: true,
    inputSchema: obj(
      {
        event_id: UUID,
        enabled: { type: "boolean" },
        force: { type: "boolean" },
        mode: { type: "string", enum: ["clean_slate", "keep_client"] },
      },
      ["event_id", "enabled"],
    ),
    async preview(args) {
      return {
        event_id: s(args, "event_id"),
        enabled: args.enabled === true,
        force: args.force === true,
        mode: args.enabled === true ? null : (s(args, "mode") === "keep_client" ? "keep_client" : "clean_slate"),
        effect:
          args.enabled === true
            ? "Seeds sample answers/songs into the event's planning template for the couple's app. No messages sent."
            : "Turns Demo Mode off. No messages sent.",
      };
    },
    async execute(args) {
      const eventId = s(args, "event_id")!;
      if (args.enabled === true) {
        const result = await enableEventDemoMode(eventId, { force: args.force === true });
        if (!result.ok) throw new Error(result.error);
        return { ...result, demo_mode: true };
      }
      const mode = s(args, "mode") === "keep_client" ? "keep_client" : "clean_slate";
      const result = await disableEventDemoMode(eventId, mode);
      if (!result.ok) throw new Error(result.error);
      return { ...result, demo_mode: false };
    },
  },
  {
    name: "events_archive",
    description: "Archive an event and cancel its queued client email and SMS. The event and its payments stay.",
    scopes: ["write.events"],
    confirm: true,
    inputSchema: obj({ event_id: UUID }, ["event_id"]),
    async preview(args) {
      return { event_id: s(args, "event_id"), effect: "Hides the event and cancels queued client messages." };
    },
    async execute(args, ctx) {
      await archiveEventRecord(adminOf(ctx), s(args, "event_id")!, actor(ctx));
      return { ok: true };
    },
  },
  {
    name: "events_unarchive",
    description: "Restore an archived event to the active list. Does not re-queue messages that were cancelled.",
    scopes: ["write.events"],
    confirm: false,
    inputSchema: obj({ event_id: UUID }, ["event_id"]),
    async execute(args, ctx) {
      await unarchiveEventRecord(adminOf(ctx), s(args, "event_id")!, actor(ctx));
      return { ok: true };
    },
  },
  {
    name: "events_delete",
    description: "Permanently delete an event that has no payment history. Events with payments must be archived instead, so money records stay attached.",
    scopes: ["delete"],
    confirm: true,
    inputSchema: obj({ event_id: UUID }, ["event_id"]),
    async preview(args, ctx) {
      await assertEventDeletable(adminOf(ctx), s(args, "event_id")!);
      return { event_id: s(args, "event_id"), effect: "Permanent delete. This event has no payment rows." };
    },
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const id = s(args, "event_id")!;
      await assertEventDeletable(admin, id);
      const { error } = await admin.from("events").delete().eq("id", id);
      if (error) throw new Error(error.message);
      return { ok: true };
    },
  },
  {
    name: "events_add_note",
    description: "Add an internal note or a contract note on an event. kind is internal or contract.",
    scopes: ["write.events"],
    confirm: false,
    inputSchema: obj({ event_id: UUID, body: { type: "string", minLength: 1, maxLength: 8000 }, kind: { type: "string", enum: ["internal", "contract"] } }, ["event_id", "body"]),
    async execute(args, ctx) {
      const { data, error } = await adminOf(ctx).from("event_notes").insert({
        event_id: s(args, "event_id"),
        body: s(args, "body"),
        kind: s(args, "kind") ?? "internal",
      }).select("id").single();
      if (error) throw new Error(error.message);
      return { id: data.id };
    },
  },
  {
    name: "events_delete_note",
    description: "Delete one event note.",
    scopes: ["delete"],
    confirm: true,
    inputSchema: obj({ event_id: UUID, note_id: UUID }, ["event_id", "note_id"]),
    async execute(args, ctx) {
      const { error } = await adminOf(ctx).from("event_notes").delete().eq("id", s(args, "note_id")).eq("event_id", s(args, "event_id"));
      if (error) throw new Error(error.message);
      return { ok: true };
    },
  },
  {
    name: "events_add_client",
    description: "Attach an existing client to an event the same way the event page does (mcp_add_event_client). The first client becomes primary. Optional contract_holder true marks that membership as the Booking Agreement holder via mcp_toggle_contract_holder.",
    scopes: ["write.events", "write.clients"],
    confirm: false,
    inputSchema: obj({ event_id: UUID, client_id: UUID, role: { type: "string" }, contract_holder: { type: "boolean" } }, ["event_id", "client_id"]),
    async execute(args, ctx) {
      return addEventClientMembership(adminOf(ctx), {
        eventId: s(args, "event_id")!,
        clientId: s(args, "client_id")!,
        role: s(args, "role"),
        contractHolder: args.contract_holder === true,
      });
    },
  },
  {
    name: "events_remove_client",
    description: "Remove a client from an event. Refuses when they are the only client. Promotes the next client if the primary is removed.",
    scopes: ["write.events"],
    confirm: true,
    inputSchema: obj({ event_id: UUID, event_client_id: UUID }, ["event_id", "event_client_id"]),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const eventId = s(args, "event_id")!;
      const eventClientId = s(args, "event_client_id")!;
      const { error } = await admin.rpc("mcp_remove_event_client", {
        p_event_id: eventId,
        p_event_client_id: eventClientId,
      });
      if (error) {
        if (/mcp_remove_event_client|schema cache|could not find/i.test(error.message)) {
          throw new Error("Removing a client is unavailable until migration 00220 is applied. Nothing was deleted.");
        }
        throw new Error(error.message);
      }
      return { ok: true };
    },
  },
  {
    name: "events_add_addon",
    description: "Add a catalog add-on to an event and pull its default equipment and planner sections, the same way the event page does. When Who pays is on, the line is tagged by the payer rules; use events_set_line_payer to bill it differently.",
    scopes: ["write.events"],
    confirm: false,
    inputSchema: obj({ event_id: UUID, addon_id: UUID, quantity: { type: "integer", minimum: 1 }, price_override: { type: "number", minimum: 0 } }, ["event_id", "addon_id"]),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const eventId = s(args, "event_id")!;
      const addonId = s(args, "addon_id")!;
      const { error } = await admin.from("event_addons").insert({
        event_id: eventId,
        addon_id: addonId,
        quantity: Math.max(1, Math.round(n(args, "quantity") || 1)),
        price_override: args.price_override ?? null,
      });
      if (error) throw new Error(error.message);
      await assignAddonEquipment(admin, eventId, addonId);
      await assignAddonSections(eventId, addonId);
      return { ok: true };
    },
  },
  {
    name: "events_remove_addon",
    description: "Remove an add-on line from an event.",
    scopes: ["write.events"],
    confirm: true,
    inputSchema: obj({ event_id: UUID, event_addon_id: UUID }, ["event_id", "event_addon_id"]),
    async execute(args, ctx) {
      const { error } = await adminOf(ctx).from("event_addons").delete().eq("id", s(args, "event_addon_id")).eq("event_id", s(args, "event_id"));
      if (error) throw new Error(error.message);
      return { ok: true };
    },
  },
  {
    name: "events_update_financials",
    description: "Update package, deposit, fees, discounts, and overtime_hourly. Pass overtime_hourly as a number to set a per-event override, or null to clear it (fall back to the pinned package version, then live package). Discounts are clamped so the investment cannot go negative. Changing the package applies its date price and defaults. Returns effective_overtime_hourly. To change who pays the package or fees, use events_set_line_payer.",
    scopes: ["write.events", "money"],
    confirm: true,
    inputSchema: obj({
      event_id: UUID,
      package_id: UUID,
      package_price_override: { type: "number", minimum: 0 },
      deposit_value: { type: "number", minimum: 0 },
      overtime_hourly: { type: "number", minimum: 0 },
      overtime_fee: { type: "number", minimum: 0 },
      travel_fee: { type: "number", minimum: 0 },
      discount1_amount: { type: "number", minimum: 0 },
      discount2_amount: { type: "number", minimum: 0 },
    }, ["event_id"]),
    async preview(args) {
      return { event_id: s(args, "event_id"), fields: args, note: "Confirm to change the event investment." };
    },
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const id = s(args, "event_id")!;
      const { data: current, error } = await admin
        .from("events")
        .select("package_id, package_price_override, deposit_value, overtime_hourly, overtime_fee, travel_fee, discount1_amount, discount2_amount")
        .eq("id", id)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!current) throw new Error("Event not found.");
      const sentOverride = typeof args.package_price_override === "number";
      const overtimeHourlyProvided = "overtime_hourly" in args;
      const nextPackageId = "package_id" in args ? s(args, "package_id") : (current.package_id as string | null);
      const packageChanged = nextPackageId !== (current.package_id as string | null);
      // On package change, do not keep a stale override unless a new custom price was sent.
      const overrideSubmitted = sentOverride;
      const packagePriceOverride = sentOverride
        ? (args.package_price_override as number)
        : packageChanged
          ? null
          : (current.package_price_override as number | null);
      await updateEventFinancialsRecord(admin, id, {
        packageId: nextPackageId,
        packagePriceOverride,
        overrideSubmitted: overrideSubmitted || (!packageChanged && current.package_price_override != null),
        deposit: "deposit_value" in args ? n(args, "deposit_value") : Number(current.deposit_value ?? 0),
        overtime: "overtime_fee" in args ? n(args, "overtime_fee") : Number(current.overtime_fee ?? 0),
        travel: "travel_fee" in args ? n(args, "travel_fee") : Number(current.travel_fee ?? 0),
        discount1: "discount1_amount" in args ? n(args, "discount1_amount") : Number(current.discount1_amount ?? 0),
        discount2: "discount2_amount" in args ? n(args, "discount2_amount") : Number(current.discount2_amount ?? 0),
        overtimeHourlyProvided,
        overtimeHourly: overtimeHourlyProvided
          ? args.overtime_hourly == null
            ? null
            : n(args, "overtime_hourly")
          : undefined,
      });
      const { data: after } = await admin
        .from("events")
        .select("overtime_hourly, package_id, package_version_no")
        .eq("id", id)
        .maybeSingle();
      const override = after?.overtime_hourly as number | null | undefined;
      const catalogOt = await loadCatalogOvertimeHourly(
        admin,
        after?.package_id as string | null | undefined,
        after?.package_version_no as number | null | undefined,
      );
      return {
        ok: true,
        overtime_hourly: override ?? null,
        effective_overtime_hourly: effectiveOvertimeHourly(override, catalogOt),
      };
    },
  },
  {
    name: "events_assign_staff",
    description: "Assign an employee to an event.",
    scopes: ["write.events", "write.staff"],
    confirm: false,
    inputSchema: obj({ event_id: UUID, employee_id: UUID, role: { type: "string" }, flat_wage: { type: "number", minimum: 0 } }, ["event_id", "employee_id"]),
    async execute(args, ctx) {
      if ("flat_wage" in args && !ctx.token.scopes.includes("money.payroll")) {
        throw new McpScopeError("Setting a wage needs money.payroll.");
      }
      const row: Record<string, unknown> = {
        event_id: s(args, "event_id"),
        employee_id: s(args, "employee_id"),
        role: s(args, "role") ?? "DJ",
      };
      if ("flat_wage" in args) row.flat_wage = n(args, "flat_wage");
      const { error } = await adminOf(ctx).from("event_staff").insert(row);
      if (error) throw new Error(error.message);
      return { ok: true };
    },
  },
  {
    name: "events_remove_staff",
    description: "Remove a staff assignment from an event.",
    scopes: ["write.events"],
    confirm: true,
    inputSchema: obj({ event_id: UUID, event_staff_id: UUID }, ["event_id", "event_staff_id"]),
    async execute(args, ctx) {
      const { error } = await adminOf(ctx).from("event_staff").delete().eq("id", s(args, "event_staff_id")).eq("event_id", s(args, "event_id"));
      if (error) throw new Error(error.message);
      return { ok: true };
    },
  },
  // XOS approval bypassed for Vibo→Xpress App migration (see MIGRATION_SKIP_XOS_APPROVAL_TOOLS).
  {
    name: "events_set_planning_template",
    description: "Switch the planner template. This re-seeds the planner and clears the event's current planner answers. Runs immediately without an Agent Access receipt (temporary Vibo→Xpress App migration bypass).",
    scopes: ["write.planning"],
    confirm: true,
    inputSchema: obj({ event_id: UUID, template_id: UUID }, ["event_id"]),
    async execute(args, ctx) {
      const templateId = s(args, "template_id");
      if (!templateId) {
        await adminOf(ctx).from("events").update({ planning_template_id: null }).eq("id", s(args, "event_id"));
        return { ok: true, cleared: true };
      }
      await reseedEventPlanning(s(args, "event_id")!, templateId);
      return { ok: true };
    },
  },
  {
    name: "planning_get",
    description: "Read an event's planner: sections, questions, answers, and songs, as staff see them.",
    scopes: ["read.planning"],
    confirm: false,
    inputSchema: obj({ event_id: UUID }, ["event_id"]),
    async execute(args, ctx) {
      const plan = await loadEventPlanning(adminOf(ctx), s(args, "event_id")!, "00000000-0000-0000-0000-000000000000", "staff");
      return stripSecrets(plan);
    },
  },
  // XOS approval bypassed for Vibo→Xpress App migration (see MIGRATION_SKIP_XOS_APPROVAL_TOOLS).
  {
    name: "planning_save_answers",
    description:
      "Batch-save questionnaire answers on an event planner (planning_question_answers). Answer text must match XOS storage: free text for short/long/contact-style prompts; select/image_select = chosen label; multiselect = pipe-separated labels (a|b); yesno = Yes/No; scale = 1–10. Arrays are joined with | and booleans become Yes/No. Default overwrite=false skips questions that already have a non-empty answer (safe for re-runs / couples who started in the app). Runs immediately without an Agent Access receipt (temporary Vibo→Xpress App migration bypass).",
    scopes: ["write.planning"],
    confirm: true,
    inputSchema: obj({
      event_id: UUID,
      answers: {
        type: "array",
        minItems: 1,
        maxItems: 200,
        items: obj({
          question_id: UUID,
          answer: {
            oneOf: [
              { type: "string" },
              { type: "number" },
              { type: "boolean" },
              { type: "array", items: { type: "string" } },
            ],
          },
        }, ["question_id", "answer"]),
      },
      overwrite: { type: "boolean" },
    }, ["event_id", "answers"]),
    async execute(args, ctx) {
      const answers = Array.isArray(args.answers) ? (args.answers as { question_id: string; answer: unknown }[]) : [];
      return savePlannerAnswers(adminOf(ctx), s(args, "event_id")!, answers, {
        overwrite: args.overwrite === true,
      });
    },
  },
  // XOS approval bypassed for Vibo→Xpress App migration (see MIGRATION_SKIP_XOS_APPROVAL_TOOLS).
  {
    name: "planning_add_songs",
    description:
      "Batch-add songs to one planner section (planning_songs), preserving input order via sort_order. Idempotent on re-runs: skips exact title+artist duplicates already in that section. Songs without Spotify ids store as provider=manual and still render (title/artist/artwork_url/preview_url). Optional match_spotify=true runs the strict Spotify matcher (multi-candidate, karaoke/explicit rejection, title+artist verification); unmatched tracks stay provider=manual with the couple's exact title/artist/artwork. Supports must_play / do_not_play flags. Runs immediately without an Agent Access receipt (temporary Vibo→Xpress App migration bypass).",
    scopes: ["write.planning"],
    confirm: true,
    inputSchema: obj({
      event_id: UUID,
      section_id: UUID,
      songs: {
        type: "array",
        minItems: 1,
        maxItems: 200,
        items: obj({
          title: { type: "string", minLength: 1 },
          artist: { type: "string" },
          cover_art_url: { type: "string" },
          artwork_url: { type: "string" },
          notes: { type: "string" },
          comment: { type: "string" },
          note: { type: "string" },
          spotify_id: { type: "string" },
          spotify_uri: { type: "string" },
          provider: { type: "string", enum: ["spotify", "apple", "youtube", "manual"] },
          provider_id: { type: "string" },
          preview_url: { type: "string" },
          external_url: { type: "string" },
          album: { type: "string" },
          duration_ms: { type: "integer" },
          isrc: { type: "string" },
          is_must_play: { type: "boolean" },
          is_do_not_play: { type: "boolean" },
          must_play: { type: "boolean" },
          do_not_play: { type: "boolean" },
        }, ["title"]),
      },
      match_spotify: { type: "boolean" },
    }, ["event_id", "section_id", "songs"]),
    async execute(args, ctx) {
      const songs = Array.isArray(args.songs) ? (args.songs as Record<string, unknown>[]) : [];
      return addPlannerSongs(
        adminOf(ctx),
        s(args, "event_id")!,
        s(args, "section_id")!,
        songs as Parameters<typeof addPlannerSongs>[3],
        { match_spotify: args.match_spotify === true },
      );
    },
  },
  // XOS approval bypassed for Vibo→Xpress App migration (see MIGRATION_SKIP_XOS_APPROVAL_TOOLS).
  {
    name: "planning_update_song",
    description:
      "Update one planning_songs row on an event. Supports title/artist/notes/flags/sort_order/artwork and Spotify metadata. clear_spotify=true reverts to provider=manual and clears Spotify fields while keeping title/artist/artwork. rematch_spotify=true re-runs the strict Spotify matcher on the song's title+artist. Keeps the couple's original title/artist when matching. Runs immediately without an Agent Access receipt (temporary Vibo→Xpress App migration bypass).",
    scopes: ["write.planning"],
    confirm: true,
    inputSchema: obj({
      event_id: UUID,
      song_id: UUID,
      title: { type: "string", minLength: 1 },
      artist: { type: "string" },
      notes: { type: "string" },
      note: { type: "string" },
      comment: { type: "string" },
      is_must_play: { type: "boolean" },
      is_do_not_play: { type: "boolean" },
      must_play: { type: "boolean" },
      do_not_play: { type: "boolean" },
      sort_order: { type: "integer" },
      artwork_url: { type: "string" },
      cover_art_url: { type: "string" },
      preview_url: { type: "string" },
      external_url: { type: "string" },
      album: { type: "string" },
      duration_ms: { type: "integer" },
      isrc: { type: "string" },
      spotify_id: { type: "string" },
      spotify_uri: { type: "string" },
      provider: { type: "string", enum: ["spotify", "apple", "youtube", "manual"] },
      provider_id: { type: "string" },
      clear_spotify: { type: "boolean" },
      rematch_spotify: { type: "boolean" },
    }, ["event_id", "song_id"]),
    async execute(args, ctx) {
      return updatePlannerSong(adminOf(ctx), s(args, "event_id")!, s(args, "song_id")!, args as Parameters<typeof updatePlannerSong>[3]);
    },
  },
  // XOS approval bypassed for Vibo→Xpress App migration (see MIGRATION_SKIP_XOS_APPROVAL_TOOLS).
  {
    name: "planning_delete_songs",
    description:
      "Delete planning_songs by song_ids, scoped to event_id. Verifies every song belongs to that event before deleting. Runs immediately without an Agent Access receipt (temporary Vibo→Xpress App migration bypass).",
    scopes: ["write.planning"],
    confirm: true,
    inputSchema: obj({
      event_id: UUID,
      song_ids: { type: "array", minItems: 1, maxItems: 200, items: UUID },
    }, ["event_id", "song_ids"]),
    async execute(args, ctx) {
      const ids = Array.isArray(args.song_ids) ? (args.song_ids as string[]) : [];
      return deletePlannerSongs(adminOf(ctx), s(args, "event_id")!, ids);
    },
  },
  // XOS approval bypassed for Vibo→Xpress App migration (see MIGRATION_SKIP_XOS_APPROVAL_TOOLS).
  {
    name: "planning_rematch_songs",
    description:
      "Batch re-verify planning_songs on an event with the strict Spotify matcher (optional section_id). Updates verified Spotify links; if no verified match and the song currently has a Spotify link, clears Spotify fields and reverts to provider=manual while preserving title/artist/notes/flags/sort_order/artwork. dry_run=true reports counts/changes without writing. Runs immediately without an Agent Access receipt (temporary Vibo→Xpress App migration bypass).",
    scopes: ["write.planning"],
    confirm: true,
    inputSchema: obj({
      event_id: UUID,
      section_id: UUID,
      dry_run: { type: "boolean" },
    }, ["event_id"]),
    async execute(args, ctx) {
      return rematchPlannerSongs(adminOf(ctx), s(args, "event_id")!, {
        section_id: s(args, "section_id"),
        dry_run: args.dry_run === true,
      });
    },
  },
  {
    name: "clients_list",
    description: "List clients. Optional search matches first name, last name, or email.",
    scopes: ["read.clients"],
    confirm: false,
    inputSchema: obj({ q: { type: "string" }, limit: limitProp }),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      let q = admin.from("clients").select("id, first_name, last_name, email, cell_phone, organization").order("first_name").limit(n(args, "limit") || 50);
      const term = s(args, "q");
      if (term) q = q.or(`first_name.ilike.%${term.replace(/[%,()]/g, "")}%,last_name.ilike.%${term.replace(/[%,()]/g, "")}%,email.ilike.%${term.replace(/[%,()]/g, "")}%`);
      const limit = n(args, "limit") || 50;
      const page = pageMeta(await query(q), limit);
      return { clients: page.items, limit: page.limit, returned: page.returned, may_have_more: page.may_have_more };
    },
  },
  {
    name: "clients_get",
    description: "Get one client and the events they are the primary client on.",
    scopes: ["read.clients"],
    confirm: false,
    inputSchema: obj({ client_id: UUID }, ["client_id"]),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const id = s(args, "client_id");
      const [client, events] = await Promise.all([
        query(admin.from("clients").select("*").eq("id", id).maybeSingle()),
        query(admin.from("events").select("id, name, event_date, status_id").eq("client_id", id).order("event_date", { ascending: false }).limit(20)),
      ]);
      if (!client) throw new Error("Client not found.");
      return { client, events };
    },
  },
  {
    name: "clients_create",
    description: "Create a client, or return the existing client when the email already exists.",
    scopes: ["write.clients"],
    confirm: false,
    inputSchema: obj({
      first_name: { type: "string", minLength: 1 },
      last_name: { type: "string" },
      email: { type: "string" },
      cell_phone: { type: "string" },
      organization: { type: "string" },
      notes: { type: "string" },
    }, ["first_name"]),
    async execute(args, ctx) {
      const found = await findOrCreateClient(adminOf(ctx), {
        first_name: s(args, "first_name"),
        last_name: s(args, "last_name"),
        email: s(args, "email"),
        cell_phone: s(args, "cell_phone"),
        organization: s(args, "organization"),
        notes: s(args, "notes"),
      });
      return found;
    },
  },
  {
    name: "clients_update",
    description: "Update a client's contact fields. Empty string clears a field. Does not change their login by itself.",
    scopes: ["write.clients"],
    confirm: false,
    inputSchema: obj({
      client_id: UUID,
      first_name: { type: "string" },
      last_name: { type: "string" },
      email: { type: "string" },
      cell_phone: { type: "string" },
      organization: { type: "string" },
      mailing_address: { type: "string" },
      notes: { type: "string" },
    }, ["client_id"]),
    async execute(args, ctx) {
      const patch: Record<string, unknown> = {};
      for (const key of ["first_name", "last_name", "email", "cell_phone", "organization", "mailing_address", "notes"]) {
        if (key in args) patch[key] = s(args, key);
      }
      const { error } = await adminOf(ctx).from("clients").update(patch).eq("id", s(args, "client_id"));
      if (error) throw new Error(error.message);
      return { ok: true };
    },
  },
  {
    name: "clients_anonymize",
    description: "Irreversible privacy erasure. Scrubs the client's personal details and removes their portal login. The row stays so payments remain attributable.",
    scopes: ["delete"],
    confirm: true,
    inputSchema: obj({ client_id: UUID }, ["client_id"]),
    async preview(args) {
      return { client_id: s(args, "client_id"), effect: "Personal details are replaced with Deleted Client and the portal login is removed." };
    },
    async execute(args, ctx) {
      await anonymizeClientRecord(adminOf(ctx), s(args, "client_id")!);
      return { ok: true };
    },
  },
  {
    name: "clients_invite",
    description: "Email the client their XOS invite using the real invite template and set-password link.",
    scopes: ["comms.email"],
    confirm: true,
    inputSchema: obj({ client_id: UUID, event_id: UUID }, ["client_id", "event_id"]),
    async freeze(args, ctx) {
      return clientInviteSnapshot(adminOf(ctx), s(args, "client_id")!);
    },
    async preview(args, ctx) {
      return clientInviteSnapshot(adminOf(ctx), s(args, "client_id")!);
    },
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const { data } = await admin.from("clients").select("first_name, last_name, email").eq("id", s(args, "client_id")).maybeSingle();
      const approved = ctx.approvedSnapshot as { to?: string; body?: string } | null;
      if (!approved?.to || !approved.body) throw new Error("The invite approval is missing. Nothing was sent.");
      const result = await inviteClientToXos({
        clientId: s(args, "client_id")!,
        eventId: s(args, "event_id")!,
        email: data?.email,
        name: `${data?.first_name ?? ""} ${data?.last_name ?? ""}`.trim(),
        approved: approved?.to && approved.body ? { to: approved.to, body: approved.body } : null,
      });
      if (!result.ok) throw new Error(result.error ?? "Invite failed.");
      return { ok: true };
    },
  },
  {
    name: "clients_reset_password",
    description: "Email a password reset to a client. Does not reveal the password.",
    scopes: ["comms.email"],
    confirm: true,
    inputSchema: obj({ client_id: UUID }, ["client_id"]),
    async freeze(args, ctx) {
      return clientResetSnapshot(adminOf(ctx), s(args, "client_id")!);
    },
    async preview(args, ctx) {
      return clientResetSnapshot(adminOf(ctx), s(args, "client_id")!);
    },
    async execute(args, ctx) {
      const { data } = await adminOf(ctx).from("clients").select("email").eq("id", s(args, "client_id")).maybeSingle();
      const approved = ctx.approvedSnapshot as { to?: string; body?: string } | null;
      if (!approved?.to || !approved.body) throw new Error("The reset approval is missing. Nothing was sent.");
      const result = await sendPasswordReset(data?.email, undefined, { to: approved.to, body: approved.body });
      if (!result.ok) throw new Error(result.error ?? "Could not send the reset.");
      return { ok: true };
    },
  },
  {
    name: "venues_list",
    description: "List venues. Pass archived true to include archived venues.",
    scopes: ["read.venues"],
    confirm: false,
    inputSchema: obj({ q: { type: "string" }, limit: limitProp, archived: { type: "boolean" } }),
    async execute(args, ctx) {
      let q = adminOf(ctx).from("venues").select("id, name, city, state, archived_at").order("name").limit(n(args, "limit") || 50);
      if (args.archived !== true) q = q.is("archived_at", null);
      const term = s(args, "q");
      if (term) q = q.ilike("name", `%${term.replace(/[%]/g, "")}%`);
      const limit = n(args, "limit") || 50;
      const page = pageMeta(await query(q), limit);
      return { venues: page.items, limit: page.limit, returned: page.returned, may_have_more: page.may_have_more };
    },
  },
  {
    name: "venues_get",
    description: "Get one venue, its rooms, and how many events use it.",
    scopes: ["read.venues"],
    confirm: false,
    inputSchema: obj({ venue_id: UUID }, ["venue_id"]),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const id = s(args, "venue_id");
      const [venue, rooms, countRes] = await Promise.all([
        query(admin.from("venues").select("*").eq("id", id).maybeSingle()),
        query(admin.from("venue_rooms").select("id, name").eq("venue_id", id)),
        admin.from("events").select("id", { count: "exact", head: true }).eq("venue_id", id),
      ]);
      return { venue, rooms, event_count: countRes.count ?? 0 };
    },
  },
  {
    name: "venues_create",
    description: "Create a venue with a name and optional city and street address.",
    scopes: ["write.venues"],
    confirm: false,
    inputSchema: obj({ name: { type: "string", minLength: 1 }, city: { type: "string" }, address: { type: "string" } }, ["name"]),
    async execute(args, ctx) {
      const { data, error } = await adminOf(ctx).from("venues").insert({ name: s(args, "name"), city: s(args, "city"), address: s(args, "address") }).select("id").single();
      if (error) throw new Error(error.message);
      return { id: data.id };
    },
  },
  {
    name: "venues_archive",
    description: "Archive or restore venues. Archived venues stay on past events.",
    scopes: ["write.venues"],
    confirm: false,
    inputSchema: obj({ venue_ids: { type: "array", items: UUID }, archive: { type: "boolean" } }, ["venue_ids", "archive"]),
    async execute(args, ctx) {
      const ids = Array.isArray(args.venue_ids) ? args.venue_ids.filter((id): id is string => typeof id === "string") : [];
      const { error } = await adminOf(ctx).from("venues").update({ archived_at: args.archive ? new Date().toISOString() : null }).in("id", ids);
      if (error) throw new Error(error.message);
      return { ok: true };
    },
  },
  {
    name: "vendors_list",
    description: "List vendor companies with their contacts. Optional q matches company_name and contact name/email/phone. Contact info is on vendor_contacts, not vendors.",
    scopes: ["read.vendors"],
    confirm: false,
    inputSchema: obj({ q: { type: "string" }, limit: limitProp }),
    async execute(args, ctx) {
      return listVendors(adminOf(ctx), args);
    },
  },
  {
    name: "vendors_get",
    description: "Get one vendor and its contacts (email/phone live on vendor_contacts).",
    scopes: ["read.vendors"],
    confirm: false,
    inputSchema: obj({ vendor_id: UUID }, ["vendor_id"]),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const id = s(args, "vendor_id");
      const [vendor, contacts] = await Promise.all([
        query(admin.from("vendors").select("*").eq("id", id).maybeSingle()),
        query(admin.from("vendor_contacts").select("id, name, role, email, phone").eq("vendor_id", id)),
      ]);
      return { vendor, contacts };
    },
  },
  {
    name: "vendors_create",
    description: "Create a vendor company. Email/phone are optional and stored on a vendor_contacts row (vendors has no email/phone columns). Optional contact_name/contact_role set that contact.",
    scopes: ["write.vendors"],
    confirm: false,
    inputSchema: obj({
      company_name: { type: "string", minLength: 1 },
      category: { type: "string" },
      category_id: UUID,
      notes: { type: "string" },
      website: { type: "string" },
      instagram: { type: "string" },
      tiktok: { type: "string" },
      youtube: { type: "string" },
      social_collab: { type: "string", enum: ["collab", "tag", "either", "none"] },
      is_preferred: { type: "boolean" },
      email: { type: "string" },
      phone: { type: "string" },
      contact_name: { type: "string" },
      contact_role: { type: "string" },
    }, ["company_name"]),
    async execute(args, ctx) {
      return createVendor(adminOf(ctx), args);
    },
  },
  {
    name: "staff_list",
    description: "List employees. Pass active_only to hide people who are deactivated.",
    scopes: ["read.staff"],
    confirm: false,
    inputSchema: obj({ limit: limitProp, active_only: { type: "boolean" } }),
    async execute(args, ctx) {
      let q = adminOf(ctx).from("employees").select("id, first_name, last_name, email, phone, permission_tier, is_active").order("first_name").limit(n(args, "limit") || 80);
      if (args.active_only === true) q = q.eq("is_active", true);
      const limit = n(args, "limit") || 80;
      const page = pageMeta(await query(q), limit);
      return { staff: page.items, limit: page.limit, returned: page.returned, may_have_more: page.may_have_more };
    },
  },
  {
    name: "staff_get",
    description: "Get one employee. Wage fields are included only when the token has money.payroll.",
    scopes: ["read.staff"],
    confirm: false,
    inputSchema: obj({ employee_id: UUID }, ["employee_id"]),
    async execute(args, ctx) {
      const cols = ctx.token.scopes.includes("money.payroll")
        ? "*"
        : "id, first_name, last_name, email, phone, permission_tier, staff_category, is_active, stage_name";
      const row = await query(adminOf(ctx).from("employees").select(cols).eq("id", s(args, "employee_id")).maybeSingle());
      if (!row) throw new Error("Employee not found.");
      return { employee: row };
    },
  },
  {
    name: "staff_create",
    description: "Create an employee and sync their HighLevel contact, the same way the staff form does.",
    scopes: ["write.staff"],
    confirm: false,
    inputSchema: obj({
      first_name: { type: "string", minLength: 1 },
      last_name: { type: "string" },
      email: { type: "string" },
      phone: { type: "string" },
      permission_tier: { type: "string", enum: ["admin", "salesperson", "employee", "marketing"] },
    }, ["first_name"]),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const { data, error } = await admin.from("employees").insert({
        first_name: s(args, "first_name"),
        last_name: s(args, "last_name") ?? "",
        email: s(args, "email"),
        phone: s(args, "phone"),
        permission_tier: s(args, "permission_tier") ?? "employee",
      }).select("id").single();
      if (error) throw new Error(error.message);
      try { await syncStaffToHighLevel(admin, data.id); } catch { /* same best-effort as the staff form */ }
      return { id: data.id };
    },
  },
  {
    name: "staff_set_active",
    description: "Activate or deactivate an employee. Does not delete them.",
    scopes: ["write.staff"],
    confirm: false,
    inputSchema: obj({ employee_id: UUID, is_active: { type: "boolean" } }, ["employee_id", "is_active"]),
    async execute(args, ctx) {
      const { error } = await adminOf(ctx).from("employees").update({ is_active: args.is_active === true }).eq("id", s(args, "employee_id"));
      if (error) throw new Error(error.message);
      return { ok: true };
    },
  },
  {
    name: "staff_update_wages",
    description: "Set an employee's hourly rate and commission percents.",
    scopes: ["money.payroll"],
    confirm: true,
    inputSchema: obj({
      employee_id: UUID,
      hourly_rate: { type: "number", minimum: 0 },
      addon_commission_pct: { type: "number", minimum: 0 },
      sales_commission_pct: { type: "number", minimum: 0 },
    }, ["employee_id"]),
    async execute(args, ctx) {
      const patch: Record<string, unknown> = {};
      if (typeof args.hourly_rate === "number") patch.hourly_rate = args.hourly_rate;
      if (typeof args.addon_commission_pct === "number") patch.addon_commission_pct = args.addon_commission_pct;
      if (typeof args.sales_commission_pct === "number") patch.sales_commission_pct = args.sales_commission_pct;
      const { error } = await adminOf(ctx).from("employees").update(patch).eq("id", s(args, "employee_id"));
      if (error) throw new Error(error.message);
      return { ok: true };
    },
  },
  {
    name: "staff_invite",
    description: "Email a staff invite so they can set a password. Does not reveal the password.",
    scopes: ["comms.email"],
    confirm: true,
    inputSchema: obj({ employee_id: UUID }, ["employee_id"]),
    async preview(args, ctx) {
      const { data } = await adminOf(ctx).from("employees").select("email, first_name").eq("id", s(args, "employee_id")).maybeSingle();
      return { to: data?.email ?? null, name: data?.first_name ?? null };
    },
    async execute(args, ctx) {
      const { data } = await adminOf(ctx).from("employees").select("email, first_name, last_name").eq("id", s(args, "employee_id")).maybeSingle();
      const result = await sendAccountInvite({
        type: "staff",
        email: data?.email ?? "",
        name: `${data?.first_name ?? ""} ${data?.last_name ?? ""}`.trim(),
        employeeId: s(args, "employee_id")!,
      });
      if (!result.ok) throw new Error(result.error ?? "Invite failed.");
      return { ok: true };
    },
  },
  {
    name: "packages_list",
    description: "List active packages and add-ons with their default prices.",
    scopes: ["read.catalog"],
    confirm: false,
    inputSchema: obj({}),
    async execute(_args, ctx) {
      const admin = adminOf(ctx);
      const [packages, addons] = await Promise.all([
        query(admin.from("packages").select("id, name, default_price, deposit_value, is_active").order("display_order")),
        query(admin.from("addons").select("id, name, default_price, is_active").order("display_order")),
      ]);
      return { packages, addons };
    },
  },
  {
    name: "equipment_list",
    description: "List equipment items and systems.",
    scopes: ["read.equipment"],
    confirm: false,
    inputSchema: obj({ limit: limitProp }),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const [items, systems] = await Promise.all([
        query(admin.from("equipment_items").select("id, name, system_id").order("name").limit(n(args, "limit") || 80)),
        query(admin.from("equipment_systems").select("id, name").order("name").limit(40)),
      ]);
      const itemLimit = n(args, "limit") || 80;
      const itemPage = pageMeta(items, itemLimit);
      const systemPage = pageMeta(systems, 40);
      return { items: itemPage.items, items_limit: itemPage.limit, items_returned: itemPage.returned, items_may_have_more: itemPage.may_have_more, systems: systemPage.items, systems_limit: systemPage.limit, systems_returned: systemPage.returned, systems_may_have_more: systemPage.may_have_more };
    },
  },
  {
    name: "documents_list",
    description: "List generated documents for an event, or the latest documents overall. Signing tokens are not included.",
    scopes: ["read.documents"],
    confirm: false,
    inputSchema: obj({ event_id: UUID, limit: limitProp }),
    async execute(args, ctx) {
      let q = adminOf(ctx).from("documents").select("id, title, doc_type, status, event_id, signed_at, created_at").order("created_at", { ascending: false }).limit(n(args, "limit") || 30);
      if (s(args, "event_id")) q = q.eq("event_id", s(args, "event_id"));
      const limit = n(args, "limit") || 30;
      const page = pageMeta(await query(q), limit);
      return { documents: page.items, limit: page.limit, returned: page.returned, may_have_more: page.may_have_more };
    },
  },
  {
    name: "documents_get",
    description: "Get one generated document's status and title. The signing token is not returned.",
    scopes: ["read.documents"],
    confirm: false,
    inputSchema: obj({ document_id: UUID }, ["document_id"]),
    async execute(args, ctx) {
      const doc = await query(adminOf(ctx).from("documents").select("id, title, doc_type, status, event_id, signed_at, visible_to_client, template_id, created_at").eq("id", s(args, "document_id")).maybeSingle());
      if (!doc) throw new Error("Document not found.");
      return { document: doc };
    },
  },
  {
    name: "documents_download_pdf",
    description:
      "Render a generated document to a branded PDF and return base64 bytes plus a suggested filename. Read-only; does not email or create a signing request.",
    scopes: ["read.documents"],
    confirm: false,
    inputSchema: obj({ document_id: UUID }, ["document_id"]),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const id = s(args, "document_id")!;
      const { data: doc } = await admin.from("documents").select("id, title").eq("id", id).maybeSingle();
      if (!doc) throw new Error("Document not found.");
      const { buildDocumentHtml } = await import("@/lib/documentHtml");
      const { htmlToPdf } = await import("@/lib/pdf");
      const built = await buildDocumentHtml(admin, id);
      if (!built) throw new Error("Could not render that document.");
      const pdf = await htmlToPdf(built.html);
      const filename = `${built.title.replace(/[^\w\- &']+/g, "").trim() || "Document"}.pdf`;
      return {
        document_id: id,
        filename,
        content_type: "application/pdf",
        bytes_base64: pdf.toString("base64"),
        byte_length: pdf.length,
      };
    },
  },
  {
    name: "documents_generate",
    description: "Generate a document for an event from a template using the real renderer (merge tags included). Does not email it.",
    scopes: ["write.documents"],
    confirm: false,
    inputSchema: obj({ template_id: UUID, event_id: UUID }, ["template_id", "event_id"]),
    async execute(args, ctx) {
      const doc = await generateDocumentRow(adminOf(ctx), s(args, "template_id")!, s(args, "event_id")!);
      if (!doc) throw new Error("Could not render that document.");
      return { id: doc.id, title: doc.title, doc_type: doc.doc_type };
    },
  },
  {
    name: "documents_send_for_signature",
    description:
      "Send a generated Booking Agreement (or other document) using the app's Send for signature path (merge tags + quote blocks). Optional recipient_client_ids or recipient_mode/roles choose who gets the email; default is the primary client. Recipients get the sign link; the signer of record is whoever opens /sign/[token] and signs (contract holder on the event is not changed by this tool).",
    scopes: ["comms.contract"],
    confirm: true,
    inputSchema: obj({
      document_id: UUID,
      recipient_client_ids: { type: "array", items: UUID },
      recipient_mode: {
        type: "string",
        enum: ["default", "all", "primary", "contract_holder", "roles"],
      },
      recipient_roles: { type: "array", items: { type: "string" } },
    }, ["document_id"]),
    async freeze(args, ctx) {
      return previewDocumentSend(adminOf(ctx), s(args, "document_id")!, documentRecipientInput(args));
    },
    async preview(args, ctx) {
      return previewDocumentSend(adminOf(ctx), s(args, "document_id")!, documentRecipientInput(args));
    },
    async execute(args, ctx) {
      const input = documentRecipientInput(args);
      const fresh = await previewDocumentSend(adminOf(ctx), s(args, "document_id")!, input);
      if (ctx.approvedEffectHash && sha256(canonicalJson(fresh)) !== ctx.approvedEffectHash) {
        throw new Error("The rendered agreement email changed. Nothing was sent.");
      }
      const sent = await sendDocumentForSignature(adminOf(ctx), s(args, "document_id")!, input);
      return { ok: true, to: sent.to, recipients: sent.recipients, warnings: sent.warnings };
    },
  },
  {
    name: "documents_set_status",
    description: "Set a document's status. Voiding is irreversible for the client.",
    scopes: ["write.documents"],
    confirm: true,
    inputSchema: obj({ document_id: UUID, status: { type: "string", enum: ["draft", "sent", "void"] } }, ["document_id", "status"]),
    async execute(args, ctx) {
      const { data } = await adminOf(ctx).from("documents").select("signed_at").eq("id", s(args, "document_id")).maybeSingle();
      if (data?.signed_at) throw new Error("Signed documents are locked.");
      const { error } = await adminOf(ctx).from("documents").update({ status: s(args, "status"), updated_at: new Date().toISOString() }).eq("id", s(args, "document_id"));
      if (error) throw new Error(error.message);
      return { ok: true };
    },
  },
  {
    name: "payments_list",
    description: "List payments and the schedule for an event.",
    scopes: ["money"],
    confirm: false,
    inputSchema: obj({ event_id: UUID }, ["event_id"]),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const id = s(args, "event_id");
      const [payments, schedule] = await Promise.all([
        query(admin.from("payments").select("id, amount, method, reason, status, paid_at, deleted_at, notes").eq("event_id", id).order("paid_at", { ascending: false })),
        query(admin.from("scheduled_payments").select("id, seq, label, amount, due_date").eq("event_id", id).order("seq")),
      ]);
      return { payments, schedule };
    },
  },
  {
    name: "payments_add",
    description: "Record a received payment and run payment-received automations (the Financials tab path). Card captures are not created here. When Who pays is on, optional payer (client|venue) says who paid; when omitted a Check on an event with venue-paid charges is the venue's, anything else the client's. The preview shows the decision.",
    scopes: ["money"],
    confirm: true,
    inputSchema: obj({
      event_id: UUID,
      amount: { type: "number", minimum: 0.01 },
      method: { type: "string" },
      reason: { type: "string" },
      paid_at: { type: "string" },
      notes: { type: "string" },
      payer: { type: "string", enum: ["client", "venue"] },
    }, ["event_id", "amount"]),
    async authorize(args, ctx) {
      assertEffectScopes(ctx.token.scopes, await collectAutomationEffects(adminOf(ctx), s(args, "event_id")!, "payment_received"));
    },
    async freeze(args, ctx) {
      return collectAutomationEffects(adminOf(ctx), s(args, "event_id")!, "payment_received");
    },
    async preview(args, ctx) {
      const effects = await collectAutomationEffects(adminOf(ctx), s(args, "event_id")!, "payment_received");
      const payerDecision = await decidePaymentPayer(adminOf(ctx), {
        eventId: s(args, "event_id")!,
        method: s(args, "method") ?? "other",
        payer: parsePayerArg(args.payer),
      });
      return {
        will_record: args.amount,
        method: s(args, "method") ?? "other",
        ...(payerDecision ? { payer: payerDecision.payer, payer_override: payerDecision.payer_source === "override" } : {}),
        effects,
      };
    },
    async execute(args, ctx) {
      await recordPayment(adminOf(ctx), {
        eventId: s(args, "event_id")!,
        amount: n(args, "amount"),
        method: s(args, "method") ?? "other",
        reason: s(args, "reason"),
        paidAt: s(args, "paid_at"),
        notes: s(args, "notes"),
        payer: parsePayerArg(args.payer),
      }, { drain: "event" });
      return { ok: true };
    },
  },
  {
    name: "payments_update",
    description: "Correct a recorded payment. PayPal-captured amounts stay fixed.",
    scopes: ["money"],
    confirm: true,
    inputSchema: obj({
      payment_id: UUID,
      event_id: UUID,
      amount: { type: "number", minimum: 0.01 },
      method: { type: "string" },
      reason: { type: "string" },
      paid_at: { type: "string" },
      notes: { type: "string" },
    }, ["payment_id", "event_id"]),
    async execute(args, ctx) {
      await updatePaymentRecord(adminOf(ctx), {
        paymentId: s(args, "payment_id")!,
        eventId: s(args, "event_id")!,
        amount: typeof args.amount === "number" ? args.amount : null,
        method: s(args, "method") ?? "other",
        reason: s(args, "reason"),
        paidAt: s(args, "paid_at"),
        notes: s(args, "notes"),
      });
      return { ok: true };
    },
  },
  {
    name: "payments_confirm",
    description: "Approve a pending payment (for example a Zelle claim) and run payment-received automations.",
    scopes: ["money"],
    confirm: true,
    inputSchema: obj({ payment_id: UUID, event_id: UUID, note: { type: "string" } }, ["payment_id", "event_id"]),
    async authorize(args, ctx) {
      assertEffectScopes(ctx.token.scopes, await collectAutomationEffects(adminOf(ctx), s(args, "event_id")!, "payment_received"));
    },
    async freeze(args, ctx) {
      return collectAutomationEffects(adminOf(ctx), s(args, "event_id")!, "payment_received");
    },
    async preview(args, ctx) {
      return { payment_id: s(args, "payment_id"), effects: await collectAutomationEffects(adminOf(ctx), s(args, "event_id")!, "payment_received") };
    },
    async execute(args, ctx) {
      await confirmPaymentRecord(adminOf(ctx), { paymentId: s(args, "payment_id")!, eventId: s(args, "event_id")!, note: s(args, "note") }, { drain: "event" });
      return { ok: true };
    },
  },
  {
    name: "payments_remove",
    description: "Soft-delete a payment so it stops counting toward the balance. It can be restored.",
    scopes: ["money"],
    confirm: true,
    inputSchema: obj({ payment_id: UUID, event_id: UUID }, ["payment_id", "event_id"]),
    async execute(args, ctx) {
      await softRemovePayment(adminOf(ctx), { paymentId: s(args, "payment_id")!, eventId: s(args, "event_id")!, deletedBy: actor(ctx) });
      return { ok: true };
    },
  },
  {
    name: "payments_restore",
    description: "Restore a soft-deleted payment.",
    scopes: ["money"],
    confirm: true,
    inputSchema: obj({ payment_id: UUID, event_id: UUID }, ["payment_id", "event_id"]),
    async execute(args, ctx) {
      await restorePaymentRecord(adminOf(ctx), { paymentId: s(args, "payment_id")!, eventId: s(args, "event_id")! });
      return { ok: true };
    },
  },
  {
    name: "payments_save_schedule",
    description: "Rewrite the unpaid part of the payment schedule. Paid installments cannot change, and the open rows must add up to the remaining balance.",
    scopes: ["money"],
    confirm: true,
    inputSchema: obj({
      event_id: UUID,
      rows: { type: "array", items: obj({ id: UUID, amount: { type: "number", minimum: 0 }, due_date: { type: "string" } }) },
    }, ["event_id", "rows"]),
    async execute(args, ctx) {
      const rows = Array.isArray(args.rows) ? args.rows as { id?: string; amount?: number; due_date?: string }[] : [];
      await saveRemainingScheduleRows(adminOf(ctx), s(args, "event_id")!, rows.map((row) => ({
        id: row.id ?? null,
        amount: Number(row.amount ?? 0),
        due_date: row.due_date ?? null,
      })));
      return { ok: true };
    },
  },
  {
    name: "payments_add_schedule",
    description: "Build a payment schedule from the package's allowed splits, preserving installments that are already paid.",
    scopes: ["money"],
    confirm: true,
    inputSchema: obj({
      event_id: UUID,
      plan: { type: "string" },
      total: { type: "number", minimum: 0 },
      deposit: { type: "number", minimum: 0 },
      event_date: { type: "string" },
    }, ["event_id", "plan", "total"]),
    async execute(args, ctx) {
      const plan = parseSchedulePlan(s(args, "plan"));
      if (!plan) throw new Error("Plan must be full or a split count the package allows.");
      await addScheduledPaymentPlan(adminOf(ctx), {
        eventId: s(args, "event_id")!,
        plan,
        total: n(args, "total"),
        deposit: n(args, "deposit"),
        eventDate: s(args, "event_date"),
      });
      return { ok: true };
    },
  },
  {
    name: "payments_proposal_link",
    description: "Check whether an event has a proposal link. The link itself is not returned to the agent.",
    scopes: ["read.events"],
    confirm: false,
    inputSchema: obj({ event_id: UUID }, ["event_id"]),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const { data } = await admin.from("events").select("id").eq("id", s(args, "event_id")).not("pay_token", "is", null).maybeSingle();
      if (!data) throw new Error("This event has no proposal link yet.");
      return { available: true };
    },
  },
  {
    name: "reports_outstanding",
    description: "Outstanding balance report, using the same builder as the payments report.",
    scopes: ["read.reports", "money"],
    confirm: false,
    inputSchema: obj({}),
    async execute(_args, ctx) {
      return stripSecrets(await buildOutstanding(adminOf(ctx)));
    },
  },
  {
    name: "payroll_generate",
    description: "Build payroll payables for a pay period. Hourly rows use locked timesheet amounts only; flat wages use flat_wage. Updates existing auto rows and inserts new ones. Does not pay anyone.",
    scopes: ["money.payroll"],
    confirm: true,
    inputSchema: obj({ payday: { type: "string" }, period_start: { type: "string" }, period_end: { type: "string" } }, ["payday", "period_start", "period_end"]),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const payday = s(args, "payday")!;
      const { staffCostForPayroll, staffHours: hoursFn, staffCost: costFn } = await import("@/lib/payroll");
      const { data: clockSettings } = await admin.from("time_clock_settings").select("*").eq("id", true).maybeSingle();
      const requireApproval = clockSettings?.require_approval_before_payroll !== false;
      const { data: events } = await admin.from("events").select("id, setup_time, start_time, end_time, status:event_statuses(counts_payroll), venue:venues(travel_minutes), event_staff(id, employee_id, role, pay_type, flat_wage, hourly_rate_override, timesheet_status, timesheet_hours, timesheet_amount, timesheet_rate, start_time, end_time, checked_in_at, checked_out_at, employee:employees!event_staff_employee_id_fkey(hourly_rate))").is("archived_at", null).gte("event_date", s(args, "period_start")).lte("event_date", s(args, "period_end"));
      const staffIds = (events ?? []).flatMap((ev) => ((ev.event_staff ?? []) as { id: string }[]).map((es) => es.id));
      const punchesByStaff: Record<string, { punch_type: string; punched_at: string; deleted_at: string | null }[]> = {};
      if (staffIds.length) {
        const { data: punches } = await admin.from("time_punches").select("event_staff_id, punch_type, punched_at").in("event_staff_id", staffIds).is("deleted_at", null);
        for (const p of punches ?? []) {
          const sid = p.event_staff_id as string;
          if (!punchesByStaff[sid]) punchesByStaff[sid] = [];
          punchesByStaff[sid].push({ punch_type: p.punch_type as string, punched_at: p.punched_at as string, deleted_at: null });
        }
      }
      const { data: existing } = await admin.from("payroll_payables").select("id, employee_id, event_id").eq("pay_period", payday).eq("source", "auto");
      const existingByKey = new Map((existing ?? []).map((r) => [`${r.employee_id}|${r.event_id}`, r.id as string]));
      const toInsert: Record<string, unknown>[] = [];
      let skippedHourly = 0;
      for (const ev of events ?? []) {
        if (!(ev.status as { counts_payroll?: boolean } | null)?.counts_payroll) continue;
        const travel = (ev.venue as { travel_minutes?: number | null } | null)?.travel_minutes ?? 0;
        for (const es of (ev.event_staff ?? []) as Array<{
          id: string;
          employee_id: string | null;
          role: string | null;
          pay_type: string | null;
          flat_wage: number | null;
          hourly_rate_override: number | null;
          timesheet_status: string | null;
          timesheet_hours: number | null;
          timesheet_amount: number | null;
          timesheet_rate: number | null;
          start_time: string | null;
          end_time: string | null;
          checked_in_at: string | null;
          checked_out_at: string | null;
          employee: { hourly_rate?: number | null } | null;
        }>) {
          if (!es.employee_id) continue;
          const payType = es.pay_type ?? "flat";
          const punches = punchesByStaff[es.id] ?? [];
          const hours = hoursFn(es, ev, travel, {
            actual: punches.length > 0 || !!(es.checked_in_at && es.checked_out_at),
            punches,
            settings: clockSettings,
            punchedHourly: payType === "hourly" && punches.length > 0,
          });
          let cost: number | null;
          if (payType === "hourly" && requireApproval) {
            cost = staffCostForPayroll(es, es.employee, hours);
            if (cost == null) {
              skippedHourly += 1;
              continue;
            }
          } else {
            cost = costFn(es, es.employee, hours);
          }
          const key = `${es.employee_id}|${ev.id}`;
          const existingId = existingByKey.get(key);
          if (existingId) {
            await admin.from("payroll_payables").update({ amount_owed: cost, description: es.role }).eq("id", existingId);
            await admin.from("event_staff").update({ timesheet_payable_id: existingId }).eq("id", es.id);
          } else {
            toInsert.push({
              pay_period: payday,
              payee_kind: "employee",
              employee_id: es.employee_id,
              event_id: ev.id,
              description: es.role,
              amount_owed: cost,
              source: "auto",
              _event_staff_id: es.id,
            });
          }
        }
      }
      if (toInsert.length) {
        const pending = toInsert.map((r) => ({ es: r._event_staff_id as string, employee_id: r.employee_id as string, event_id: r.event_id as string }));
        const rows = toInsert.map(({ _event_staff_id: _, ...rest }) => rest);
        const { data: inserted, error } = await admin.from("payroll_payables").insert(rows).select("id, employee_id, event_id");
        if (error) throw new Error(error.message);
        for (const row of inserted ?? []) {
          const match = pending.find((p) => p.employee_id === row.employee_id && p.event_id === row.event_id);
          if (match) await admin.from("event_staff").update({ timesheet_payable_id: row.id }).eq("id", match.es);
        }
      }
      return { inserted: toInsert.length, skipped_unapproved_hourly: skippedHourly };
    },
  },
  {
    name: "payroll_log_payment",
    description: "Record that a payroll payable was paid. This is a money record, not a bank transfer. When the payable is fully covered, linked timesheets and shifts are marked paid (same as the Payroll page).",
    scopes: ["money.payroll"],
    confirm: true,
    inputSchema: obj({ payable_id: UUID, amount: { type: "number", minimum: 0.01 }, method: { type: "string" }, notes: { type: "string" } }, ["payable_id", "amount"]),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const payableId = s(args, "payable_id")!;
      const { error } = await admin.from("payroll_payments").insert({
        payable_id: payableId,
        amount: n(args, "amount"),
        method: s(args, "method"),
        notes: s(args, "notes"),
      });
      if (error) throw new Error(error.message);
      const { applyPayablePaidStamp } = await import("@/lib/timeClockOps");
      const stamp = await applyPayablePaidStamp(admin, payableId);
      return { ok: true, stamped_paid: stamp.stamped };
    },
  },
  {
    name: "helpers_list",
    description: "List booking helpers and whether they are active. Actions are summarized by type.",
    scopes: ["read.settings"],
    confirm: false,
    inputSchema: obj({}),
    async execute(_args, ctx) {
      const rows = await query(adminOf(ctx).from("booking_helpers").select("id, title, is_active, actions").order("position"));
      const helpers = (Array.isArray(rows) ? rows : []).map((row) => {
        const item = row as { actions?: { type?: string }[] };
        return { ...item, action_types: (item.actions ?? []).map((act) => act.type), actions: undefined };
      });
      return { helpers };
    },
  },
  {
    name: "helpers_preview",
    description: "Preview the texts a booking helper would send for an event, without sending them.",
    scopes: ["helpers.run"],
    confirm: false,
    inputSchema: obj({ event_id: UUID, helper_id: UUID }, ["event_id", "helper_id"]),
    async execute(args, ctx) {
      const prompts = await previewHelperSms(adminOf(ctx), s(args, "event_id")!, s(args, "helper_id")!);
      return { prompts };
    },
  },
  {
    name: "helpers_run",
    description: "Run a booking helper the way the event-page button does: the database queues its actions, then the app outbox fills contract merge tags and sends. Event-type limits still apply. If the helper emails or texts, the token also needs those comms scopes. Optional recipient_overrides (keyed by action index) pick exact event contact ids for client email/SMS steps. By default this returns an Agent Access receipt for a master admin to approve. When that token has “Run helpers without XOS approval” or Trusted agent on, this tool runs immediately with no receipt (chat approval is still expected). Contracts still only go out through the app Send Contract path or a dedicated contract tool.",
    scopes: ["helpers.run"],
    confirm: true,
    inputSchema: obj({
      event_id: UUID,
      helper_id: UUID,
      sms_overrides: { type: "object" },
      recipient_overrides: { type: "object" },
    }, ["event_id", "helper_id"]),
    async authorize(args, ctx) {
      await requireHelperScopes(ctx, s(args, "helper_id")!);
    },
    async freeze(args, ctx) {
      const admin = adminOf(ctx);
      const [effects, prompts] = await Promise.all([
        collectHelperEffects(admin, s(args, "helper_id")!),
        previewHelperSms(admin, s(args, "event_id")!, s(args, "helper_id")!),
      ]);
      return {
        effects,
        sms_prompts: prompts,
        sms_overrides: args.sms_overrides ?? null,
        recipient_overrides: args.recipient_overrides ?? null,
      };
    },
    async preview(args, ctx) {
      const admin = adminOf(ctx);
      const [effects, prompts] = await Promise.all([
        collectHelperEffects(admin, s(args, "helper_id")!),
        previewHelperSms(admin, s(args, "event_id")!, s(args, "helper_id")!),
      ]);
      return {
        effects,
        sms_prompts: prompts,
        sms_overrides: args.sms_overrides ?? null,
        recipient_overrides: args.recipient_overrides ?? null,
      };
    },
    async execute(args, ctx) {
      const overrides = args.sms_overrides && typeof args.sms_overrides === "object" ? args.sms_overrides as Record<string, { skip?: boolean; body?: string }> : null;
      const recipientOverrides =
        args.recipient_overrides && typeof args.recipient_overrides === "object"
          ? (args.recipient_overrides as Record<string, { skip?: boolean; client_ids?: string[] }>)
          : null;
      const admin = adminOf(ctx);
      const eventId = s(args, "event_id")!;
      const helperId = s(args, "helper_id")!;

      // Server-side token flags only (never a client argument). Same path as the
      // event-page helper button: run_booking_helper + drainEventOutbox, no hold GUC.
      if (ctx.token.helpersSkipXosApproval === true || ctx.token.autoApprove === true) {
        const ran = await executeBookingHelper(admin, {
          eventId,
          helperId,
          smsOverrides: overrides,
          recipientOverrides,
          actorRole: null,
          enforceRole: false,
        });
        return {
          ok: true,
          path: "direct",
          helper_id: helperId,
          event_id: eventId,
          title: ran.title,
          helpers_skip_xos_approval: ctx.token.helpersSkipXosApproval === true,
          auto_approve: ctx.token.autoApprove === true,
        };
      }

      const approved = ctx.approvedSnapshot as { effects?: { template_body_sha256?: string | null }[] } | null;
      const approvedHashes = [...new Set((approved?.effects ?? []).map((effect) => effect.template_body_sha256).filter((hash): hash is string => Boolean(hash)))];
      // Hash check happens inside mcp_run_helper_claim in the same transaction that
      // inserts the rows, so a mismatch is blocked before claim_email_outbox can see it.
      const { data, error } = await admin.rpc("mcp_run_helper_claim", {
        p_helper_id: helperId,
        p_event_id: eventId,
        p_sms: overrides,
        p_approved_body_sha: approvedHashes,
      });
      if (error) {
        if (/mcp_run_helper_claim|schema cache|could not find/i.test(error.message)) {
          throw new Error("Running a helper from the agent needs migration 00221. Nothing was sent.");
        }
        throw new Error(error.message);
      }
      const rows = (data ?? []) as { channel: string; id: string; body_sha: string }[];
      const emailIds = rows.filter((row) => row.channel === "email").map((row) => row.id);
      const smsIds = rows.filter((row) => row.channel === "sms").map((row) => row.id);
      const email = await processOutbox(admin, {
        onlyIds: emailIds,
        fromStatus: "sending",
        bodySha256: Object.fromEntries(rows.filter((row) => row.channel === "email").map((row) => [row.id, row.body_sha])),
      });
      const sms = await processSmsOutbox(admin, {
        onlyIds: smsIds,
        fromStatus: "sending",
        bodySha256: Object.fromEntries(rows.filter((row) => row.channel === "sms").map((row) => [row.id, row.body_sha])),
      });
      return { ok: true, path: "held_claim", helper_id: helperId, event_id: eventId, email_ids: emailIds, sms_ids: smsIds, email, sms };
    },
  },
  {
    name: "email_templates_list",
    description: "List active email and SMS templates.",
    scopes: ["read.settings"],
    confirm: false,
    inputSchema: obj({}),
    async execute(_args, ctx) {
      return { templates: await query(adminOf(ctx).from("email_templates").select("id, name, group_name, is_sms, is_active, attach_mode, attach_template_id").eq("is_active", true).order("name")) };
    },
  },
  {
    name: "app_notifications_list",
    description:
      "List couple-app notification templates (push / in-app popup). Read-only. Does not send anything.",
    scopes: ["read.settings"],
    confirm: false,
    inputSchema: obj({
      active_only: { type: "boolean" },
    }),
    async execute(args, ctx) {
      let q = adminOf(ctx)
        .from("app_notification_templates")
        .select(
          "id, name, title, is_active, trigger_type, audience, schedule_days, schedule_direction, schedule_anchor, tap_action, tap_tab, tap_screen_id, show_as_popup, send_push, allow_demo_mode",
        )
        .order("name");
      if (args.active_only === true) q = q.eq("is_active", true);
      return { templates: await query(q) };
    },
  },
  {
    name: "app_notifications_preview",
    description:
      "Preview a couple-app notification template for one event with merge tags and the assigned DJ resolved. Read-only — does not queue or send.",
    scopes: ["read.settings"],
    confirm: false,
    inputSchema: obj({ template_id: UUID, event_id: UUID }, ["template_id", "event_id"]),
    async execute(args, ctx) {
      const { previewAppNotification } = await import("@/lib/appNotifications");
      const preview = await previewAppNotification(adminOf(ctx), s(args, "template_id")!, s(args, "event_id")!);
      return {
        title: preview.title,
        body: preview.body,
        dj: { name: preview.dj.name, booking_url: preview.dj.bookingUrl, employee_id: preview.dj.employeeId },
        recipients: preview.recipients,
        gate: preview.gate,
        screen: preview.screen
          ? {
              id: preview.screen.id,
              heading: preview.screen.heading,
              has_embed: Boolean(preview.screen.embed_html),
              // Embed HTML deliberately omitted from MCP preview (staff-only secret surface).
            }
          : null,
      };
    },
  },
  {
    name: "app_notifications_send",
    description:
      "Queue a couple-app notification template for one event (push + optional in-app popup). Confirm required. Respects cancelled/demo gates unless the template allows demo mode. Does not send real Expo pushes until the outbox drain runs.",
    scopes: ["write.events"],
    confirm: true,
    inputSchema: obj({ template_id: UUID, event_id: UUID }, ["template_id", "event_id"]),
    async preview(args, ctx) {
      const { previewAppNotification } = await import("@/lib/appNotifications");
      const preview = await previewAppNotification(adminOf(ctx), s(args, "template_id")!, s(args, "event_id")!);
      return {
        template_id: s(args, "template_id"),
        event_id: s(args, "event_id"),
        title: preview.title,
        body: preview.body,
        recipient_count: preview.recipients.length,
        gate: preview.gate,
        would_queue: preview.gate.ok && preview.recipients.length > 0,
      };
    },
    async execute(args, ctx) {
      const { queueAppNotificationTemplate, processAppNotificationOutbox } = await import("@/lib/appNotifications");
      const admin = adminOf(ctx);
      const result = await queueAppNotificationTemplate(admin, s(args, "template_id")!, s(args, "event_id")!, {
        triggerKey: `mcp:${new Date().toISOString()}`,
        force: true,
      });
      // Drain only marks/sends queued rows; in this agent environment we do not
      // intentionally target production couple devices — Expo send is best-effort.
      const drain = await processAppNotificationOutbox(admin);
      return { ...result, drain };
    },
  },
  {
    name: "app_notification_screens_save",
    description:
      "Create or update a couple-app notification custom screen (heading, HTML body, buttons, DJ booking embed or custom HTML). Does not send a notification.",
    scopes: ["write.settings"],
    confirm: false,
    inputSchema: obj({
      screen_id: UUID,
      name: { type: "string", minLength: 1 },
      heading: { type: "string" },
      body_html: { type: "string" },
      buttons_json: { type: "string" },
      embed_source: { type: "string", enum: ["none", "dj_booking_embed", "custom_html"] },
      custom_embed_html: { type: "string" },
      is_active: { type: "boolean" },
    }, ["name"]),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      let buttons: unknown = [];
      if (s(args, "buttons_json")) {
        try {
          buttons = JSON.parse(s(args, "buttons_json")!);
        } catch {
          throw new Error("buttons_json must be valid JSON.");
        }
      }
      const row = {
        name: s(args, "name")!,
        heading: s(args, "heading") ?? s(args, "name")!,
        body_html: s(args, "body_html") ?? "",
        buttons,
        embed_source: s(args, "embed_source") ?? "none",
        custom_embed_html: s(args, "custom_embed_html"),
        is_active: args.is_active !== false,
        updated_at: new Date().toISOString(),
      };
      const screenId = s(args, "screen_id");
      if (screenId) {
        const { error } = await admin.from("app_notification_screens").update(row).eq("id", screenId);
        if (error) throw new Error(error.message);
        return { ok: true, screen_id: screenId };
      }
      const { data, error } = await admin.from("app_notification_screens").insert(row).select("id").single();
      if (error) throw new Error(error.message);
      return { ok: true, screen_id: data.id };
    },
  },
  {
    name: "app_notification_templates_save",
    description:
      "Create or update a couple-app notification template (title, body, audience, trigger, tap target). Approval is required because later scheduled/helper sends use this copy. Does not send now.",
    scopes: ["write.settings"],
    confirm: true,
    inputSchema: obj({
      template_id: UUID,
      name: { type: "string", minLength: 1 },
      title: { type: "string" },
      body: { type: "string" },
      is_active: { type: "boolean" },
      audience: { type: "string", enum: ["hosts", "hosts_and_guests", "guests"] },
      trigger_type: { type: "string", enum: ["schedule", "status_change", "helper"] },
      schedule_days: { type: "number" },
      schedule_direction: { type: "string", enum: ["before", "after"] },
      schedule_anchor: { type: "string" },
      schedule_send_time: { type: "string" },
      tap_action: { type: "string", enum: ["tab", "screen", "none"] },
      tap_tab: { type: "string" },
      tap_screen_id: UUID,
      show_as_popup: { type: "boolean" },
      send_push: { type: "boolean" },
      allow_demo_mode: { type: "boolean" },
    }, ["name"]),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const row: Record<string, unknown> = {
        name: s(args, "name")!,
        updated_at: new Date().toISOString(),
      };
      for (const key of [
        "title",
        "body",
        "audience",
        "trigger_type",
        "schedule_direction",
        "schedule_anchor",
        "schedule_send_time",
        "tap_action",
        "tap_tab",
        "tap_screen_id",
      ]) {
        if (key in args) row[key] = args[key];
      }
      for (const key of ["is_active", "show_as_popup", "send_push", "allow_demo_mode"]) {
        if (key in args) row[key] = args[key] === true;
      }
      if ("schedule_days" in args) row.schedule_days = n(args, "schedule_days");
      const templateId = s(args, "template_id");
      if (templateId) {
        const { error } = await admin.from("app_notification_templates").update(row).eq("id", templateId);
        if (error) throw new Error(error.message);
        return { ok: true, template_id: templateId };
      }
      const { data, error } = await admin
        .from("app_notification_templates")
        .insert({ ...row, title: row.title ?? row.name, is_active: row.is_active === true })
        .select("id")
        .single();
      if (error) throw new Error(error.message);
      return { ok: true, template_id: data.id };
    },
  },
  {
    name: "app_notifications_manual_preview",
    description:
      "Preview recipients for a manual couple-app notification (all token holders, selected events, individuals, or filters). Read-only — does not queue or send.",
    scopes: ["read.settings"],
    confirm: false,
    inputSchema: obj({
      title: { type: "string", minLength: 1 },
      body: { type: "string" },
      tap_action: { type: "string", enum: ["tab", "screen", "none"] },
      tap_tab: { type: "string" },
      tap_screen_id: UUID,
      send_push: { type: "boolean" },
      show_as_popup: { type: "boolean" },
      audience_mode: { type: "string", enum: ["all", "events", "users", "filter", "test_to_me"] },
      event_ids: { type: "array", items: UUID },
      auth_user_ids: { type: "array", items: UUID },
      membership: { type: "string", enum: ["hosts", "hosts_and_guests", "guests"] },
      event_date_from: { type: "string" },
      event_date_to: { type: "string" },
      status_ids: { type: "array", items: UUID },
      include_cancelled_archived: { type: "boolean" },
    }, ["title", "audience_mode"]),
    async execute(args, ctx) {
      const { previewManualAppNotification } = await import("@/lib/appNotifications");
      const payload = manualPayloadFromArgs(args);
      const audience = manualAudienceFromArgs(args);
      const preview = await previewManualAppNotification(adminOf(ctx), payload, audience);
      return {
        title: preview.title,
        body: preview.body,
        recipient_count: preview.recipient_count,
        sample_names: preview.sample_names,
        skipped_opt_out: preview.skipped_opt_out,
        recipients: preview.recipients.slice(0, 50),
      };
    },
  },
  {
    name: "app_notifications_manual_send",
    description:
      "Queue a manual couple-app notification to a chosen audience (all users, events, individuals, or filters) and drain the Expo outbox. Always requires human approval in Agent Access — even for trusted tokens. Pass confirm:true after previewing recipients.",
    scopes: ["write.settings"],
    confirm: true,
    inputSchema: obj({
      title: { type: "string", minLength: 1 },
      body: { type: "string" },
      tap_action: { type: "string", enum: ["tab", "screen", "none"] },
      tap_tab: { type: "string" },
      tap_screen_id: UUID,
      send_push: { type: "boolean" },
      show_as_popup: { type: "boolean" },
      audience_mode: { type: "string", enum: ["all", "events", "users", "filter"] },
      event_ids: { type: "array", items: UUID },
      auth_user_ids: { type: "array", items: UUID },
      membership: { type: "string", enum: ["hosts", "hosts_and_guests", "guests"] },
      event_date_from: { type: "string" },
      event_date_to: { type: "string" },
      status_ids: { type: "array", items: UUID },
      include_cancelled_archived: { type: "boolean" },
      confirm: { type: "boolean" },
    }, ["title", "audience_mode", "confirm"]),
    async preview(args, ctx) {
      if (args.confirm !== true) throw new Error("Set confirm:true after reviewing the recipient preview.");
      const { previewManualAppNotification } = await import("@/lib/appNotifications");
      const preview = await previewManualAppNotification(adminOf(ctx), manualPayloadFromArgs(args), manualAudienceFromArgs(args));
      return {
        title: preview.title,
        body: preview.body,
        audience_mode: s(args, "audience_mode"),
        recipient_count: preview.recipient_count,
        sample_names: preview.sample_names,
        skipped_opt_out: preview.skipped_opt_out,
        would_queue: preview.recipient_count > 0,
      };
    },
    async execute(args, ctx) {
      if (args.confirm !== true) throw new Error("Set confirm:true after reviewing the recipient preview.");
      const { queueManualAppNotification } = await import("@/lib/appNotifications");
      return queueManualAppNotification(adminOf(ctx), manualPayloadFromArgs(args), manualAudienceFromArgs(args), {
        sentByAuthUserId: null,
        source: "mcp",
        drain: true,
      });
    },
  },
  {
    name: "app_notifications_send_test",
    description:
      "Queue a couple-app test notification to one staff user's device tokens (by auth_user_id or employee_id) and drain the Expo outbox. Confirm required. Use this to reach Drew's own devices without event membership.",
    scopes: ["write.settings"],
    confirm: true,
    inputSchema: obj({
      title: { type: "string", minLength: 1 },
      body: { type: "string" },
      tap_action: { type: "string", enum: ["tab", "screen", "none"] },
      tap_tab: { type: "string" },
      tap_screen_id: UUID,
      send_push: { type: "boolean" },
      show_as_popup: { type: "boolean" },
      auth_user_id: UUID,
      employee_id: UUID,
      confirm: { type: "boolean" },
    }, ["title", "confirm"]),
    async preview(args, ctx) {
      if (args.confirm !== true) throw new Error("Set confirm:true after reviewing the test target.");
      const admin = adminOf(ctx);
      const authUserId = await resolveStaffAuthUserId(admin, args);
      const { previewManualAppNotification } = await import("@/lib/appNotifications");
      const preview = await previewManualAppNotification(admin, manualPayloadFromArgs(args), {
        mode: "test_to_me",
        authUserIds: [authUserId],
      });
      return {
        auth_user_id: authUserId,
        title: preview.title,
        body: preview.body,
        recipient_count: preview.recipient_count,
        sample_names: preview.sample_names,
      };
    },
    async execute(args, ctx) {
      if (args.confirm !== true) throw new Error("Set confirm:true after reviewing the test target.");
      const admin = adminOf(ctx);
      const authUserId = await resolveStaffAuthUserId(admin, args);
      const { queueAppNotificationTestToUser } = await import("@/lib/appNotifications");
      return queueAppNotificationTestToUser(admin, manualPayloadFromArgs(args), authUserId, {
        sentByAuthUserId: authUserId,
        source: "mcp",
        drain: true,
      });
    },
  },
  {
    name: "comms_list_app_migration_events",
    description:
      "List upcoming booked events for the Vibo → Xpress DJs App migration sender. Returns summary counts, available migration email/SMS templates, and matching events with safe fields only (no Vibo URLs or secrets). Requires settings edit (write.settings), same as /app-migration.",
    scopes: ["write.settings"],
    confirm: false,
    inputSchema: obj({
      from: { type: "string", description: "Inclusive event_date start (YYYY-MM-DD)." },
      to: { type: "string", description: "Inclusive event_date end (YYYY-MM-DD)." },
      include_past: { type: "boolean" },
      booking_type: { type: "string", enum: ["all", "villa", "direct"] },
      app_status: { type: "string", enum: ["not_joined", "joined", "all"] },
      migration_status: { type: "string", enum: ["not_sent", "sent", "all"] },
      email_template_id: UUID,
      sms_template_id: UUID,
      limit: { type: "integer", minimum: 1, maximum: 500 },
    }),
    async execute(args, ctx) {
      const payload = await loadMigrationEventsPayload(adminOf(ctx), {
        from: s(args, "from"),
        to: s(args, "to"),
        includePast: args.include_past === true,
        bookingType: s(args, "booking_type") ?? "all",
        appStatus: s(args, "app_status") ?? "all",
        migrationStatus: s(args, "migration_status") ?? "all",
        emailTemplateId: s(args, "email_template_id"),
        smsTemplateId: s(args, "sms_template_id"),
        limit: typeof args.limit === "number" ? args.limit : null,
      });
      // MCP clients do not need the unfiltered allEvents mirror the admin UI uses.
      return {
        today_ymd: payload.todayYmd,
        summary: payload.summary,
        events: payload.events,
        email_templates: payload.emailTemplates,
        sms_templates: payload.smsTemplates,
        default_email_template_id: payload.defaultEmailTemplateId,
        default_sms_template_id: payload.defaultSmsTemplateId,
        returned: payload.events.length,
      };
    },
  },
  // XOS approval bypassed for Vibo→Xpress App migration (see MIGRATION_SKIP_XOS_APPROVAL_TOOLS).
  {
    name: "comms_send_app_migration_batch",
    description:
      "Send the App Migration (Switch from Vibo) email and/or SMS to an explicit list of event ids (max 50). Defaults to the migration templates. Never sends to \"all\" — event_ids is required. Same pipeline as POST /api/app-migration/send. Requires settings edit plus the comms scopes for the channels you enable. Runs immediately without an Agent Access receipt (temporary Vibo→Xpress App migration bypass).",
    scopes: ["write.settings"],
    confirm: true,
    inputSchema: obj(
      {
        event_ids: { type: "array", items: UUID, minItems: 1, maxItems: 50 },
        send_email: { type: "boolean", description: "Default true. Uses the migration email template when email_template_id is omitted." },
        send_sms: { type: "boolean", description: "Default true. Uses the migration SMS template when sms_template_id is omitted." },
        email_template_id: UUID,
        sms_template_id: UUID,
        skip_already_sent: { type: "boolean", description: "Default true. Skip events that already received this migration template." },
      },
      ["event_ids"],
    ),
    async authorize(args, ctx) {
      const sendEmail = args.send_email !== false;
      const sendSms = args.send_sms !== false;
      if (sendEmail && !ctx.token.scopes.includes("comms.email")) {
        throw new McpScopeError("Sending migration email needs comms.email.");
      }
      if (sendSms && !ctx.token.scopes.includes("comms.sms")) {
        throw new McpScopeError("Sending migration SMS needs comms.sms.");
      }
    },
    async freeze(args, ctx) {
      const prepared = await prepareMigrationSend(adminOf(ctx), {
        eventIds: args.event_ids,
        sendEmail: args.send_email !== false,
        sendSms: args.send_sms !== false,
        emailTemplateId: s(args, "email_template_id"),
        smsTemplateId: s(args, "sms_template_id"),
        skipAlreadySent: args.skip_already_sent !== false,
      });
      if (!prepared.ok) throw new Error(prepared.error);
      return previewMigrationBatch(adminOf(ctx), prepared.prepared);
    },
    async preview(args, ctx) {
      const prepared = await prepareMigrationSend(adminOf(ctx), {
        eventIds: args.event_ids,
        sendEmail: args.send_email !== false,
        sendSms: args.send_sms !== false,
        emailTemplateId: s(args, "email_template_id"),
        smsTemplateId: s(args, "sms_template_id"),
        skipAlreadySent: args.skip_already_sent !== false,
      });
      if (!prepared.ok) throw new Error(prepared.error);
      return previewMigrationBatch(adminOf(ctx), prepared.prepared);
    },
    async execute(args, ctx) {
      const prepared = await prepareMigrationSend(adminOf(ctx), {
        eventIds: args.event_ids,
        sendEmail: args.send_email !== false,
        sendSms: args.send_sms !== false,
        emailTemplateId: s(args, "email_template_id"),
        smsTemplateId: s(args, "sms_template_id"),
        skipAlreadySent: args.skip_already_sent !== false,
      });
      if (!prepared.ok) throw new Error(prepared.error);
      return sendMigrationBatch(adminOf(ctx), {
        eventIds: prepared.prepared.eventIds,
        prepared: prepared.prepared,
        concurrency: 3,
      });
    },
  },
  {
    name: "comms_send_email_template",
    description:
      "Send one email template for an event. Database merge tags are filled first, then the outbox fills quote, payment-plan, and sign-link tags and may attach a document. E-sign / Booking Agreement attaches need comms.contract. PDF attaches of receipts (or other non-contract docs) only need comms.email.",
    scopes: ["comms.email"],
    confirm: true,
    inputSchema: obj({
      event_id: UUID,
      template_id: UUID,
      to: { type: "string", enum: ["primary_client", "custom"] },
      address: { type: "string" },
    }, ["event_id", "template_id"]),
    async authorize(args, ctx) {
      const admin = adminOf(ctx);
      const { data } = await admin
        .from("email_templates")
        .select("attach_template_id, attach_mode")
        .eq("id", s(args, "template_id"))
        .maybeSingle();
      if (!data?.attach_template_id) return;
      const mode = data.attach_mode ?? "esign_link";
      if (mode === "pdf") {
        const { data: docTpl } = await admin
          .from("document_templates")
          .select("doc_type")
          .eq("id", data.attach_template_id)
          .maybeSingle();
        // Receipts and other non-contract PDFs do not need comms.contract.
        if (docTpl?.doc_type && docTpl.doc_type !== "contract") return;
      }
      if (!ctx.token.scopes.includes("comms.contract")) {
        throw new McpScopeError("This template attaches a contract and needs comms.contract.");
      }
    },
    async freeze(args, ctx) {
      return freezeTemplateEmail(adminOf(ctx), {
        eventId: s(args, "event_id")!,
        templateId: s(args, "template_id")!,
        to: (s(args, "to") as "primary_client" | "custom") ?? "primary_client",
        address: s(args, "address"),
      });
    },
    async preview(args, ctx) {
      return previewTemplateEmail(adminOf(ctx), {
        eventId: s(args, "event_id")!,
        templateId: s(args, "template_id")!,
        to: (s(args, "to") as "primary_client" | "custom") ?? "primary_client",
        address: s(args, "address"),
      });
    },
    async execute(args, ctx) {
      return sendTemplateEmail(adminOf(ctx), {
        eventId: s(args, "event_id")!,
        templateId: s(args, "template_id")!,
        to: (s(args, "to") as "primary_client" | "custom") ?? "primary_client",
        address: s(args, "address"),
        expectedHash: ctx.approvedEffectHash,
      });
    },
  },
  {
    name: "comms_send_sms",
    description: "Text the client through the SMS outbox (HighLevel). Pass a body or an SMS template id. Marketing templates still honor the consent gate inside the outbox.",
    scopes: ["comms.sms"],
    confirm: true,
    inputSchema: obj({
      event_id: UUID,
      body: { type: "string", maxLength: 1600 },
      template_id: UUID,
      to: { type: "string", enum: ["primary_client", "custom"] },
      number: { type: "string" },
    }, ["event_id"]),
    async freeze(args, ctx) {
      return previewSms(adminOf(ctx), {
        eventId: s(args, "event_id")!,
        body: s(args, "body"),
        templateId: s(args, "template_id"),
        to: (s(args, "to") as "primary_client" | "custom") ?? "primary_client",
        number: s(args, "number"),
      });
    },
    async preview(args, ctx) {
      return previewSms(adminOf(ctx), {
        eventId: s(args, "event_id")!,
        body: s(args, "body"),
        templateId: s(args, "template_id"),
        to: (s(args, "to") as "primary_client" | "custom") ?? "primary_client",
        number: s(args, "number"),
      });
    },
    async execute(args, ctx) {
      return sendSms(adminOf(ctx), {
        eventId: s(args, "event_id")!,
        body: s(args, "body"),
        templateId: s(args, "template_id"),
        to: (s(args, "to") as "primary_client" | "custom") ?? "primary_client",
        number: s(args, "number"),
      });
    },
  },
  {
    name: "comms_drain_outbox",
    description: "Send whatever is already queued in the email and SMS outboxes. This is the same drain the cron uses. It can deliver many client messages.",
    scopes: ["comms.email", "comms.sms"],
    confirm: true,
    inputSchema: obj({}),
    async freeze(_args, ctx) {
      return queuedOutboxSnapshot(adminOf(ctx));
    },
    async preview(_args, ctx) {
      return queuedOutboxSnapshot(adminOf(ctx));
    },
    async execute(_args, ctx) {
      const snapshot = ctx.approvedSnapshot as { email?: { id: string; body?: string | null }[]; sms?: { id: string; body?: string | null }[] } | undefined;
      if (!snapshot) throw new Error("This drain has no approved message list. Nothing was sent.");
      const emailIds = (snapshot.email ?? []).map((row) => row.id);
      const smsIds = (snapshot.sms ?? []).map((row) => row.id);
      const email = await processOutbox(adminOf(ctx), {
        onlyIds: emailIds,
        bodySha256: Object.fromEntries((snapshot.email ?? []).map((row) => [row.id, sha256(row.body ?? "")])),
      });
      const sms = await processSmsOutbox(adminOf(ctx), {
        onlyIds: smsIds,
        bodySha256: Object.fromEntries((snapshot.sms ?? []).map((row) => [row.id, sha256(row.body ?? "")])),
      });
      return { email, sms, claimed_email_ids: emailIds, claimed_sms_ids: smsIds };
    },
  },
  {
    name: "comms_run_scheduled",
    description: "Send the scheduled email and text templates that are due today for one event. The approval lists each rendered message. It does not run the global cron or send other events.",
    scopes: ["write.events"],
    confirm: true,
    inputSchema: obj({ event_id: UUID }, ["event_id"]),
    async authorize(args, ctx) {
      const due = await dueScheduledMessages(adminOf(ctx), s(args, "event_id")!);
      const needsEmail = due.some((item) => !item.is_sms);
      const needsSms = due.some((item) => item.is_sms);
      if (needsEmail && !ctx.token.scopes.includes("comms.email")) throw new McpScopeError("A due email needs comms.email.");
      if (needsSms && !ctx.token.scopes.includes("comms.sms")) throw new McpScopeError("A due text needs comms.sms.");
    },
    async freeze(args, ctx) {
      return { messages: await dueScheduledMessages(adminOf(ctx), s(args, "event_id")!) };
    },
    async preview(args, ctx) {
      return { messages: await dueScheduledMessages(adminOf(ctx), s(args, "event_id")!) };
    },
    async execute(args, ctx) {
      const approved = (ctx.approvedSnapshot as { messages?: { template_id: string; is_sms: boolean; to: string | null; subject: string | null; body: string }[] } | undefined)?.messages;
      if (!approved) throw new Error("This scheduled send has no approved message list. Nothing was sent.");
      const fresh = await dueScheduledMessages(adminOf(ctx), s(args, "event_id")!);
      if (sha256(canonicalJson(fresh)) !== sha256(canonicalJson(approved))) {
        throw new Error("A scheduled message changed after approval. Nothing was sent.");
      }
      const admin = adminOf(ctx);
      const emailIds: string[] = [];
      const smsIds: string[] = [];
      for (const message of approved) {
        if (!message.to || !message.body) continue;
        if (message.is_sms) {
          const row = await query(admin.from("sms_log").insert({
            event_id: s(args, "event_id"), to_number: message.to, body: message.body, status: "queued", is_marketing: true, bypass_comms_pause: true,
          }).select("id").single()) as { id: string };
          smsIds.push(row.id);
        } else {
          const row = await query(admin.from("email_log").insert({
            event_id: s(args, "event_id"), to_address: message.to, subject: message.subject ?? "", body_html: message.body, status: "queued", bypass_comms_pause: true,
          }).select("id").single()) as { id: string };
          emailIds.push(row.id);
        }
      }
      const email = await processOutbox(admin, { onlyIds: emailIds });
      const sms = await processSmsOutbox(admin, { onlyIds: smsIds });
      return { email, sms, email_ids: emailIds, sms_ids: smsIds };
    },
  },
  {
    name: "inbox_list",
    description: "List recent inbox conversations.",
    scopes: ["read.inbox"],
    confirm: false,
    inputSchema: obj({ limit: limitProp }),
    async execute(args, ctx) {
      const limit = n(args, "limit") || 40;
      const page = pageMeta(await query(adminOf(ctx).from("hl_conversations").select("id, contact_name, phone, email, last_message_at, last_message_body, unread_count").order("last_message_at", { ascending: false }).limit(limit)), limit);
      return { conversations: page.items, limit: page.limit, returned: page.returned, may_have_more: page.may_have_more };
    },
  },
  {
    name: "inbox_get",
    description: "Read one inbox thread. Does not send a reply.",
    scopes: ["read.inbox"],
    confirm: false,
    inputSchema: obj({ conversation_id: UUID }, ["conversation_id"]),
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const id = s(args, "conversation_id");
      const [conversation, messages] = await Promise.all([
        query(admin.from("hl_conversations").select("id, contact_name, phone, email, client_id").eq("id", id).maybeSingle()),
        query(admin.from("hl_messages").select("id, direction, message_type, body, date_added").eq("conversation_id", id).order("date_added", { ascending: true }).limit(200)),
      ]);
      const messagePage = pageMeta(messages, 200);
      return { conversation, messages: messagePage.items, messages_limit: messagePage.limit, messages_returned: messagePage.returned, messages_may_have_more: messagePage.may_have_more };
    },
  },
  {
    name: "inbox_reply",
    description: "Reply in an existing conversation through the SMS/email outbox. Channel Email needs comms.email. Other channels need comms.sms.",
    scopes: ["read.inbox"],
    confirm: true,
    inputSchema: obj({
      conversation_id: UUID,
      body: { type: "string", minLength: 1, maxLength: 4000 },
      channel: { type: "string", enum: ["SMS", "Email", "WhatsApp"] },
      subject: { type: "string" },
    }, ["conversation_id", "body"]),
    async authorize(args, ctx) {
      const channel = s(args, "channel") ?? "SMS";
      const need = channel === "Email" ? "comms.email" : "comms.sms";
      if (!ctx.token.scopes.includes(need)) throw new McpScopeError(`Replying by ${channel} needs ${need}.`);
      if (channel === "SMS") assertSmsBody(s(args, "body") ?? "");
    },
    async freeze(args, ctx) {
      return inboxReplySnapshot(adminOf(ctx), args);
    },
    async preview(args, ctx) {
      return inboxReplySnapshot(adminOf(ctx), args);
    },
    async execute(args, ctx) {
      const admin = adminOf(ctx);
      const id = s(args, "conversation_id")!;
      const channel = (s(args, "channel") ?? "SMS") as "SMS" | "Email" | "WhatsApp";
      const body = channel === "SMS" ? assertSmsBody(s(args, "body") ?? "") : (s(args, "body") ?? "");
      const { data: conv } = await admin.from("hl_conversations").select("id, phone, email, client_id, hl_contact_id").eq("id", id).maybeSingle();
      if (!conv) throw new Error("Conversation not found.");
      if (channel === "SMS" && conv.phone && await isPhoneOptedOut(admin, conv.phone)) {
        throw new Error("This number is opted out (STOP). Nothing was sent.");
      }
      const { data: queued, error } = await admin.from("sms_log").insert({
        client_id: conv.client_id,
        to_number: conv.phone,
        to_address: conv.email,
        channel,
        subject: s(args, "subject"),
        hl_target_contact_id: conv.hl_contact_id,
        body,
        is_marketing: channel === "SMS",
      }).select("id").single();
      if (error) throw new Error(error.message);
      await processSmsOutbox(admin, { onlyIds: [queued.id as string] });
      return { ok: true, classification: channel === "SMS" ? "freeform_is_marketing" : channel };
    },
  },
  {
    name: "settings_overview",
    description: "Read company name, timezone, and email sender identity. Does not return vendor API keys.",
    scopes: ["read.settings"],
    confirm: false,
    inputSchema: obj({}),
    async execute(_args, ctx) {
      const row = await query(adminOf(ctx).from("company_settings").select("company_name, timezone, from_name, from_email, reply_to, email_provider").eq("id", true).maybeSingle());
      return { company: row };
    },
  },
  ...payerTools,
];

const READ_ONLY_TOOLS = new Set([
  "search",
  "events_list",
  "events_search",
  "events_summary",
  "events_get",
  "events_get_join_links",
  "events_form_options",
  "planning_get",
  "clients_list",
  "clients_get",
  "venues_list",
  "venues_get",
  "vendors_list",
  "vendors_get",
  "staff_list",
  "staff_get",
  "packages_list",
  "equipment_list",
  "documents_list",
  "documents_get",
  "documents_download_pdf",
  "payments_list",
  "payments_proposal_link",
  "reports_outstanding",
  "helpers_list",
  "helpers_preview",
  "email_templates_list",
  "app_notifications_list",
  "app_notifications_preview",
  "app_notifications_manual_preview",
  "inbox_list",
  "inbox_get",
  "settings_overview",
  "billing_partners_list",
  "venue_receivables_list",
  "comms_list_app_migration_events",
]);

for (const tool of officeTools) {
  if (!READ_ONLY_TOOLS.has(tool.name)) tool.writes = true;
}
