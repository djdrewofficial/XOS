import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  applyDjMergeTags,
  applyManualNotifPrefs,
  appNotifTargetDate,
  decideAppNotifScreenAccess,
  deepLinkForMessage,
  deepLinkForScreen,
  deepLinkForTab,
  dedupeKeyFor,
  eventMatchesDateStatusFilter,
  filterEventsForManualAudience,
  allowedOriginsForScreen,
  originsFromHtml,
  parseScreenDeepLink,
  pickPrimaryDjRow,
  recipientsFromAuthUsers,
  recipientsFromEventMembers,
  recipientsFromTokenHolders,
  renderManualTextWithoutEvent,
  resolveManualAudienceFromFacts,
  shouldSendAppNotifications,
  stripUnresolvedMergeTags,
} from "@/lib/appNotificationsLogic";
import { CLIENT_APP_SCHEME, CLIENT_WEBVIEW_BASE_ORIGIN } from "@/lib/clientApp";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("appNotificationsLogic", () => {
  it("computes schedule target dates before and after the anchor", () => {
    assert.equal(appNotifTargetDate({ anchorDate: "2026-06-20", days: 7, direction: "before" }), "2026-06-13");
    assert.equal(appNotifTargetDate({ anchorDate: "2026-06-20", days: 3, direction: "after" }), "2026-06-23");
    assert.equal(appNotifTargetDate({ anchorDate: null, days: 1, direction: "before" }), null);
  });

  it("skips archived, cancelled, lost-sale, and demo (unless allowed)", () => {
    assert.equal(shouldSendAppNotifications({ archived_at: "2026-01-01" }).ok, false);
    assert.equal(shouldSendAppNotifications({ status_name: "Cancelled" }).ok, false);
    assert.equal(shouldSendAppNotifications({ is_lost_sale_group: true }).ok, false);
    assert.equal(shouldSendAppNotifications({ demo_mode: true }).ok, false);
    assert.equal(shouldSendAppNotifications({ demo_mode: true, allow_demo_mode: true }).ok, true);
    assert.equal(shouldSendAppNotifications({ status_name: "Booked" }).ok, true);
  });

  it("builds deep links with the couple-app scheme", () => {
    assert.equal(deepLinkForMessage("abc"), `${CLIENT_APP_SCHEME}://message/abc`);
    assert.equal(deepLinkForScreen("scr"), `${CLIENT_APP_SCHEME}://screen/scr`);
    assert.equal(deepLinkForTab("planning"), `${CLIENT_APP_SCHEME}://tab/planning`);
  });

  it("encodes context id on screen deep links for build 34 and parses them back", () => {
    const screenId = "2c13e531-fe4f-4a38-a6fd-fc43a869572b";
    const messageId = "9fdbd114-33e2-4ec5-b5ce-9d760686af68";
    const link = deepLinkForScreen(screenId, messageId);
    assert.equal(link, `${CLIENT_APP_SCHEME}://screen/${screenId}?eventId=${messageId}`);
    assert.deepEqual(parseScreenDeepLink(link), { screenId, contextId: messageId });
    assert.deepEqual(parseScreenDeepLink(deepLinkForScreen(screenId)), { screenId, contextId: null });
    assert.equal(parseScreenDeepLink("https://example.com/nope"), null);
  });

  it("resolves DJ merge tags and strips embed unless allowed", () => {
    const dj = { name: "DJ Drew", bookingUrl: "https://book.example/drew", bookingEmbedHtml: "<iframe src='https://hl.example/w'></iframe>" };
    assert.equal(applyDjMergeTags("Hi <dj_name> — <dj_booking_url>", dj), "Hi DJ Drew — https://book.example/drew");
    assert.equal(applyDjMergeTags("x <dj_booking_embed> y", dj, { allowEmbed: false }), "x  y");
    assert.match(applyDjMergeTags("x <dj_booking_embed> y", dj, { allowEmbed: true }), /iframe/);
    assert.equal(applyDjMergeTags("x &lt;dj_name&gt; y", dj), "x DJ Drew y");
  });

  it("picks primary DJ with DJ-role first", () => {
    const pick = pickPrimaryDjRow([
      { role: "Assistant", stageName: "Alex", firstName: "Alex" },
      { role: "DJ", stageName: "Drew", firstName: "Drew" },
      { role: "DJ", stageName: "Zoe", firstName: "Zoe" },
    ]);
    assert.equal(pick?.stageName, "Drew");
  });

  it("extracts origins from embed HTML for WebView allowlisting", () => {
    const html = `<iframe src="https://api.leadconnectorhq.com/widget/book"></iframe><script src="https://cdn.example.com/x.js"></script>`;
    const origins = originsFromHtml(html);
    assert.ok(origins.includes("https://api.leadconnectorhq.com"));
    assert.ok(origins.includes("https://cdn.example.com"));
  });

  it("always allowlists the couple-app WebView base origin (build 34 Safari fix)", () => {
    assert.deepEqual(allowedOriginsForScreen(null), [CLIENT_WEBVIEW_BASE_ORIGIN]);
    assert.deepEqual(allowedOriginsForScreen(""), [CLIENT_WEBVIEW_BASE_ORIGIN]);
    const withEmbed = allowedOriginsForScreen(
      `<iframe src="https://api.leadconnectorhq.com/widget/book"></iframe>`,
    );
    assert.ok(withEmbed.includes(CLIENT_WEBVIEW_BASE_ORIGIN));
    assert.ok(withEmbed.includes("https://api.leadconnectorhq.com"));
    assert.equal(CLIENT_WEBVIEW_BASE_ORIGIN, "https://xos.xpressdjs.com");
  });

  it("builds stable dedupe keys", () => {
    assert.equal(dedupeKeyFor("t1", "e1", "2026-06-13", "u1"), "t1:e1:2026-06-13:u1");
  });

  it("strips unresolved merge tags without eating HTML", () => {
    assert.equal(stripUnresolvedMergeTags("Hi <event_name> from <dj_name>"), "Hi from");
    assert.equal(stripUnresolvedMergeTags("Hello &lt;client_first_name&gt;!"), "Hello !");
    assert.match(stripUnresolvedMergeTags("<p>Book with us</p>"), /<p>Book with us<\/p>/);
    const dj = { name: "Xpress", bookingUrl: "", bookingEmbedHtml: "" };
    assert.equal(renderManualTextWithoutEvent("Hey <event_name> — <dj_name>", dj), "Hey — Xpress");
  });
});

describe("manual audience recipient resolution", () => {
  const names = new Map([
    ["u-drew", "Drew"],
    ["u-host", "Host Ada"],
    ["u-guest", "Guest Bea"],
    ["u-optout", "Opt Out"],
  ]);

  it("resolves all token holders", () => {
    const rec = resolveManualAudienceFromFacts(
      { mode: "all" },
      { tokenUserIds: ["u-drew", "u-host", "u-drew"], names },
    );
    assert.equal(rec.length, 2);
    assert.deepEqual(
      rec.map((r) => r.authUserId).sort(),
      ["u-drew", "u-host"],
    );
    assert.equal(rec.every((r) => r.role === "user" && r.eventId == null), true);
  });

  it("resolves selected individuals", () => {
    const rec = recipientsFromAuthUsers(["u-host", "u-guest", "u-host"], names);
    assert.equal(rec.length, 2);
    assert.equal(rec[0].displayName, "Host Ada");
  });

  it("resolves test-to-me as a single auth user", () => {
    const rec = resolveManualAudienceFromFacts(
      { mode: "test_to_me", authUserIds: ["u-drew"] },
      { names },
    );
    assert.equal(rec.length, 1);
    assert.equal(rec[0].authUserId, "u-drew");
    assert.equal(rec[0].role, "user");
  });

  it("resolves event members with hosts/guests filters and dedupes across events", () => {
    const members = [
      { eventId: "e1", authUserId: "u-host", role: "host" as const, displayName: "Host Ada" },
      { eventId: "e1", authUserId: "u-guest", role: "guest" as const, displayName: "Guest Bea" },
      { eventId: "e2", authUserId: "u-host", role: "host" as const, displayName: "Host Ada" },
    ];
    const hostsOnly = recipientsFromEventMembers(members, "hosts");
    assert.equal(hostsOnly.length, 1);
    assert.equal(hostsOnly[0].eventId, "e1");

    const both = recipientsFromEventMembers(members, "hosts_and_guests");
    assert.equal(both.length, 2);

    const guests = recipientsFromEventMembers(members, "guests");
    assert.equal(guests.length, 1);
    assert.equal(guests[0].authUserId, "u-guest");
  });

  it("skips cancelled/archived on filter mode but keeps explicit event picks", () => {
    const events = [
      { eventId: "e-ok", status_name: "Booked", event_date: "2026-07-01", status_id: "s1" },
      { eventId: "e-cancel", status_name: "Cancelled", event_date: "2026-07-02", status_id: "s2" },
      { eventId: "e-arch", archived_at: "2026-01-01", event_date: "2026-07-03", status_id: "s1" },
    ];
    const members = [
      { eventId: "e-ok", authUserId: "u-host", role: "host" as const },
      { eventId: "e-cancel", authUserId: "u-guest", role: "guest" as const },
      { eventId: "e-arch", authUserId: "u-drew", role: "host" as const },
    ];

    const filtered = resolveManualAudienceFromFacts(
      {
        mode: "filter",
        membership: "hosts_and_guests",
        eventDateFrom: "2026-07-01",
        eventDateTo: "2026-07-31",
      },
      { events, members, names },
    );
    assert.deepEqual(
      filtered.map((r) => r.authUserId),
      ["u-host"],
    );

    const explicit = resolveManualAudienceFromFacts(
      { mode: "events", eventIds: ["e-cancel", "e-ok"], membership: "hosts_and_guests" },
      { events, members, names },
    );
    assert.equal(explicit.length, 2);
    assert.ok(explicit.some((r) => r.authUserId === "u-guest"));
  });

  it("applies date/status filters", () => {
    assert.equal(
      eventMatchesDateStatusFilter(
        { eventId: "e1", event_date: "2026-08-10", status_id: "s1" },
        { eventDateFrom: "2026-08-01", eventDateTo: "2026-08-31", statusIds: ["s1"] },
      ),
      true,
    );
    assert.equal(
      eventMatchesDateStatusFilter(
        { eventId: "e1", event_date: "2026-09-01", status_id: "s1" },
        { eventDateFrom: "2026-08-01", eventDateTo: "2026-08-31" },
      ),
      false,
    );
  });

  it("respects push/popup opt-outs", () => {
    const recipients = recipientsFromTokenHolders(["u-drew", "u-optout", "u-host"], names);
    const { kept, skippedOptOut } = applyManualNotifPrefs(
      recipients,
      [
        { authUserId: "u-optout", pushEnabled: false, popupEnabled: false },
        { authUserId: "u-host", pushEnabled: false, popupEnabled: true },
      ],
      { sendPush: true, showAsPopup: true },
    );
    assert.equal(skippedOptOut, 1);
    assert.equal(kept.length, 2);
    assert.ok(!kept.some((r) => r.authUserId === "u-optout"));

    const pushOnly = applyManualNotifPrefs(
      recipients,
      [{ authUserId: "u-host", pushEnabled: false, popupEnabled: true }],
      { sendPush: true, showAsPopup: false },
    );
    assert.ok(!pushOnly.kept.some((r) => r.authUserId === "u-host"));
  });

  it("filterEventsForManualAudience mirrors the scheduled gate", () => {
    const kept = filterEventsForManualAudience([
      { eventId: "a", status_name: "Booked" },
      { eventId: "b", status_name: "Cancelled" },
      { eventId: "c", archived_at: "x" },
    ]);
    assert.deepEqual(
      kept.map((e) => e.eventId),
      ["a"],
    );
  });
});

describe("null-event screen tap authorization (build 34 compat)", () => {
  const screenId = "2c13e531-fe4f-4a38-a6fd-fc43a869572b";
  const messageId = "9fdbd114-33e2-4ec5-b5ce-9d760686af68";

  it("allows a message-id stuffed into eventId= when the caller owns that row", () => {
    const decision = decideAppNotifScreenAccess({
      screenId,
      contextId: messageId,
      callerIsStaff: true,
      contextAsMessage: {
        screenId,
        eventId: null,
        sentByAuthUserId: null,
        messageId,
      },
      eventRole: null,
      ownedForScreen: null,
    });
    assert.equal(decision.ok, true);
    if (decision.ok) {
      assert.equal(decision.eventId, null);
      assert.equal(decision.messageId, messageId);
    }
  });

  it("rejects a message-id that points at a different screen", () => {
    const decision = decideAppNotifScreenAccess({
      screenId,
      contextId: messageId,
      callerIsStaff: true,
      contextAsMessage: {
        screenId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        eventId: null,
        sentByAuthUserId: null,
        messageId,
      },
      eventRole: null,
      ownedForScreen: null,
    });
    assert.equal(decision.ok, false);
  });

  it("allows a real event membership and keeps that event id for DJ resolution", () => {
    const eventId = "32e79b00-bfa5-4cc1-ae4d-488b0a2fab87";
    const decision = decideAppNotifScreenAccess({
      screenId,
      contextId: eventId,
      callerIsStaff: false,
      contextAsMessage: null,
      eventRole: "host",
      ownedForScreen: { messageId, eventId, sentByAuthUserId: "sender" },
    });
    assert.equal(decision.ok, true);
    if (decision.ok) {
      assert.equal(decision.eventId, eventId);
      assert.equal(decision.sentByAuthUserId, "sender");
    }
  });

  it("allows staff with no context to preview; couples need an owned message", () => {
    assert.equal(
      decideAppNotifScreenAccess({
        screenId,
        contextId: null,
        callerIsStaff: true,
        contextAsMessage: null,
        eventRole: null,
        ownedForScreen: null,
      }).ok,
      true,
    );
    assert.equal(
      decideAppNotifScreenAccess({
        screenId,
        contextId: null,
        callerIsStaff: false,
        contextAsMessage: null,
        eventRole: null,
        ownedForScreen: null,
      }).ok,
      false,
    );
    assert.equal(
      decideAppNotifScreenAccess({
        screenId,
        contextId: null,
        callerIsStaff: false,
        contextAsMessage: null,
        eventRole: null,
        ownedForScreen: { messageId, eventId: null, sentByAuthUserId: null },
      }).ok,
      true,
    );
  });
});

describe("app push notifications migration + wiring", () => {
  it("claims migration 00242 (after PR 95's 00240 and PR 96's 00241)", () => {
    const sql = read("supabase/migrations/00242_app_push_notifications.sql");
    assert.match(sql, /create table if not exists app_notification_templates/);
    assert.match(sql, /create table if not exists app_notification_screens/);
    assert.match(sql, /create table if not exists app_notification_log/);
    assert.match(sql, /create table if not exists app_device_tokens/);
    assert.match(sql, /booking_embed_html/);
    assert.match(sql, /dj_booking_embed/);
    assert.doesNotMatch(sql, /replace\(out_text, '<dj_booking_embed>'/);
  });

  it("adds manual-send migration 00254 with nullable event_id and broadcasts audit", () => {
    const sql = read("supabase/migrations/00254_app_notification_manual_send.sql");
    assert.match(sql, /alter column event_id drop not null/);
    assert.match(sql, /audience_role in \('host', 'guest', 'user'\)/);
    assert.match(sql, /sent_by_auth_user_id/);
    assert.match(sql, /create table if not exists app_notification_broadcasts/);
    assert.match(sql, /source in \('schedule', 'status_change', 'helper', 'manual', 'mcp', 'staff_test'\)/);
  });

  it("drains couple-app notifications from the outbox cron", () => {
    const cron = read("src/app/api/cron/send-outbox/route.ts");
    assert.match(cron, /runScheduledAppNotifications/);
    assert.match(cron, /processAppNotificationOutbox/);
  });

  it("exposes couple-app API routes under /api/mobile/app-notifications", () => {
    assert.ok(read("src/app/api/mobile/app-notifications/register-push/route.ts").includes("app_device_tokens"));
    assert.ok(read("src/app/api/mobile/app-notifications/messages/route.ts").includes("listPendingAppMessages"));
    assert.ok(read("src/app/api/mobile/app-notifications/screens/[screenId]/route.ts").includes("sandboxed"));
    assert.ok(read("src/lib/appNotifications.ts").includes("webview_sandbox"));
    assert.ok(read("src/app/api/mobile/app-notifications/messages/[id]/route.ts").includes("markAppNotification"));
  });

  it("authorizes null-event screen taps via message ownership and resolves viewer/sender DJ", () => {
    const route = read("src/app/api/mobile/app-notifications/screens/[screenId]/route.ts");
    assert.match(route, /authorizeAppNotifScreenAccess/);
    assert.match(route, /viewerAuthUserId:\s*caller\.userId/);
    const lib = read("src/lib/appNotifications.ts");
    assert.match(lib, /resolveDjFromAuthUser/);
    assert.match(lib, /deepLinkForScreen\(payload\.tap_screen_id, r\.eventId \?\? id\)/);
    assert.match(lib, /decideAppNotifScreenAccess/);
  });

  it("keeps scheme deep links for Expo data and always allowlists the WebView base origin", () => {
    const lib = read("src/lib/appNotifications.ts");
    assert.match(lib, /allowedOriginsForScreen/);
    assert.match(lib, /deepLink:\s*row\.deep_link/);
    assert.match(lib, /screenId:\s*row\.screen_id/);
    assert.match(lib, /eventId:\s*row\.event_id/);
    assert.doesNotMatch(lib, /data:\s*\{[^}]*url:\s*['"]https:\/\//);
    const logic = read("src/lib/appNotificationsLogic.ts");
    assert.match(logic, /CLIENT_WEBVIEW_BASE_ORIGIN/);
    const clientApp = read("src/lib/clientApp.ts");
    assert.match(clientApp, /CLIENT_WEBVIEW_BASE_ORIGIN\s*=\s*"https:\/\/xos\.xpressdjs\.com"/);
    const docs = read("docs/app-notifications-api.md");
    assert.match(docs, /xos\.xpressdjs\.com/);
    assert.match(docs, /allowed_origins/);
  });

  it("documents MCP list/preview/send and manual tools", () => {
    const office = read("src/lib/mcp/tools/office.ts");
    assert.match(office, /name: "app_notifications_list"/);
    assert.match(office, /name: "app_notifications_preview"/);
    assert.match(office, /name: "app_notifications_send"/);
    assert.match(office, /name: "app_notifications_manual_preview"/);
    assert.match(office, /name: "app_notifications_manual_send"/);
    assert.match(office, /name: "app_notifications_send_test"/);
    assert.match(office, /name: "app_notification_screens_save"/);
    assert.match(office, /name: "app_notification_templates_save"/);
    assert.match(office, /confirm: true/);
    const docs = read("docs/mcp.md");
    assert.match(docs, /app_notifications_list/);
    assert.match(docs, /app_notifications_send/);
    assert.match(docs, /app_notifications_manual_send/);
    assert.match(docs, /app_notifications_send_test/);
    const auth = read("src/lib/mcp/auth.ts");
    assert.match(auth, /app_notifications_manual_send/);
  });

  it("ships a Settings send composer for admins", () => {
    assert.ok(read("src/app/(app)/settings/app-notifications/send/page.tsx").includes("Send notification"));
    assert.ok(read("src/components/AppNotifManualSend.tsx").includes("Send test to me"));
    assert.match(read("src/app/(app)/settings/app-notifications/actions.ts"), /queueManualNotificationAction/);
  });
});
