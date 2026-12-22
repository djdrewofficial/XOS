/**
 * Pure helpers for the Batch App Migration Sender (safe for client + unit tests).
 */

export const APP_MIGRATION_EMAIL_TEMPLATE_NAME = "App Migration - Switch from Vibo";
export const APP_MIGRATION_SMS_TEMPLATE_NAME = "App Migration - Switch from Vibo (SMS)";
export const APP_MIGRATION_EMAIL_TEMPLATE_ID = "fb535c70-4410-4f82-808a-9f6926e759a2";
export const APP_MIGRATION_SMS_TEMPLATE_ID = "8dfb174b-266b-492b-b906-c2b3c450dc91";

/** Hard cap so one click cannot blast the whole book or time out Netlify. */
export const APP_MIGRATION_MAX_BATCH = 50;

/** sms_log.purpose prefix — sms_log has no template_id column. */
export const APP_MIGRATION_SMS_PURPOSE_PREFIX = "app_migration:";

export type DatePreset = "all" | "next14" | "batch1" | "batch2" | "batch3" | "custom";
export type BookingTypeFilter = "all" | "villa" | "direct";
export type AppStatusFilter = "not_joined" | "joined" | "all";
export type MigrationStatusFilter = "not_sent" | "sent" | "all";

export type MigrationTemplateOpt = { id: string; name: string; is_sms: boolean };

export type MigrationEventRow = {
  id: string;
  name: string;
  event_date: string | null;
  status_name: string | null;
  venue_name: string | null;
  is_villa: boolean;
  client_name: string | null;
  client_email: string | null;
  client_cell: string | null;
  has_vibo_link: boolean;
  has_join_link: boolean;
  app_joined_count: number;
  xos_song_count: number;
  has_xos_planning: boolean;
  migration_email_sent_at: string | null;
  migration_sms_sent_at: string | null;
};

export type MigrationSummary = {
  totalUpcoming: number;
  joinedApp: number;
  notJoinedYet: number;
  alreadySentMigration: number;
  missingPlanningInXos: number;
};

export type MigrationSendChannelResult = "sent" | "skipped" | "error";

export type MigrationEventSendResult = {
  eventId: string;
  eventName: string;
  email: MigrationSendChannelResult | "none";
  sms: MigrationSendChannelResult | "none";
  reason?: string;
};

export type MigrationSendSummary = {
  emailsSent: number;
  smsSent: number;
  skipped: number;
  failed: number;
  results: MigrationEventSendResult[];
};

export function migrationSmsPurpose(templateId: string): string {
  return `${APP_MIGRATION_SMS_PURPOSE_PREFIX}${templateId}`;
}

/** YYYY-MM-DD + N calendar days (UTC date math on the YMD parts). */
export function addDaysYmd(ymd: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!m) return ymd;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  const y = dt.getUTCFullYear();
  const mo = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${d}`;
}

function maxYmd(a: string, b: string): string {
  return a >= b ? a : b;
}

/**
 * Batch date windows for the upcoming season.
 * Batch 1 = Jan–Mar, Batch 2 = Apr–Jun, Batch 3 = Jul+ of the year that still
 * has upcoming dates relative to `todayYmd`.
 */
export function resolveDatePreset(
  preset: DatePreset,
  todayYmd: string,
  custom?: { from?: string | null; to?: string | null },
): { from: string | null; to: string | null; warnNext14: boolean } {
  if (preset === "custom") {
    return {
      from: (custom?.from ?? "").trim() || todayYmd,
      to: (custom?.to ?? "").trim() || null,
      warnNext14: false,
    };
  }
  if (preset === "all") {
    return { from: todayYmd, to: null, warnNext14: false };
  }
  if (preset === "next14") {
    return { from: todayYmd, to: addDaysYmd(todayYmd, 14), warnNext14: true };
  }

  const y = Number(todayYmd.slice(0, 4));
  const month = Number(todayYmd.slice(5, 7));
  // Season year for Jan–Jun / Jul+ batches: after June, the next calendar year's
  // Jan–Mar / Apr–Jun / Jul+ windows are the migration targets (e.g. Dec 2026 → 2027).
  const seasonYear = month >= 7 ? y + 1 : y;

  if (preset === "batch1") {
    return {
      from: maxYmd(todayYmd, `${seasonYear}-01-01`),
      to: `${seasonYear}-03-31`,
      warnNext14: false,
    };
  }
  if (preset === "batch2") {
    return {
      from: maxYmd(todayYmd, `${seasonYear}-04-01`),
      to: `${seasonYear}-06-30`,
      warnNext14: false,
    };
  }
  return {
    from: maxYmd(todayYmd, `${seasonYear}-07-01`),
    to: null,
    warnNext14: false,
  };
}

export function isVillaEvent(statusName: string | null | undefined, venueName: string | null | undefined): boolean {
  if ((statusName ?? "").trim() === "Booked EV") return true;
  return /villa\s*toscana/i.test(venueName ?? "");
}

export function hasViboLink(customFields: unknown): boolean {
  if (!customFields || typeof customFields !== "object") return false;
  const link = (customFields as Record<string, unknown>).vibo_link;
  return typeof link === "string" && link.trim().length > 0;
}

export function clientDisplayName(client: {
  first_name?: string | null;
  last_name?: string | null;
} | null | undefined): string | null {
  if (!client) return null;
  const name = [client.first_name, client.last_name].map((p) => (p ?? "").trim()).filter(Boolean).join(" ");
  return name || null;
}

/** Distinctive plain-text snippet from an SMS template for body matching. */
export function smsTemplateFingerprint(bodyHtml: string | null | undefined): string | null {
  const plain = (bodyHtml ?? "")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return null;
  const marker = "moved your planning from Vibo to our new Xpress DJs App";
  if (plain.toLowerCase().includes(marker.toLowerCase())) return marker;
  const cleaned = plain.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  if (cleaned.length < 12) return null;
  return cleaned.slice(0, 48);
}

export function validateSendPayload(input: {
  eventIds: unknown;
  emailTemplateId?: string | null;
  smsTemplateId?: string | null;
  maxBatch?: number;
}): { ok: true; eventIds: string[] } | { ok: false; error: string; status: number } {
  const maxBatch = input.maxBatch ?? APP_MIGRATION_MAX_BATCH;
  if (!Array.isArray(input.eventIds) || input.eventIds.length === 0) {
    return { ok: false, error: "Select at least one event.", status: 400 };
  }
  if (input.eventIds.length > maxBatch) {
    return {
      ok: false,
      error: `Batch size is capped at ${maxBatch} events per request.`,
      status: 400,
    };
  }
  const eventIds: string[] = [];
  for (const id of input.eventIds) {
    if (typeof id !== "string" || !id.trim()) {
      return { ok: false, error: "Every event id must be a non-empty string.", status: 400 };
    }
    eventIds.push(id.trim());
  }
  const emailId = input.emailTemplateId?.trim() || null;
  const smsId = input.smsTemplateId?.trim() || null;
  if (!emailId && !smsId) {
    return { ok: false, error: "Choose an email template, an SMS template, or both.", status: 400 };
  }
  return { ok: true, eventIds };
}

/**
 * Resolve which channels/templates a migration batch will use.
 * sendEmail/sendSms default to true; omitted template ids fall back to the
 * migration defaults when that channel is enabled.
 */
export function resolveMigrationSendChannels(input: {
  sendEmail?: boolean;
  sendSms?: boolean;
  emailTemplateId?: string | null;
  smsTemplateId?: string | null;
  defaultEmailTemplateId?: string | null;
  defaultSmsTemplateId?: string | null;
}):
  | { ok: true; emailTemplateId: string | null; smsTemplateId: string | null; sendEmail: boolean; sendSms: boolean }
  | { ok: false; error: string; status: number } {
  const sendEmail = input.sendEmail !== false;
  const sendSms = input.sendSms !== false;
  if (!sendEmail && !sendSms) {
    return { ok: false, error: "Enable email, SMS, or both.", status: 400 };
  }

  const emailTemplateId = sendEmail
    ? (input.emailTemplateId?.trim() || input.defaultEmailTemplateId?.trim() || null)
    : null;
  const smsTemplateId = sendSms
    ? (input.smsTemplateId?.trim() || input.defaultSmsTemplateId?.trim() || null)
    : null;

  if (sendEmail && !emailTemplateId) {
    return { ok: false, error: "No migration email template is available.", status: 400 };
  }
  if (sendSms && !smsTemplateId) {
    return { ok: false, error: "No migration SMS template is available.", status: 400 };
  }

  return {
    ok: true,
    emailTemplateId,
    smsTemplateId,
    sendEmail,
    sendSms,
  };
}

/** Cap a filtered event list for MCP/API responses (never returns more than limit). */
export function limitMigrationEvents<T>(rows: T[], limit?: number | null): T[] {
  if (limit == null || !Number.isFinite(limit) || limit <= 0) return rows;
  return rows.slice(0, Math.floor(limit));
}

export function decideChannelSend(opts: {
  enabled: boolean;
  alreadySentAt: string | null;
  skipAlreadySent: boolean;
  hasContact: boolean;
  missingContactReason: string;
}): { action: "send" | "skip" | "none"; reason?: string } {
  if (!opts.enabled) return { action: "none" };
  if (opts.skipAlreadySent && opts.alreadySentAt) {
    return { action: "skip", reason: "Already sent this template." };
  }
  if (!opts.hasContact) {
    return { action: "skip", reason: opts.missingContactReason };
  }
  return { action: "send" };
}

export function filterMigrationEvents(
  rows: MigrationEventRow[],
  filters: {
    bookingType: BookingTypeFilter;
    appStatus: AppStatusFilter;
    migrationStatus: MigrationStatusFilter;
    search: string;
    emailEnabled: boolean;
    smsEnabled: boolean;
  },
): MigrationEventRow[] {
  const q = filters.search.trim().toLowerCase();
  return rows.filter((row) => {
    if (filters.bookingType === "villa" && !row.is_villa) return false;
    if (filters.bookingType === "direct" && row.is_villa) return false;

    const joined = row.app_joined_count > 0;
    if (filters.appStatus === "not_joined" && joined) return false;
    if (filters.appStatus === "joined" && !joined) return false;

    const sent =
      (filters.emailEnabled && Boolean(row.migration_email_sent_at)) ||
      (filters.smsEnabled && Boolean(row.migration_sms_sent_at)) ||
      (!filters.emailEnabled &&
        !filters.smsEnabled &&
        (Boolean(row.migration_email_sent_at) || Boolean(row.migration_sms_sent_at)));
    if (filters.migrationStatus === "not_sent" && sent) return false;
    if (filters.migrationStatus === "sent" && !sent) return false;

    if (q) {
      const hay = `${row.name} ${row.client_name ?? ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function summarizeMigrationEvents(
  rows: MigrationEventRow[],
  opts: { emailEnabled: boolean; smsEnabled: boolean },
): MigrationSummary {
  let joinedApp = 0;
  let notJoinedYet = 0;
  let alreadySentMigration = 0;
  let missingPlanningInXos = 0;
  for (const row of rows) {
    if (row.app_joined_count > 0) joinedApp += 1;
    else notJoinedYet += 1;
    const sent =
      (opts.emailEnabled && Boolean(row.migration_email_sent_at)) ||
      (opts.smsEnabled && Boolean(row.migration_sms_sent_at)) ||
      (!opts.emailEnabled &&
        !opts.smsEnabled &&
        (Boolean(row.migration_email_sent_at) || Boolean(row.migration_sms_sent_at)));
    if (sent) alreadySentMigration += 1;
    if (!row.has_xos_planning) missingPlanningInXos += 1;
  }
  return {
    totalUpcoming: rows.length,
    joinedApp,
    notJoinedYet,
    alreadySentMigration,
    missingPlanningInXos,
  };
}

export function eventWithinNext14Days(eventDate: string | null | undefined, todayYmd: string): boolean {
  if (!eventDate) return false;
  const end = addDaysYmd(todayYmd, 14);
  return eventDate >= todayYmd && eventDate <= end;
}
