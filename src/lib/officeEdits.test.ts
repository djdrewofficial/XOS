import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  acceptEventUpload,
  categoryIsEmpty,
  deleteEventFileRow,
  deleteTimeOff,
  heldDeliveryPlan,
  planJobLaunch,
  releaseHeld,
  reminderRule,
  revokeAppInvite,
  saveAddonEquipmentDefaults,
  saveBlackout,
  saveCustomTag,
  saveDailyStatusAction,
  saveEmailSignature,
  saveEquipmentFlags,
  saveFileLabel,
  saveMileageSettings,
  savePackageCategory,
  saveReminderRule,
  saveTimeOff,
  markEventEquipment,
  saveDocumentOperation,
  saveEventNote,
  saveEventRecord,
  saveStaffLog,
  saveVenueRoom,
  setEventFileLabel,
  setTimeOffStatus,
} from "./officeParity.ts";
import {
  addContact,
  coerceMoney,
  onboardingEffects,
  addEventQuestion,
  addEventSection,
  addTemplateQuestion,
  addTemplateSection,
  deleteEventSection,
  helperVisibilityPatch,
  inviteEffect,
  removeContact,
  documentBlocks,
  helperButtonPatch,
  saveArticle,
  saveBackdrop,
  saveBriefingPref,
  saveDocumentBlocks,
  saveHelperButton,
  saveHelperVisibility,
  saveWeekdayPrices,
  saveTemplateSchedule,
  spotifyExistingConnection,
  templateSchedulePatch,
  updateEventQuestion,
  updateEventSection,
  updateTemplateQuestion,
  type EditorDb,
  type EditorQuery,
} from "./officeEdits.ts";

type Row = Record<string, unknown>;

function memoryDb(seed: Record<string, Row[]> = {}): { db: EditorDb; tables: Record<string, Row[]> } {
  const tables: Record<string, Row[]> = structuredClone(seed);
  const ensure = (table: string) => (tables[table] ??= []);

  function query(table: string, mode: "select" | "insert" | "update" | "delete", payload?: Row | Row[]): EditorQuery {
    const filters: { op: string; column: string; value: unknown }[] = [];
    let orderBy: { column: string; ascending: boolean } | null = null;
    let max: number | null = null;
    const match = (row: Row) => filters.every((filter) => {
      if (filter.op === "eq") return row[filter.column] === filter.value;
      if (filter.op === "gte") return Number(row[filter.column]) >= Number(filter.value);
      if (filter.op === "in") return (filter.value as unknown[]).includes(row[filter.column]);
      if (filter.op === "neq") return row[filter.column] !== filter.value;
      if (filter.op === "is") return (row[filter.column] ?? null) === filter.value;
      return true;
    });
    const run = (): { data: unknown; error: { message: string } | null } => {
      const rows = ensure(table);
      if (mode === "insert") {
        const incoming = Array.isArray(payload) ? payload : [payload as Row];
        const stored = incoming.map((item) => ({ id: item.id ?? crypto.randomUUID(), ...item }));
        rows.push(...stored);
        return { data: stored.length === 1 ? stored[0] : stored, error: null };
      }
      let found = rows.filter(match);
      if (orderBy) {
        found = [...found].sort((a, b) => {
          const delta = Number(a[orderBy!.column]) - Number(b[orderBy!.column]);
          return orderBy!.ascending ? delta : -delta;
        });
      }
      if (max != null) found = found.slice(0, max);
      if (mode === "update") {
        for (const item of found) Object.assign(item, payload);
        return { data: found, error: null };
      }
      if (mode === "delete") {
        tables[table] = rows.filter((item) => !found.includes(item));
        return { data: found, error: null };
      }
      return { data: found, error: null };
    };
    const api = {
      eq(column: string, value: unknown) { filters.push({ op: "eq", column, value }); return api; },
      in(column: string, value: unknown[]) { filters.push({ op: "in", column, value }); return api; },
      gte(column: string, value: unknown) { filters.push({ op: "gte", column, value }); return api; },
      neq(column: string, value: unknown) { filters.push({ op: "neq", column, value }); return api; },
      is(column: string, value: unknown) { filters.push({ op: "is", column, value }); return api; },
      order(column: string, opts?: { ascending?: boolean }) { orderBy = { column, ascending: opts?.ascending !== false }; return api; },
      limit(n: number) { max = n; return api; },
      select() { return api; },
      maybeSingle: async () => ({ data: (run().data as Row[])[0] ?? null, error: null }),
      single: async () => ({ data: run().data, error: null }),
      then(resolve: (value: { data: unknown; error: null }) => void, reject?: (err: unknown) => void) {
        try { resolve({ data: run().data, error: null }); } catch (err) { reject?.(err); }
      },
    };
    return api as EditorQuery;
  }

  return {
    tables,
    db: {
      from(table: string) {
        return {
          select: () => query(table, "select"),
          insert: (row: Row | Row[]) => query(table, "insert", row),
          update: (patch: Row) => query(table, "update", patch),
          delete: () => query(table, "delete"),
        };
      },
    },
  };
}

const TYPE = "11111111-1111-4111-8111-111111111111";
const STATUS = "22222222-2222-4222-8222-222222222222";

describe("helper visibility", () => {
  it("stores an empty list for all and rejects an empty only-list", () => {
    const all = helperVisibilityPatch({ mode_event_type: "all", mode_roles: "all", required_fields: ["event_date", "client_email"] });
    assert.deepEqual(all.visible_event_type_ids, []);
    assert.deepEqual(all.allowed_roles, []);
    assert.deepEqual(all.required_fields, ["event_date", "client_email"]);
    assert.throws(() => helperVisibilityPatch({ mode_event_type: "only", visible_event_type_ids: [] }), /at least one/);
    assert.throws(() => helperVisibilityPatch({ mode_roles: "only", allowed_roles: ["master_admin"] }), /Master Admin/);
  });

  it("writes the full visibility block", async () => {
    const { db, tables } = memoryDb({ booking_helpers: [{ id: "h1", visible_event_type_ids: ["old"] }] });
    const patch = await saveHelperVisibility(db, "h1", {
      mode_event_type: "only",
      visible_event_type_ids: [TYPE],
      hide_if_payment_made: true,
      auto_on_payment: true,
      on_payment_skip_hidden_financials: true,
      on_payment_skip_paypal_thanked: true,
    });
    assert.deepEqual(tables.booking_helpers[0].visible_event_type_ids, [TYPE]);
    assert.equal(tables.booking_helpers[0].hide_if_payment_made, true);
    assert.equal(patch.auto_on_payment, true);
    assert.equal(patch.on_payment_skip_hidden_financials, true);
    assert.equal(patch.on_payment_skip_paypal_thanked, true);
    assert.deepEqual(patch.allowed_roles, []);
  });
});

describe("template schedule", () => {
  it("uses the form defaults and selected-package mode", () => {
    const patch = templateSchedulePatch({
      schedule_enabled: true,
      schedule_days: 3,
      schedule_direction: "after",
      schedule_anchor: "booked_date",
      sched_package_ids: [TYPE],
      sched_send_to: ["primary_client", "venue"],
      sched_payments: "partial",
    });
    assert.equal(patch.schedule_direction, "after");
    assert.equal(patch.sched_packages_mode, "selected");
    assert.equal(patch.sched_payments, "partial");
    assert.equal(patch.schedule_send_time, "09:00");
    assert.equal(patch.employee_visibility, "admins_salespeople");
    assert.throws(() => templateSchedulePatch({ schedule_anchor: "birthday" }), /Schedule anchor/);
    assert.throws(() => templateSchedulePatch({ sched_send_to: ["everyone"] }), /Send to/);
    assert.throws(
      () => templateSchedulePatch({ sched_employee_mode: "excluded", sched_employee_ids: [] }),
      /Assigned DJ filter/,
    );
    const excluded = templateSchedulePatch({
      sched_employee_mode: "excluded",
      sched_employee_ids: [TYPE],
    });
    assert.equal(excluded.sched_employee_mode, "excluded");
    assert.deepEqual(excluded.sched_employee_ids, [TYPE]);
  });

  it("replaces the schedule columns and clears review flags", async () => {
    const { db, tables } = memoryDb({ email_templates: [{ id: "t1", schedule_days: 9, review_reasons: ["old"] }] });
    await saveTemplateSchedule(db, "t1", { schedule_enabled: true, schedule_days: 1, mode_status: "only", sched_status_ids: [STATUS] });
    assert.equal(tables.email_templates[0].schedule_days, 1);
    assert.deepEqual(tables.email_templates[0].sched_status_ids, [STATUS]);
    assert.deepEqual(tables.email_templates[0].review_reasons, []);
  });
});

describe("planner questions and event sections", () => {
  it("adds a template question only on that template and clears options for short text", async () => {
    const { db, tables } = memoryDb({
      planning_template_sections: [{ id: "s1", template_id: "tpl", sort_order: 0 }],
      planning_template_questions: [],
    });
    await addTemplateQuestion(db, "tpl", "s1", { prompt: "Song vibe", answer_type: "short", options: ["nope"] });
    assert.equal(tables.planning_template_questions[0].prompt, "Song vibe");
    assert.deepEqual(tables.planning_template_questions[0].options, []);
    assert.equal(tables.planning_template_questions[0].sort_order, 0);
    await assert.rejects(() => addTemplateQuestion(db, "other", "s1", { prompt: "x", answer_type: "short" }), /not on this planner template/);
    await assert.rejects(() => addTemplateQuestion(db, "tpl", "s1", { prompt: "Pick", answer_type: "select", options: [] }), /at least one option/);
  });

  it("does not wipe photo options when an update omits them", async () => {
    const { db, tables } = memoryDb({
      planning_template_sections: [{ id: "s1", template_id: "tpl" }],
      planning_template_questions: [{ id: "q1", template_section_id: "s1", answer_type: "image_select", options: [{ label: "Gold", image: "a" }], prompt: "Look" }],
    });
    await updateTemplateQuestion(db, "tpl", "q1", { prompt: "Look updated" });
    assert.equal(tables.planning_template_questions[0].prompt, "Look updated");
    assert.deepEqual(tables.planning_template_questions[0].options, [{ label: "Gold", image: "a" }]);
  });

  it("names a new template section the way the builder does", async () => {
    const { db, tables } = memoryDb({ planning_template_sections: [{ id: "s0", template_id: "tpl", sort_order: 2 }] });
    const created = await addTemplateSection(db, "tpl", { section_type: "headline" });
    assert.equal(created.title, "New Chapter");
    assert.equal(tables.planning_template_sections[1].songs_enabled, false);
    assert.equal(tables.planning_template_sections[1].sort_order, 3);
  });

  it("shifts later event sections and refuses a question on another event", async () => {
    const { db, tables } = memoryDb({
      planning_sections: [
        { id: "a", event_id: "e1", sort_order: 0 },
        { id: "b", event_id: "e1", sort_order: 1 },
      ],
      planning_questions: [],
    });
    const created = await addEventSection(db, "e1", { title: "Dinner", after_sort_order: 0 });
    assert.equal(created.sort_order, 1);
    assert.equal(tables.planning_sections.find((item) => item.id === "b")?.sort_order, 2);
    await updateEventSection(db, "e1", "a", { songs_enabled: false, song_limit: 4, is_playlist: true, module: "photobooth", client_notes: "  Hi  " });
    assert.equal(tables.planning_sections.find((item) => item.id === "a")?.song_limit, 4);
    assert.equal(tables.planning_sections.find((item) => item.id === "a")?.is_playlist, true);
    assert.equal(tables.planning_sections.find((item) => item.id === "a")?.module, "photobooth");
    assert.equal(tables.planning_sections.find((item) => item.id === "a")?.client_notes, "Hi");
    await addEventQuestion(db, "e1", "a", { prompt: "Entrée", answer_type: "select", options: ["Fish", "Chicken"] });
    assert.equal(tables.planning_questions[0].event_id, "e1");
    await assert.rejects(() => updateEventQuestion(db, "e2", tables.planning_questions[0].id as string, { prompt: "Nope" }), /not on this event/);
    await deleteEventSection(db, "e1", "b");
    assert.equal(tables.planning_sections.some((item) => item.id === "b"), false);
    await assert.rejects(() => deleteEventSection(db, "e1", "missing"), /not on this event/);
  });
});

describe("venue and vendor contacts", () => {
  it("requires a name and deletes only the parent row", async () => {
    const { db, tables } = memoryDb({
      venue_contacts: [{ id: "c1", venue_id: "v1", name: "Alex" }, { id: "c2", venue_id: "v2", name: "Blair" }],
      vendor_contacts: [],
    });
    await assert.rejects(() => addContact(db, "venue_contacts", "venue_id", "v1", { name: "  " }), /name/);
    await addContact(db, "vendor_contacts", "vendor_id", "ven", { name: "Sam", email: "sam@example.com", phone: "305" });
    assert.equal(tables.vendor_contacts[0].email, "sam@example.com");
    await assert.rejects(() => removeContact(db, "venue_contacts", "venue_id", "v1", "c2"), /not on this record/);
    await removeContact(db, "venue_contacts", "venue_id", "v1", "c1");
    assert.equal(tables.venue_contacts.length, 1);
    assert.equal(tables.venue_contacts[0].id, "c2");
  });
});

describe("remaining editors", () => {
  it("saves weekday prices, helper buttons, document blocks, backdrops, briefings, and articles", async () => {
    const { db, tables } = memoryDb({
      packages: [{ id: "p1" }],
      booking_helpers: [{ id: "h1" }],
      document_templates: [{ id: "d1" }],
      photobooth_backdrops: [],
      staff_briefing_prefs: [{ employee_id: "e1", enabled: false }],
      kb_articles: [],
    });
    await saveWeekdayPrices(db, "p1", { weekday_0: "100", weekday_5: 250, weekday_1: "" });
    assert.deepEqual(tables.packages[0].weekday_prices, { "0": 100, "5": 250 });
    await saveHelperButton(db, "h1", { button_text: "Book", button_bg: "#112233", button_fg: "#abcdef", button_font_size: 18, button_font_weight: 700 });
    assert.equal(tables.booking_helpers[0].button_font_weight, 700);
    const blockId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    await saveDocumentBlocks(db, "d1", [{ id: blockId, type: "section", title: "Terms", html: "<p>Hi</p>" }, { type: "fee_table" }]);
    assert.equal((tables.document_templates[0].blocks as { type: string }[])[1].type, "fee_table");
    await saveBackdrop(db, null, { name: "Gold", category: "Wedding" });
    assert.equal(tables.photobooth_backdrops[0].name, "Gold");
    await saveBriefingPref(db, "e1", { enabled: true, frequency: "weekdays" });
    assert.equal(tables.staff_briefing_prefs[0].frequency, "weekdays");
    await saveArticle(db, null, { title: "Payments", content: "How to record one." });
    assert.equal(tables.kb_articles[0].title, "Payments");
    assert.throws(() => helperButtonPatch({ button_text: "X", button_bg: "red", button_fg: "#000000" }), /#RRGGBB/);
    assert.throws(() => documentBlocks([{ type: "video" }]), /unknown type/);
  });
});

describe("onboarding money normalization", () => {
  it("treats a numeric string wage as payroll and a new venue as a venue write", () => {
    const effect = onboardingEffects({
      staff: [{ flat_wage: "150" }],
      newVenue: { name: "Hall" },
      packagePriceOverride: "2450",
    });
    assert.equal(effect.staff[0].flat_wage, 150);
    assert.ok(effect.scopes.includes("money.payroll"));
    assert.ok(effect.scopes.includes("write.venues"));
    assert.ok(effect.scopes.includes("money"));
    assert.throws(() => coerceMoney("nope", "Wage"), /number/);
  });
});

describe("invite effect", () => {
  it("freezes the address and hides the set-password link", () => {
    const effect = inviteEffect({ email: "Ada@Example.com", templateBody: "Go <set_password_link> now" });
    assert.equal(effect.to, "ada@example.com");
    assert.equal(effect.body.includes("set_password_link"), false);
    assert.match(effect.body, /\[one-time-link:set-password\]/);
  });
});

describe("office parity handlers", () => {
  it("rejects a bad upload, a used category, a held-queue escape, and an ignored database error", async () => {
    const eventId = "11111111-1111-4111-8111-111111111111";
    const fileId = "22222222-2222-4222-8222-222222222222";
    const employeeId = "33333333-3333-4333-8333-333333333333";
    const { db, tables } = memoryDb({
      event_files: [{ id: fileId, event_id: eventId, path: `${eventId}/file.pdf` }],
      documents: [{ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", signed_at: null }],
      events: [{ id: "99999999-9999-4999-8999-999999999999", custom_fields: {} }],
      event_staff: [{ id: fileId, event_id: "99999999-9999-4999-8999-999999999999" }],
      event_equipment: [{ id: fileId, event_id: "99999999-9999-4999-8999-999999999999" }],
      packages: [{ id: "88888888-8888-4888-8888-888888888888", category_id: "77777777-7777-4777-8777-777777777777" }],
      event_app_invites: [{ id: "44444444-4444-4444-8444-444444444444", event_id: eventId, status: "pending" }],
    });
    const upload = acceptEventUpload({ eventId, filename: "timeline.pdf", contentType: "application/pdf", contentBase64: Buffer.from("%PDF-1.4").toString("base64") });
    assert.equal(upload.bytes?.subarray(0, 5).toString(), "%PDF-");
    assert.throws(() => acceptEventUpload({ eventId, filename: "x.png", contentType: "image/png", contentBase64: Buffer.from("<script>alert(1)</script>").toString("base64") }), /do not match/);
    assert.equal(upload.path.startsWith(`${eventId}/`), true);
    assert.throws(() => acceptEventUpload({ eventId, filename: "x.html", contentType: "text/html", contentBase64: "YQ==" }), /not allowed/);
    assert.throws(() => acceptEventUpload({ eventId, filename: "x.pdf", contentType: "application/pdf", stagedPath: "https://evil.example/x.pdf" }), /already live/);
    await setEventFileLabel(db, eventId, fileId, null);
    assert.equal(tables.event_files[0].label_id, null);
    const removed = await deleteEventFileRow(db, eventId, fileId);
    assert.equal(removed.path, `${eventId}/file.pdf`);
    await saveTimeOff(db, employeeId, { startDate: "2026-12-01", status: "pending" });
    const timeOffId = tables.employee_time_off[0].id as string;
    await setTimeOffStatus(db, employeeId, timeOffId, "approved");
    await deleteTimeOff(db, employeeId, timeOffId);
    assert.equal(tables.employee_time_off.length, 0);
    await savePackageCategory(db, { name: "Wedding" });
    await assert.rejects(() => categoryIsEmpty(db, "packages", "category_id", "77777777-7777-4777-8777-777777777777"), /still in use/);
    const addonId = "55555555-5555-4555-8555-555555555555";
    const itemId = "66666666-6666-4666-8666-666666666666";
    await saveAddonEquipmentDefaults(db, addonId, [{ itemId, quantity: 2 }]);
    assert.equal(tables.addon_equipment_defaults[0].quantity, 2);
    await saveVenueRoom(db, eventId, "Ballroom");
    assert.equal(reminderRule({ when: "before", days: 3, sendEmail: true }).offset_days, -3);
    await saveReminderRule(db, null, { when: "on", sendSms: true });
    await saveCustomTag(db, { tagKey: "Song List", label: "Songs" });
    assert.equal(tables.merge_tags[0].tag_key, "song_list");
    await saveMileageSettings(db, { enabled: true, rate: 0.7, roundTrip: true });
    await saveDailyStatusAction(db, { fromStatusId: eventId, toStatusId: employeeId, trigger: "event_date_passed" });
    await saveEmailSignature(db, "<p>Thanks</p>");
    await saveBlackout(db, { day: "2026-12-25", label: "Christmas" });
    await saveEquipmentFlags(db, eventId, fileId, { packed: true, notes: "in the van" });
    await saveFileLabel(db, { name: "Timeline" });
    assert.equal(tables.merge_tags.some((row) => row.tag_key === "document_timeline"), true);
    await revokeAppInvite(db, eventId, "44444444-4444-4444-8444-444444444444");
    assert.equal(tables.event_app_invites[0].status, "revoked");
    assert.equal(planJobLaunch("morning_briefing").sends, true);
    const plan = heldDeliveryPlan([{ id: "m1", channel: "email", to: "a@b.co", body: "Hello", status: "held" }]);
    assert.equal(plan.pending, true);
    assert.deepEqual(releaseHeld(plan, [{ id: "m1", body: "Hello", status: "held" }]).nextStatus, "sending");
    const eventId2 = "99999999-9999-4999-8999-999999999999";
    await saveEventRecord(db, eventId2, "details", { name: "Wedding", event_date: "2026-12-01", guest_count: 100 });
    assert.equal(tables.events.find((row) => row.id === eventId2)?.name, "Wedding");
    await saveEventNote(db, eventId2, { kind: "logistics", body: "Load in at the side door" });
    assert.equal(tables.event_notes[0].kind, "logistics");
    await saveDocumentOperation(db, { action: "delete", documentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" });
    await markEventEquipment(db, eventId2, fileId, "checked_out_at");
    await saveStaffLog(db, eventId2, fileId, { action: "portal", portalVisible: true });
    assert.equal(tables.event_staff[0].portal_visible, true);
    assert.throws(() => heldDeliveryPlan([{ id: "m1", channel: "email", to: "a@b.co", body: "Hello", status: "queued" }]), /outside the approval hold/);
    const broken = { ...db, from: () => ({ select: () => ({ eq: () => ({ then: (ok: (v: unknown) => void) => ok({ data: null, error: { message: "boom" } }) }) }), insert: () => ({ then: (ok: (v: unknown) => void) => ok({ data: null, error: { message: "boom" } }) }), update: () => ({ eq: () => ({ then: (ok: (v: unknown) => void) => ok({ data: null, error: { message: "boom" } }) }) }), delete: () => ({ eq: () => ({ then: (ok: (v: unknown) => void) => ok({ data: null, error: { message: "boom" } }) }) }) }) };
    await assert.rejects(() => saveMileageSettings(broken as unknown as EditorDb, { rate: 1 }), /boom/);
  });
});

describe("saveStaffLog pay type and hourly override", () => {
  const eventId = "99999999-9999-4999-8999-999999999999";
  const staffId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

  it("writes pay_type and hourly_rate_override and echoes before values", async () => {
    const { db, tables } = memoryDb({
      event_staff: [
        {
          id: staffId,
          event_id: eventId,
          pay_type: "flat",
          flat_wage: 200,
          hourly_rate_override: null,
          timesheet_status: "open",
        },
      ],
    });
    const result = await saveStaffLog(db, eventId, staffId, {
      action: "details",
      payType: "hourly",
      hourlyRateOverride: 35,
    });
    assert.equal(tables.event_staff[0].pay_type, "hourly");
    assert.equal(tables.event_staff[0].hourly_rate_override, 35);
    assert.equal(tables.event_staff[0].flat_wage, 200);
    assert.equal(result.pay_type, "hourly");
    assert.equal(result.hourly_rate_override, 35);
    assert.deepEqual(result.before, { pay_type: "flat", hourly_rate_override: null });
  });

  it("clears hourly_rate_override when null is passed", async () => {
    const { db, tables } = memoryDb({
      event_staff: [
        {
          id: staffId,
          event_id: eventId,
          pay_type: "hourly",
          hourly_rate_override: 40,
          timesheet_status: "open",
        },
      ],
    });
    const result = await saveStaffLog(db, eventId, staffId, {
      action: "details",
      hourlyRateOverride: null,
    });
    assert.equal(tables.event_staff[0].hourly_rate_override, null);
    assert.equal(result.hourly_rate_override, null);
    assert.equal((result.before as { hourly_rate_override: number }).hourly_rate_override, 40);
  });

  it("refuses pay edits on locked, approved, or paid timesheets", async () => {
    for (const status of ["locked", "approved", "paid"] as const) {
      const { db } = memoryDb({
        event_staff: [
          {
            id: staffId,
            event_id: eventId,
            pay_type: "hourly",
            hourly_rate_override: 25,
            timesheet_status: status,
          },
        ],
      });
      await assert.rejects(
        () => saveStaffLog(db, eventId, staffId, { action: "details", payType: "flat" }),
        new RegExp(status),
      );
    }
  });

  it("still allows role edits without touching pay on a locked timesheet", async () => {
    const { db, tables } = memoryDb({
      event_staff: [
        {
          id: staffId,
          event_id: eventId,
          role: "DJ",
          pay_type: "hourly",
          timesheet_status: "locked",
        },
      ],
    });
    const result = await saveStaffLog(db, eventId, staffId, { action: "details", role: "MC" });
    assert.equal(tables.event_staff[0].role, "MC");
    assert.equal(result.role, "MC");
    assert.equal(result.before, undefined);
  });
});

describe("spotify without a new login", () => {
  it("uses a stored connection and refuses to start one", () => {
    assert.deepEqual(spotifyExistingConnection({ connected: false }), { ok: false, reason: "needs_connect" });
    assert.deepEqual(spotifyExistingConnection({ connected: true, canWrite: false }), { ok: false, reason: "needs_reconnect" });
    assert.deepEqual(spotifyExistingConnection({ connected: true, canWrite: true }), { ok: true });
  });
});
