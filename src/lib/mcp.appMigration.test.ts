import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  APP_MIGRATION_EMAIL_TEMPLATE_ID,
  APP_MIGRATION_MAX_BATCH,
  APP_MIGRATION_SMS_TEMPLATE_ID,
  filterMigrationEvents,
  resolveMigrationSendChannels,
  summarizeMigrationEvents,
  validateSendPayload,
  type MigrationEventRow,
} from "./appMigrationLogic.ts";
import { generateServiceToken } from "./mcp/crypto.ts";
import { handleMcp, toolText, type LiveTool } from "./mcp/protocol.ts";
import { memoryStore } from "./mcp/store.ts";
import {
  MIGRATION_SKIP_XOS_APPROVAL_TOOLS,
  skipsXosApproval,
  type ServiceTokenRow,
} from "./mcp/auth.ts";
import { McpScopeError } from "./mcp/types.ts";
import { validateArgs } from "./mcp/validate.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const EVENT_A = "32e79b00-bfa5-4cc1-ae4d-488b0a2fab87";
const EVENT_B = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function issued(scopes: string[]) {
  const minted = generateServiceToken();
  const row: ServiceTokenRow = {
    id: "tok_migration",
    name: "Migration test",
    scopes,
    expires_at: null,
    revoked_at: null,
    overlap_until: null,
    token_hash: minted.hash,
  };
  return { raw: minted.raw, row };
}

function callTool(name: string, args: Record<string, unknown>, id = 1) {
  return { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } };
}

function row(partial: Partial<MigrationEventRow> & { id: string }): MigrationEventRow {
  return {
    name: "Sample Wedding",
    event_date: "2027-03-15",
    status_name: "Booked",
    venue_name: "Some Hall",
    is_villa: false,
    client_name: "Jordan Lee",
    client_email: "jordan@example.com",
    client_cell: "+15551234567",
    has_vibo_link: true,
    has_join_link: false,
    app_joined_count: 0,
    xos_song_count: 0,
    has_xos_planning: false,
    migration_email_sent_at: null,
    migration_sms_sent_at: null,
    ...partial,
  };
}

const listSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    from: { type: "string" },
    to: { type: "string" },
    include_past: { type: "boolean" },
    booking_type: { type: "string", enum: ["all", "villa", "direct"] },
    app_status: { type: "string", enum: ["not_joined", "joined", "all"] },
    migration_status: { type: "string", enum: ["not_sent", "sent", "all"] },
    email_template_id: { type: "string", format: "uuid" },
    sms_template_id: { type: "string", format: "uuid" },
    limit: { type: "integer", minimum: 1, maximum: 500 },
  },
  required: [] as string[],
};

const sendSchema = {
  type: "object",
  additionalProperties: false,
  required: ["event_ids"],
  properties: {
    event_ids: { type: "array", items: { type: "string", format: "uuid" }, minItems: 1, maxItems: 50 },
    send_email: { type: "boolean" },
    send_sms: { type: "boolean" },
    email_template_id: { type: "string", format: "uuid" },
    sms_template_id: { type: "string", format: "uuid" },
    skip_already_sent: { type: "boolean" },
  },
};

describe("mcp app migration tools", () => {
  it("documents write.settings on list and confirm+comms on batch send", () => {
    const office = read("src/lib/mcp/tools/office.ts");
    const docs = read("docs/mcp.md");
    const auth = read("src/lib/mcp/auth.ts");
    assert.match(docs, /comms_list_app_migration_events/);
    assert.match(docs, /comms_send_app_migration_batch/);
    assert.match(docs, /migration bypass/);
    assert.match(office, /comms_list_app_migration_events/);
    assert.match(office, /comms_send_app_migration_batch/);
    assert.match(office, /"comms_list_app_migration_events"/);
    assert.match(office, /XOS approval bypassed for Vibo→Xpress App migration/);
    assert.match(auth, /comms_send_app_migration_batch/);
    assert.match(auth, /planning_save_answers/);
    assert.match(auth, /planning_add_songs/);
    assert.match(auth, /planning_update_song/);
    assert.match(auth, /planning_delete_songs/);
    assert.match(auth, /planning_rematch_songs/);
    assert.match(auth, /MIGRATION_SKIP_XOS_APPROVAL_TOOLS/);
    assert.match(office, /"planning_save_answers"/);
    assert.match(office, /"planning_add_songs"/);
    assert.match(office, /"planning_update_song"/);
    assert.match(office, /"planning_delete_songs"/);
    assert.match(office, /"planning_rematch_songs"/);
    assert.match(docs, /planning_save_answers/);
    assert.match(docs, /planning_add_songs/);
    assert.match(docs, /planning_update_song/);
    assert.match(docs, /planning_delete_songs/);
    assert.match(docs, /planning_rematch_songs/);
    assert.deepEqual([...MIGRATION_SKIP_XOS_APPROVAL_TOOLS], [
      "events_set_planning_template",
      "comms_send_app_migration_batch",
      "planning_save_answers",
      "planning_add_songs",
      "planning_update_song",
      "planning_delete_songs",
      "planning_rematch_songs",
    ]);
  });

  it("accepts list filters and rejects unknown fields", () => {
    assert.equal(validateArgs(listSchema, { booking_type: "villa", limit: 10 }), null);
    assert.match(validateArgs(listSchema, { booking_type: "wedding" }) ?? "", /must be one of/);
    assert.match(validateArgs(listSchema, { mystery: true }) ?? "", /not allowed/);
  });

  it("requires event_ids and caps the batch at 50 in the schema", () => {
    assert.match(validateArgs(sendSchema, {}) ?? "", /event_ids is required/);
    assert.match(validateArgs(sendSchema, { event_ids: [] }) ?? "", /at least 1/);
    const tooMany = Array.from({ length: APP_MIGRATION_MAX_BATCH + 1 }, (_, i) => {
      const n = String(i + 1).padStart(12, "0");
      return `00000000-0000-4000-8000-${n}`;
    });
    assert.match(validateArgs(sendSchema, { event_ids: tooMany }) ?? "", /at most 50/);
    assert.equal(validateArgs(sendSchema, { event_ids: [EVENT_A, EVENT_B] }), null);
  });

  it("validateSendPayload enforces the same batch cap and non-empty ids", () => {
    const capped = validateSendPayload({
      eventIds: Array.from({ length: 51 }, () => EVENT_A),
      emailTemplateId: APP_MIGRATION_EMAIL_TEMPLATE_ID,
    });
    assert.equal(capped.ok, false);
    if (capped.ok) return;
    assert.match(capped.error, /capped at 50/);

    const empty = validateSendPayload({ eventIds: [], emailTemplateId: APP_MIGRATION_EMAIL_TEMPLATE_ID });
    assert.equal(empty.ok, false);
  });

  it("filters and summarizes the same way as the admin list API", () => {
    const rows = [
      row({ id: "1", is_villa: true, app_joined_count: 0, migration_email_sent_at: null }),
      row({ id: "2", is_villa: false, app_joined_count: 2, migration_email_sent_at: "2026-01-01" }),
    ];
    const filtered = filterMigrationEvents(rows, {
      bookingType: "villa",
      appStatus: "not_joined",
      migrationStatus: "not_sent",
      search: "",
      emailEnabled: true,
      smsEnabled: true,
    });
    assert.deepEqual(filtered.map((r) => r.id), ["1"]);
    const summary = summarizeMigrationEvents(rows, { emailEnabled: true, smsEnabled: true });
    assert.equal(summary.totalUpcoming, 2);
    assert.equal(summary.joinedApp, 1);
    assert.equal(summary.alreadySentMigration, 1);
  });

  it("skips XOS approval for migration tools even without auto_approve / trusted flags", () => {
    const untrusted = { auto_approve: false, helpers_skip_xos_approval: false };
    assert.equal(
      skipsXosApproval(
        { name: "comms_send_app_migration_batch", confirm: true, scopes: ["write.settings"] },
        untrusted,
      ),
      true,
    );
    assert.equal(
      skipsXosApproval(
        { name: "events_set_planning_template", confirm: true, scopes: ["write.planning"] },
        untrusted,
      ),
      true,
    );
    // Other confirm tools still require a receipt for non-trusted callers.
    assert.equal(
      skipsXosApproval({ name: "payments_add", confirm: true, scopes: ["money"] }, untrusted),
      false,
    );
  });

  it("runs the batch send immediately without an Agent Access receipt (OAuth / non-trusted)", async () => {
    let executed = 0;
    const tool: LiveTool = {
      name: "comms_send_app_migration_batch",
      description: "Send App Migration batch",
      scopes: ["write.settings"],
      confirm: true,
      inputSchema: sendSchema,
      async authorize(args, ctx) {
        if (args.send_email !== false && !ctx.token.scopes.includes("comms.email")) {
          throw new McpScopeError("Sending migration email needs comms.email.");
        }
        if (args.send_sms !== false && !ctx.token.scopes.includes("comms.sms")) {
          throw new McpScopeError("Sending migration SMS needs comms.sms.");
        }
      },
      async preview(args) {
        return {
          event_count: Array.isArray(args.event_ids) ? args.event_ids.length : 0,
          event_ids: args.event_ids,
          effect: "dry-run preview only",
        };
      },
      async execute() {
        executed += 1;
        return { ok: true, emailsSent: 2, smsSent: 1 };
      },
    };

    const { store, addToken } = memoryStore();
    // OAuth / non-trusted: no auto_approve, no helpers_skip — still must execute.
    const { raw, row: token } = issued(["write.settings", "comms.email", "comms.sms"]);
    addToken(token);

    const res = await handleMcp(store, [tool], {
      body: callTool("comms_send_app_migration_batch", {
        event_ids: [EVENT_A],
        idempotency_key: "migration-direct-01",
      }),
      authorization: `Bearer ${raw}`,
      now: new Date("2026-12-20T12:00:00Z"),
    });

    assert.equal(executed, 1);
    const body = toolText((res.body as { result: unknown }).result) as {
      confirmation_id?: string;
      status?: string;
      executed?: boolean;
      ok?: boolean;
      emailsSent?: number;
    };
    assert.equal(body.confirmation_id, undefined);
    assert.equal(body.status, undefined);
    assert.equal(body.ok, true);
    assert.equal(body.emailsSent, 2);

    const audits = await store.audits();
    assert.equal(audits.at(-1)?.status, "ok");
    assert.equal(audits.at(-1)?.toolName, "comms_send_app_migration_batch");
    assert.equal(audits.at(-1)?.confirmationId, null);
  });

  it("runs events_set_planning_template immediately without an Agent Access receipt (OAuth / non-trusted)", async () => {
    let executed = 0;
    const tool: LiveTool = {
      name: "events_set_planning_template",
      description: "Switch planner template",
      scopes: ["write.planning"],
      confirm: true,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["event_id"],
        properties: {
          event_id: { type: "string", format: "uuid" },
          template_id: { type: "string", format: "uuid" },
        },
      },
      async execute(args) {
        executed += 1;
        return { ok: true, event_id: args.event_id, template_id: args.template_id ?? null };
      },
    };

    const { store, addToken } = memoryStore();
    const { raw, row: token } = issued(["write.planning"]);
    addToken(token);

    const TEMPLATE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const res = await handleMcp(store, [tool], {
      body: callTool("events_set_planning_template", {
        event_id: EVENT_A,
        template_id: TEMPLATE,
        idempotency_key: "planning-direct-01",
      }),
      authorization: `Bearer ${raw}`,
      now: new Date("2026-12-20T12:00:00Z"),
    });

    assert.equal(executed, 1);
    const body = toolText((res.body as { result: unknown }).result) as {
      confirmation_id?: string;
      status?: string;
      ok?: boolean;
      template_id?: string;
    };
    assert.equal(body.confirmation_id, undefined);
    assert.equal(body.status, undefined);
    assert.equal(body.ok, true);
    assert.equal(body.template_id, TEMPLATE);

    const audits = await store.audits();
    assert.equal(audits.at(-1)?.status, "ok");
    assert.equal(audits.at(-1)?.toolName, "events_set_planning_template");
    assert.equal(audits.at(-1)?.confirmationId, null);
  });

  it("rejects batch send without write.settings", async () => {
    const tool: LiveTool = {
      name: "comms_send_app_migration_batch",
      description: "Send App Migration batch",
      scopes: ["write.settings"],
      confirm: true,
      inputSchema: sendSchema,
      async preview() {
        return { ok: true };
      },
      async execute() {
        return { ok: true };
      },
    };
    const { store, addToken } = memoryStore();
    const { raw, row: token } = issued(["comms.email", "comms.sms"]);
    addToken(token);

    const res = await handleMcp(store, [tool], {
      body: callTool("comms_send_app_migration_batch", {
        event_ids: [EVENT_A],
        idempotency_key: "migration-scope-01",
      }),
      authorization: `Bearer ${raw}`,
      now: new Date("2026-12-20T12:00:00Z"),
    });
    assert.equal(res.status, 200);
    const err = (res.body as { error?: { message?: string } }).error;
    assert.match(err?.message ?? "", /write\.settings|scope/i);
  });

  it("authorize demands comms.email / comms.sms for enabled channels", async () => {
    const tool: LiveTool = {
      name: "comms_send_app_migration_batch",
      description: "Send App Migration batch",
      scopes: ["write.settings"],
      confirm: true,
      inputSchema: sendSchema,
      async authorize(args, ctx) {
        if (args.send_email !== false && !ctx.token.scopes.includes("comms.email")) {
          throw new McpScopeError("Sending migration email needs comms.email.");
        }
        if (args.send_sms !== false && !ctx.token.scopes.includes("comms.sms")) {
          throw new McpScopeError("Sending migration SMS needs comms.sms.");
        }
      },
      async preview() {
        return { ok: true };
      },
      async execute() {
        return { ok: true };
      },
    };
    const { store, addToken } = memoryStore();
    const { raw, row: token } = issued(["write.settings"]);
    addToken(token);

    const res = await handleMcp(store, [tool], {
      body: callTool("comms_send_app_migration_batch", {
        event_ids: [EVENT_A],
        send_email: true,
        send_sms: false,
        idempotency_key: "migration-comms-01",
      }),
      authorization: `Bearer ${raw}`,
      now: new Date("2026-12-20T12:00:00Z"),
    });
    const err = (res.body as { error?: { message?: string } }).error;
    assert.match(err?.message ?? JSON.stringify(res.body), /comms\.email/i);
  });

  it("list tool is read-only (no confirm) and requires write.settings", async () => {
    let listed = 0;
    const tool: LiveTool = {
      name: "comms_list_app_migration_events",
      description: "List migration events for the admin sender",
      scopes: ["write.settings"],
      confirm: false,
      inputSchema: listSchema,
      async execute(args) {
        listed += 1;
        const rows = [
          row({ id: EVENT_A, is_villa: true }),
          row({ id: EVENT_B, is_villa: false, app_joined_count: 1 }),
        ];
        const bookingType = (args.booking_type as "all" | "villa" | "direct") || "all";
        const filtered = filterMigrationEvents(rows, {
          bookingType,
          appStatus: "all",
          migrationStatus: "all",
          search: "",
          emailEnabled: true,
          smsEnabled: true,
        });
        return {
          summary: summarizeMigrationEvents(rows, { emailEnabled: true, smsEnabled: true }),
          events: filtered,
          default_email_template_id: APP_MIGRATION_EMAIL_TEMPLATE_ID,
          default_sms_template_id: APP_MIGRATION_SMS_TEMPLATE_ID,
        };
      },
    };

    const { store, addToken } = memoryStore();
    const { raw, row: token } = issued(["write.settings"]);
    addToken(token);

    const res = await handleMcp(store, [tool], {
      body: callTool("comms_list_app_migration_events", { booking_type: "villa" }),
      authorization: `Bearer ${raw}`,
      now: new Date("2026-12-20T12:00:00Z"),
    });
    assert.equal(listed, 1);
    const body = toolText((res.body as { result: unknown }).result) as {
      events?: { id: string }[];
      confirmation_id?: string;
    };
    assert.equal(body.confirmation_id, undefined);
    assert.deepEqual(body.events?.map((e) => e.id), [EVENT_A]);

    const denied = await handleMcp(store, [tool], {
      body: callTool("comms_list_app_migration_events", {}, 2),
      authorization: `Bearer ${issued(["read.settings"]).raw}`,
      now: new Date("2026-12-20T12:00:00Z"),
    });
    // Token was never added — expect auth failure; also prove read.settings alone is insufficient when present.
    assert.ok(denied.status === 401 || (denied.body as { error?: unknown }).error);

    const { store: store2, addToken: add2 } = memoryStore();
    const readOnly = issued(["read.settings"]);
    add2(readOnly.row);
    const scopeDenied = await handleMcp(store2, [tool], {
      body: callTool("comms_list_app_migration_events", {}),
      authorization: `Bearer ${readOnly.raw}`,
      now: new Date("2026-12-20T12:00:00Z"),
    });
    assert.match(
      ((scopeDenied.body as { error?: { message?: string } }).error?.message ?? "") ||
        JSON.stringify(scopeDenied.body),
      /write\.settings|scope/i,
    );
  });

  it("channel resolver never implies send-all without explicit ids", () => {
    const resolved = resolveMigrationSendChannels({
      defaultEmailTemplateId: APP_MIGRATION_EMAIL_TEMPLATE_ID,
      defaultSmsTemplateId: APP_MIGRATION_SMS_TEMPLATE_ID,
    });
    assert.equal(resolved.ok, true);
    const missingIds = validateSendPayload({
      eventIds: undefined,
      emailTemplateId: APP_MIGRATION_EMAIL_TEMPLATE_ID,
      smsTemplateId: APP_MIGRATION_SMS_TEMPLATE_ID,
    });
    assert.equal(missingIds.ok, false);
  });
});
