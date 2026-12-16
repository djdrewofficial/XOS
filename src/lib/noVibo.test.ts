import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  XPRESS_ANDROID_PLAY_STORE_URL,
  XPRESS_IOS_APP_STORE_URL,
  storeCtaForDevice,
} from "./clientAppStores.ts";
import { inviteMessage, joinCodeEmailSection } from "./eventAccess.ts";
import {
  MAX_PARTNER_INVITES_PER_HOUR,
  PARTNER_INVITE_PURPOSE,
  buildPartnerInviteSms,
  handlePartnerInvite,
  isSmsLogPurposeMissing,
} from "./partnerInvite.ts";
import { isPayToken, loadStartPlanning } from "./startPlanning.ts";
import { VIBO_REDIRECT_STATUS, redirectViboTokenToStart, startPathForViboToken } from "./viboRedirect.ts";
import { DEFAULT_JOURNEY } from "./eventJourney.ts";

const EVENT_ID = "11111111-1111-4111-8111-111111111111";
const PAY_TOKEN = "22222222-2222-4222-8222-222222222222";
const HOST_URL = "https://xos.xpressdjs.com/j/hostTokenAAAAAAAAAAAA";
const GUEST_URL = "https://xos.xpressdjs.com/j/guestTokenBBBBBBBBBBBB";

/** GSM-7 basic + extension table characters (no UCS-2 / zero-width). */
const GSM_RE =
  /^[\n\r !"#\$%&'\(\)\*\+,\-\.\/0-9:;<=>\?@A-ZÄÖÑÜ§¿a-zäöñüà^{}\\\[~\]|€£¥]*$/;

type SmsRow = {
  id: string;
  event_id: string;
  body: string;
  created_at: string;
  to_number?: string;
  purpose?: string | null;
};

function mockAdmin(opts: {
  event?: Record<string, unknown> | null;
  smsRows?: SmsRow[];
  /** Simulate schema without sms_log.purpose (PGRST204 on purpose filter/insert). */
  purposeColumnMissing?: boolean;
  onInsert?: (row: Record<string, unknown>) => void;
}) {
  const smsRows = [...(opts.smsRows ?? [])];
  const inserts: Record<string, unknown>[] = [];

  function from(table: string) {
    const state: {
      filters: { op: string; args: unknown[] }[];
      countHead: boolean;
      payload?: Record<string, unknown>;
    } = { filters: [], countHead: false };

    const chain: Record<string, unknown> = {};
    const api = {
      select(_cols?: string, opts2?: { count?: string; head?: boolean }) {
        if (opts2?.head) state.countHead = true;
        return chain;
      },
      eq(col: string, val: unknown) {
        state.filters.push({ op: "eq", args: [col, val] });
        return chain;
      },
      gt(col: string, val: unknown) {
        state.filters.push({ op: "gt", args: [col, val] });
        return chain;
      },
      like(col: string, val: unknown) {
        state.filters.push({ op: "like", args: [col, val] });
        return chain;
      },
      ilike(col: string, val: unknown) {
        state.filters.push({ op: "ilike", args: [col, val] });
        return chain;
      },
      insert(row: Record<string, unknown>) {
        state.payload = row;
        if (opts.purposeColumnMissing && Object.prototype.hasOwnProperty.call(row, "purpose")) {
          return {
            then(resolve: (v: { data: null; error: { code: string; message: string } }) => unknown) {
              return resolve({
                data: null,
                error: {
                  code: "PGRST204",
                  message: "Could not find the 'purpose' column of 'sms_log' in the schema cache",
                },
              });
            },
          };
        }
        inserts.push(row);
        opts.onInsert?.(row);
        return {
          then(resolve: (v: { data: unknown; error: null }) => unknown) {
            return resolve({ data: { id: "sms-new", ...row }, error: null });
          },
        };
      },
      async maybeSingle() {
        if (table === "events") {
          const tokenEq = state.filters.find((f) => f.op === "eq" && f.args[0] === "pay_token");
          if (!opts.event) return { data: null, error: null };
          if (tokenEq && tokenEq.args[1] !== opts.event.pay_token) return { data: null, error: null };
          return { data: opts.event, error: null };
        }
        if (table === "journey_settings") {
          return { data: { vibo_intro: "Welcome to planning." }, error: null };
        }
        return { data: null, error: null };
      },
      then(
        resolve: (
          v:
            | { data: unknown; error: null; count: number | null }
            | { data: null; error: { code: string; message: string }; count: null },
        ) => unknown,
      ) {
        if (table === "sms_log" && state.countHead) {
          const purposeFilter = state.filters.find((f) => f.op === "eq" && f.args[0] === "purpose");
          if (opts.purposeColumnMissing && purposeFilter) {
            return resolve({
              data: null,
              error: {
                code: "PGRST204",
                message: "Could not find the 'purpose' column of 'sms_log' in the schema cache",
              },
              count: null,
            });
          }
          const rows = smsRows.filter((r) => {
            return state.filters.every((f) => {
              if (f.op === "eq" && f.args[0] === "event_id") return r.event_id === f.args[1];
              if (f.op === "eq" && f.args[0] === "purpose") return (r.purpose ?? null) === f.args[1];
              if (f.op === "gt" && f.args[0] === "created_at") return r.created_at > (f.args[1] as string);
              if ((f.op === "like" || f.op === "ilike") && f.args[0] === "body") {
                const pat = String(f.args[1]).replace(/^%/, "").replace(/%$/, "");
                return r.body.includes(pat);
              }
              return true;
            });
          });
          return resolve({ data: null, error: null, count: rows.length });
        }
        return resolve({ data: null, error: null, count: null });
      },
    };
    Object.assign(chain, api);
    return chain;
  }

  return {
    client: { from } as never,
    inserts,
    smsRows,
  };
}

describe("loadStartPlanning", () => {
  it("missing / invalid / non-UUID tokens render invalid and never call joinLinkTagValues", async () => {
    let joinCalls = 0;
    let adminCalls = 0;
    const deps = {
      createAdminClient: () => {
        adminCalls += 1;
        return mockAdmin({ event: null }).client;
      },
      headers: async () => ({ get: () => null }),
      joinLinkTagValues: async () => {
        joinCalls += 1;
        return { host: HOST_URL, guest: GUEST_URL };
      },
      loadEventJourney: async () => DEFAULT_JOURNEY,
      detectDevice: () => "ios" as const,
    };

    for (const token of ["", "not-a-uuid", "22222222-2222-4222-8222", "zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz"]) {
      joinCalls = 0;
      adminCalls = 0;
      const result = await loadStartPlanning(token, deps);
      assert.equal(result.status, "invalid", token);
      assert.equal(joinCalls, 0, `joinLinkTagValues called for ${token}`);
      assert.equal(adminCalls, 0, `admin client created for ${token}`);
    }
    assert.equal(isPayToken(PAY_TOKEN), true);
    assert.equal(isPayToken("nope"), false);
  });

  it("valid token loads planning data and calls joinLinkTagValues", async () => {
    let joinCalls = 0;
    const mock = mockAdmin({
      event: {
        id: EVENT_ID,
        name: "Alex & Jordan",
        pay_token: PAY_TOKEN,
        journey_type_id: null,
        client: { first_name: "Alex" },
      },
    });
    const result = await loadStartPlanning(PAY_TOKEN, {
      createAdminClient: () => mock.client,
      headers: async () => ({ get: () => "Mozilla/5.0 (iPhone)" }),
      joinLinkTagValues: async (eventId) => {
        joinCalls += 1;
        assert.equal(eventId, EVENT_ID);
        return { host: HOST_URL, guest: GUEST_URL };
      },
      loadEventJourney: async () => ({
        ...DEFAULT_JOURNEY,
        final_page_heading: "Let's start planning",
        final_page_body: null,
      }),
      detectDevice: () => "ios",
    });
    assert.equal(result.status, "ok");
    if (result.status !== "ok") return;
    assert.equal(joinCalls, 1);
    assert.equal(result.firstName, "Alex");
    assert.equal(result.hostLink, HOST_URL);
    assert.equal(result.device, "ios");
    assert.match(result.heading, /start planning/i);
    assert.doesNotMatch(result.heading, /vibo/i);
    assert.doesNotMatch(result.heading, /\bXOS\b/);
  });

  it("unknown UUID pay_token is invalid and skips joinLinkTagValues", async () => {
    let joinCalls = 0;
    const mock = mockAdmin({ event: null });
    const result = await loadStartPlanning(PAY_TOKEN, {
      createAdminClient: () => mock.client,
      headers: async () => ({ get: () => null }),
      joinLinkTagValues: async () => {
        joinCalls += 1;
        return { host: HOST_URL, guest: GUEST_URL };
      },
      loadEventJourney: async () => DEFAULT_JOURNEY,
      detectDevice: () => "desktop",
    });
    assert.equal(result.status, "invalid");
    assert.equal(joinCalls, 0);
  });
});

describe("handlePartnerInvite", () => {
  const baseEvent = {
    id: EVENT_ID,
    name: "Alex & Jordan",
    pay_token: PAY_TOKEN,
    client: { first_name: "Alex", last_name: "Rivera" },
  };

  it("returns 404 for a bad token", async () => {
    const mock = mockAdmin({ event: null });
    const result = await handlePartnerInvite(
      { token: PAY_TOKEN, name: "Jordan", phone: "3055551212" },
      {
        createAdminClient: () => mock.client,
        toE164: () => "+13055551212",
        joinLinkTagValues: async () => ({ host: HOST_URL, guest: GUEST_URL }),
        processSmsOutbox: async () => ({}),
      },
    );
    assert.equal(result.status, 404);
    assert.equal(mock.inserts.length, 0);
  });

  it("returns 429 after 5 purpose=partner_invite texts in the hour (ignores other app texts)", async () => {
    const now = new Date().toISOString();
    const inviteBodies = Array.from({ length: 5 }, (_, i) => ({
      id: `inv-${i}`,
      event_id: EVENT_ID,
      created_at: now,
      purpose: PARTNER_INVITE_PURPOSE,
      body: buildPartnerInviteSms({
        name: "P",
        clientName: "Alex",
        eventLabel: "the event",
        guestLink: GUEST_URL,
      }),
    }));
    const otherAppText: SmsRow = {
      id: "other",
      event_id: EVENT_ID,
      created_at: now,
      purpose: null,
      body: "Open the Xpress DJs App: https://xos.xpressdjs.com/j/hostTokenAAAAAAAAAAAA",
    };
    assert.equal(otherAppText.body.includes("Xpress DJs App"), true);

    const mock = mockAdmin({ event: baseEvent, smsRows: [...inviteBodies, otherAppText] });
    let processCalls = 0;
    const result = await handlePartnerInvite(
      { token: PAY_TOKEN, name: "Jordan", phone: "3055551212" },
      {
        createAdminClient: () => mock.client,
        toE164: () => "+13055551212",
        joinLinkTagValues: async () => ({ host: HOST_URL, guest: GUEST_URL }),
        processSmsOutbox: async () => {
          processCalls += 1;
          return {};
        },
      },
    );
    assert.equal(result.status, 429);
    assert.match(String(result.body.error), /Too many invites just now\. Please try again in a little while\./);
    assert.equal(String(result.body.error).includes("\u2014"), false);
    assert.equal(mock.inserts.length, 0);
    assert.equal(processCalls, 0);
    assert.equal(MAX_PARTNER_INVITES_PER_HOUR, 5);
  });

  it("returns 503 when there is no guest link", async () => {
    const mock = mockAdmin({ event: baseEvent, smsRows: [] });
    const result = await handlePartnerInvite(
      { token: PAY_TOKEN, phone: "3055551212" },
      {
        createAdminClient: () => mock.client,
        toE164: () => "+13055551212",
        joinLinkTagValues: async () => ({ host: HOST_URL, guest: "" }),
        processSmsOutbox: async () => ({}),
      },
    );
    assert.equal(result.status, 503);
    assert.equal(mock.inserts.length, 0);
  });

  it("queues an SMS with only the guest link, purpose set, and GSM-safe body", async () => {
    const mock = mockAdmin({ event: baseEvent, smsRows: [] });
    let processCalls = 0;
    const result = await handlePartnerInvite(
      { token: PAY_TOKEN, name: "Jordan", phone: "(305) 555-1212" },
      {
        createAdminClient: () => mock.client,
        toE164: () => "+13055551212",
        joinLinkTagValues: async () => ({ host: HOST_URL, guest: GUEST_URL }),
        processSmsOutbox: async () => {
          processCalls += 1;
          return {};
        },
      },
    );
    assert.equal(result.status, 200);
    assert.equal(processCalls, 1);
    assert.equal(mock.inserts.length, 1);
    assert.equal(mock.inserts[0]?.purpose, PARTNER_INVITE_PURPOSE);
    const body = String(result.queuedBody ?? mock.inserts[0]?.body);
    assert.match(body, new RegExp(GUEST_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.equal(body.includes(HOST_URL), false);
    assert.match(body, /Xpress DJs App/);
    assert.doesNotMatch(body, /vibo/i);
    assert.doesNotMatch(body, /\bXOS\b/);
    assert.equal(/[\u200B\u200C\u200D\u2060\uFEFF]/.test(body), false);
    assert.match(body, GSM_RE);
    assert.equal(result.purposeColumnMissing, false);
  });

  it("falls back when purpose column is missing (no false 429; insert without purpose)", async () => {
    assert.equal(isSmsLogPurposeMissing({ code: "PGRST204", message: "purpose" }), true);
    assert.equal(isSmsLogPurposeMissing({ code: "42703", message: "column sms_log.purpose does not exist" }), true);
    assert.equal(isSmsLogPurposeMissing({ code: "23505", message: "duplicate" }), false);

    const now = new Date().toISOString();
    // Five other app texts in the hour — must not trip the limit without purpose.
    const otherTexts = Array.from({ length: 5 }, (_, i) => ({
      id: `other-${i}`,
      event_id: EVENT_ID,
      created_at: now,
      body: "Open the Xpress DJs App today",
    }));
    const mock = mockAdmin({
      event: baseEvent,
      smsRows: otherTexts,
      purposeColumnMissing: true,
    });
    let processCalls = 0;
    const result = await handlePartnerInvite(
      { token: PAY_TOKEN, name: "Jordan", phone: "3055551212" },
      {
        createAdminClient: () => mock.client,
        toE164: () => "+13055551212",
        joinLinkTagValues: async () => ({ host: HOST_URL, guest: GUEST_URL }),
        processSmsOutbox: async () => {
          processCalls += 1;
          return {};
        },
      },
    );
    assert.equal(result.status, 200);
    assert.equal(result.purposeColumnMissing, true);
    assert.equal(processCalls, 1);
    assert.equal(mock.inserts.length, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(mock.inserts[0], "purpose"), false);
    const body = String(result.queuedBody);
    assert.equal(/[\u200B\u200C\u200D\u2060\uFEFF]/.test(body), false);
    assert.match(body, GSM_RE);
  });
});

describe("vibo → start redirect", () => {
  it("maps /vibo/<token> to /start/<token> with the token kept encoded (308)", () => {
    assert.equal(VIBO_REDIRECT_STATUS, 308);
    assert.equal(startPathForViboToken(PAY_TOKEN), `/start/${PAY_TOKEN}`);
    assert.equal(startPathForViboToken("abc/def"), "/start/abc%2Fdef");
    assert.equal(startPathForViboToken("a b"), "/start/a%20b");

    try {
      redirectViboTokenToStart("tok/with slash");
      assert.fail("expected permanentRedirect to throw");
    } catch (err) {
      const e = err as { statusCode?: number; url?: string };
      assert.equal(e.statusCode, 308);
      assert.equal(e.url, "/start/tok%2Fwith%20slash");
    }

    try {
      redirectViboTokenToStart(PAY_TOKEN);
      assert.fail("expected permanentRedirect to throw");
    } catch (err) {
      const e = err as { statusCode?: number; url?: string };
      assert.equal(e.statusCode, 308);
      assert.equal(e.url, `/start/${PAY_TOKEN}`);
    }
  });
});

describe("client-facing store and invite copy", () => {
  it("device store CTAs always return live App Store and Play links", () => {
    assert.equal(storeCtaForDevice("ios").url, XPRESS_IOS_APP_STORE_URL);
    assert.equal(storeCtaForDevice("android").url, XPRESS_ANDROID_PLAY_STORE_URL);
    assert.equal(storeCtaForDevice("desktop").url, XPRESS_IOS_APP_STORE_URL);
  });

  it("generated client invites name Xpress DJs App with no Vibo/XOS", () => {
    const invite = inviteMessage({
      inviter: "Alex",
      eventName: "Alex & Jordan",
      url: XPRESS_IOS_APP_STORE_URL,
      joinUrl: HOST_URL,
      channel: "email",
      lang: "en",
    });
    for (const text of [invite.sms, invite.subject, invite.html]) {
      assert.match(text, /Xpress DJs App/);
      assert.doesNotMatch(text, /vibo/i);
      assert.doesNotMatch(text, /\bXOS\b/);
    }
    const section = joinCodeEmailSection({
      code: "K7NPM4QX",
      eventName: "Alex & Jordan",
      expiresAt: Date.now() + 90 * 24 * 60 * 60 * 1000,
      timeZone: "America/New_York",
      url: XPRESS_IOS_APP_STORE_URL,
    });
    assert.match(section.html, /Xpress DJs App/);
    assert.doesNotMatch(section.html, /vibo/i);
    assert.doesNotMatch(section.html, /\bXOS\b/);
  });
});
