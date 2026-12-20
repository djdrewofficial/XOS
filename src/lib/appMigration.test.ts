import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  APP_MIGRATION_EMAIL_TEMPLATE_ID,
  APP_MIGRATION_EMAIL_TEMPLATE_NAME,
  APP_MIGRATION_MAX_BATCH,
  APP_MIGRATION_SMS_TEMPLATE_ID,
  APP_MIGRATION_SMS_TEMPLATE_NAME,
  addDaysYmd,
  clientDisplayName,
  decideChannelSend,
  eventWithinNext14Days,
  filterMigrationEvents,
  hasViboLink,
  isVillaEvent,
  limitMigrationEvents,
  migrationSmsPurpose,
  resolveDatePreset,
  resolveMigrationSendChannels,
  smsTemplateFingerprint,
  summarizeMigrationEvents,
  validateSendPayload,
  type MigrationEventRow,
} from "./appMigrationLogic.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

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

describe("app migration date presets", () => {
  it("adds calendar days on YMD strings", () => {
    assert.equal(addDaysYmd("2026-12-20", 14), "2027-01-03");
    assert.equal(addDaysYmd("2027-01-31", 1), "2027-02-01");
  });

  it("resolves All Upcoming and Next 14 Days from today", () => {
    const all = resolveDatePreset("all", "2026-12-20");
    assert.deepEqual(all, { from: "2026-12-20", to: null, warnNext14: false });

    const next = resolveDatePreset("next14", "2026-12-20");
    assert.equal(next.from, "2026-12-20");
    assert.equal(next.to, "2027-01-03");
    assert.equal(next.warnNext14, true);
  });

  it("maps Batch 1/2/3 to Jan-Mar / Apr-Jun / Jul+ for Dec (next season)", () => {
    const b1 = resolveDatePreset("batch1", "2026-12-20");
    assert.equal(b1.from, "2027-01-01");
    assert.equal(b1.to, "2027-03-31");

    const b2 = resolveDatePreset("batch2", "2026-12-20");
    assert.equal(b2.from, "2027-04-01");
    assert.equal(b2.to, "2027-06-30");

    const b3 = resolveDatePreset("batch3", "2026-12-20");
    assert.equal(b3.from, "2027-07-01");
    assert.equal(b3.to, null);
  });

  it("clamps Batch 1 to today when already inside Jan-Mar", () => {
    const b1 = resolveDatePreset("batch1", "2027-02-10");
    assert.equal(b1.from, "2027-02-10");
    assert.equal(b1.to, "2027-03-31");
  });

  it("keeps Batch 3 on the current year before July", () => {
    const b3 = resolveDatePreset("batch3", "2027-03-01");
    assert.equal(b3.from, "2027-07-01");
    assert.equal(b3.to, null);
  });

  it("detects events inside the next 14 days", () => {
    assert.equal(eventWithinNext14Days("2026-12-25", "2026-12-20"), true);
    assert.equal(eventWithinNext14Days("2027-01-10", "2026-12-20"), false);
    assert.equal(eventWithinNext14Days(null, "2026-12-20"), false);
  });
});

describe("app migration classifiers", () => {
  it("flags Villa Toscana / Booked EV as villa", () => {
    assert.equal(isVillaEvent("Booked EV", "Anywhere"), true);
    assert.equal(isVillaEvent("Booked", "Villa Toscana Miami"), true);
    assert.equal(isVillaEvent("Booked", "The Barn"), false);
  });

  it("detects a non-empty vibo_link custom field without exposing the URL", () => {
    assert.equal(hasViboLink({ vibo_link: "https://vibo.example/x" }), true);
    assert.equal(hasViboLink({ vibo_link: "  " }), false);
    assert.equal(hasViboLink({}), false);
    assert.equal(hasViboLink(null), false);
  });

  it("builds client display names", () => {
    assert.equal(clientDisplayName({ first_name: "Jordan", last_name: "Lee" }), "Jordan Lee");
    assert.equal(clientDisplayName({ first_name: "Jordan", last_name: "" }), "Jordan");
    assert.equal(clientDisplayName(null), null);
  });

  it("fingerprints the migration SMS body", () => {
    const fp = smsTemplateFingerprint(
      "Hi &lt;first_name&gt;, we moved your planning from Vibo to our new Xpress DJs App. Open: &lt;app_host_link&gt;",
    );
    assert.equal(fp, "moved your planning from Vibo to our new Xpress DJs App");
    assert.equal(smsTemplateFingerprint(""), null);
  });

  it("builds sms_log purpose tags from template ids", () => {
    assert.equal(
      migrationSmsPurpose(APP_MIGRATION_SMS_TEMPLATE_ID),
      `app_migration:${APP_MIGRATION_SMS_TEMPLATE_ID}`,
    );
  });
});

describe("app migration send validation + skip logic", () => {
  it("rejects empty batches and oversize batches", () => {
    const empty = validateSendPayload({ eventIds: [] });
    assert.equal(empty.ok, false);
    if (!empty.ok) assert.match(empty.error, /at least one/i);

    const ids = Array.from({ length: APP_MIGRATION_MAX_BATCH + 1 }, (_, i) => `id-${i}`);
    const big = validateSendPayload({ eventIds: ids, emailTemplateId: "e1" });
    assert.equal(big.ok, false);
    if (!big.ok) {
      assert.match(big.error, new RegExp(String(APP_MIGRATION_MAX_BATCH)));
      assert.equal(big.status, 400);
    }
  });

  it("requires an email or SMS template id", () => {
    const noTpl = validateSendPayload({ eventIds: ["a"], emailTemplateId: null, smsTemplateId: null });
    assert.equal(noTpl.ok, false);
    if (!noTpl.ok) assert.match(noTpl.error, /email template|SMS template/i);
  });

  it("accepts a valid capped batch", () => {
    const ok = validateSendPayload({
      eventIds: ["a", "b"],
      emailTemplateId: APP_MIGRATION_EMAIL_TEMPLATE_ID,
    });
    assert.equal(ok.ok, true);
    if (ok.ok) assert.deepEqual(ok.eventIds, ["a", "b"]);
  });

  it("skips already-sent and missing contact channels", () => {
    assert.deepEqual(
      decideChannelSend({
        enabled: true,
        alreadySentAt: "2026-12-01T00:00:00Z",
        skipAlreadySent: true,
        hasContact: true,
        missingContactReason: "No email",
      }),
      { action: "skip", reason: "Already sent this template." },
    );
    assert.deepEqual(
      decideChannelSend({
        enabled: true,
        alreadySentAt: null,
        skipAlreadySent: true,
        hasContact: false,
        missingContactReason: "No client email on file.",
      }),
      { action: "skip", reason: "No client email on file." },
    );
    assert.deepEqual(
      decideChannelSend({
        enabled: false,
        alreadySentAt: null,
        skipAlreadySent: true,
        hasContact: true,
        missingContactReason: "x",
      }),
      { action: "none" },
    );
    assert.equal(
      decideChannelSend({
        enabled: true,
        alreadySentAt: null,
        skipAlreadySent: true,
        hasContact: true,
        missingContactReason: "x",
      }).action,
      "send",
    );
  });
});

describe("app migration filters + summary", () => {
  const rows = [
    row({ id: "1", is_villa: true, app_joined_count: 0, migration_email_sent_at: null, has_xos_planning: false }),
    row({
      id: "2",
      is_villa: false,
      app_joined_count: 2,
      migration_email_sent_at: "2026-12-01T00:00:00Z",
      has_xos_planning: true,
      client_name: "Alex Kim",
      name: "Kim Party",
    }),
    row({ id: "3", is_villa: false, app_joined_count: 0, migration_sms_sent_at: "2026-12-02T00:00:00Z", has_xos_planning: false }),
  ];

  it("filters by booking type, app status, migration status, and search", () => {
    const villa = filterMigrationEvents(rows, {
      bookingType: "villa",
      appStatus: "all",
      migrationStatus: "all",
      search: "",
      emailEnabled: true,
      smsEnabled: true,
    });
    assert.equal(villa.length, 1);
    assert.equal(villa[0].id, "1");

    const notJoined = filterMigrationEvents(rows, {
      bookingType: "all",
      appStatus: "not_joined",
      migrationStatus: "all",
      search: "",
      emailEnabled: true,
      smsEnabled: true,
    });
    assert.deepEqual(notJoined.map((r) => r.id).sort(), ["1", "3"]);

    const notSent = filterMigrationEvents(rows, {
      bookingType: "all",
      appStatus: "all",
      migrationStatus: "not_sent",
      search: "",
      emailEnabled: true,
      smsEnabled: false,
    });
    assert.deepEqual(notSent.map((r) => r.id).sort(), ["1", "3"]);

    const search = filterMigrationEvents(rows, {
      bookingType: "all",
      appStatus: "all",
      migrationStatus: "all",
      search: "alex",
      emailEnabled: true,
      smsEnabled: true,
    });
    assert.equal(search.length, 1);
    assert.equal(search[0].id, "2");
  });

  it("summarizes upcoming counts", () => {
    const summary = summarizeMigrationEvents(rows, { emailEnabled: true, smsEnabled: true });
    assert.equal(summary.totalUpcoming, 3);
    assert.equal(summary.joinedApp, 1);
    assert.equal(summary.notJoinedYet, 2);
    assert.equal(summary.alreadySentMigration, 2);
    assert.equal(summary.missingPlanningInXos, 2);
  });
});

describe("wiring: app migration admin surfaces", () => {
  it("ships stable default template names and ids", () => {
    assert.equal(APP_MIGRATION_EMAIL_TEMPLATE_NAME, "App Migration - Switch from Vibo");
    assert.equal(APP_MIGRATION_SMS_TEMPLATE_NAME, "App Migration - Switch from Vibo (SMS)");
    assert.match(APP_MIGRATION_EMAIL_TEMPLATE_ID, /^[0-9a-f-]{36}$/);
    assert.match(APP_MIGRATION_SMS_TEMPLATE_ID, /^[0-9a-f-]{36}$/);
    assert.equal(APP_MIGRATION_MAX_BATCH, 50);
  });

  it("gates API routes with settings edit and reuses sendTemplateEmail for email", () => {
    const eventsRoute = read("src/app/api/app-migration/events/route.ts");
    const sendRoute = read("src/app/api/app-migration/send/route.ts");
    const lib = read("src/lib/appMigration.ts");
    const page = read("src/app/(app)/app-migration/page.tsx");
    const sidebar = read("src/components/Sidebar.tsx");
    const perms = read("src/lib/permissions.ts");

    assert.match(eventsRoute, /requireApiModule\("settings", "edit"/);
    assert.match(eventsRoute, /loadMigrationEventsPayload/);
    assert.match(sendRoute, /requireApiModule\("settings", "edit"/);
    assert.match(sendRoute, /prepareMigrationSend/);
    assert.match(sendRoute, /sendMigrationBatch/);
    assert.match(lib, /sendTemplateEmail/);
    assert.match(lib, /ensureJoinLinks/);
    assert.match(lib, /processSmsOutbox/);
    assert.match(lib, /loadMigrationEventsPayload/);
    assert.match(lib, /prepareMigrationSend/);
    assert.match(page, /requireModule\("settings", "edit"/);
    assert.match(sidebar, /\/app-migration/);
    assert.match(perms, /\/app-migration/);
  });

  it("exposes list + confirm batch tools on the MCP connector", () => {
    const office = read("src/lib/mcp/tools/office.ts");
    const listBlock = office.slice(
      office.indexOf('name: "comms_list_app_migration_events"'),
      office.indexOf('name: "comms_send_app_migration_batch"'),
    );
    const sendBlock = office.slice(
      office.indexOf('name: "comms_send_app_migration_batch"'),
      office.indexOf('name: "comms_send_email_template"'),
    );
    assert.match(listBlock, /write\.settings/);
    assert.match(listBlock, /confirm:\s*false/);
    assert.match(listBlock, /loadMigrationEventsPayload/);
    assert.match(sendBlock, /write\.settings/);
    assert.match(sendBlock, /confirm:\s*true/);
    assert.match(sendBlock, /comms\.email/);
    assert.match(sendBlock, /comms\.sms/);
    assert.match(sendBlock, /prepareMigrationSend/);
    assert.match(sendBlock, /sendMigrationBatch/);
    assert.match(sendBlock, /event_ids/);
    assert.doesNotMatch(sendBlock, /allEvents|send to all/i);
  });
});

describe("app migration channel resolution", () => {
  const defaults = {
    defaultEmailTemplateId: APP_MIGRATION_EMAIL_TEMPLATE_ID,
    defaultSmsTemplateId: APP_MIGRATION_SMS_TEMPLATE_ID,
  };

  it("defaults both channels to the migration templates", () => {
    const resolved = resolveMigrationSendChannels(defaults);
    assert.equal(resolved.ok, true);
    if (!resolved.ok) return;
    assert.equal(resolved.sendEmail, true);
    assert.equal(resolved.sendSms, true);
    assert.equal(resolved.emailTemplateId, APP_MIGRATION_EMAIL_TEMPLATE_ID);
    assert.equal(resolved.smsTemplateId, APP_MIGRATION_SMS_TEMPLATE_ID);
  });

  it("disables a channel when sendEmail/sendSms is false", () => {
    const emailOnly = resolveMigrationSendChannels({ ...defaults, sendSms: false });
    assert.equal(emailOnly.ok, true);
    if (!emailOnly.ok) return;
    assert.equal(emailOnly.smsTemplateId, null);
    assert.equal(emailOnly.emailTemplateId, APP_MIGRATION_EMAIL_TEMPLATE_ID);

    const neither = resolveMigrationSendChannels({ ...defaults, sendEmail: false, sendSms: false });
    assert.equal(neither.ok, false);
  });

  it("rejects when a channel is on but no template exists", () => {
    const missing = resolveMigrationSendChannels({
      sendEmail: true,
      sendSms: false,
      defaultEmailTemplateId: null,
    });
    assert.equal(missing.ok, false);
  });

  it("limits filtered rows", () => {
    const rows = [1, 2, 3, 4, 5];
    assert.deepEqual(limitMigrationEvents(rows, 2), [1, 2]);
    assert.deepEqual(limitMigrationEvents(rows, null), rows);
  });
});
