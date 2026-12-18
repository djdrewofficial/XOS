import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { buildExpoPushData, sendPush } from "./notify.ts";

describe("buildExpoPushData", () => {
  it("includes href, eventId, and deepLink when eventId is set", () => {
    assert.deepEqual(buildExpoPushData({ href: "/events/abc", eventId: "abc" }), {
      href: "/events/abc",
      eventId: "abc",
      deepLink: "xpressclient://tab/home",
    });
  });

  it("parses eventId from /events/<id> href when eventId is absent", () => {
    assert.deepEqual(buildExpoPushData({ href: "/events/32e79b00-bfa5-4cc1-ae4d-488b0a2fab87" }), {
      href: "/events/32e79b00-bfa5-4cc1-ae4d-488b0a2fab87",
      eventId: "32e79b00-bfa5-4cc1-ae4d-488b0a2fab87",
      deepLink: "xpressclient://tab/home",
    });
  });

  it("prefers explicit eventId over href parsing", () => {
    assert.deepEqual(buildExpoPushData({ href: "/events/from-href", eventId: "  explicit  " }), {
      href: "/events/from-href",
      eventId: "explicit",
      deepLink: "xpressclient://tab/home",
    });
  });

  it("keeps href alone when no event id can be resolved", () => {
    assert.deepEqual(buildExpoPushData({ href: "/inbox" }), { href: "/inbox" });
    assert.deepEqual(buildExpoPushData({ href: "/events/abc/edit" }), { href: "/events/abc/edit" });
  });

  it("omits href/eventId/deepLink when neither is present", () => {
    assert.deepEqual(buildExpoPushData({}), {});
    assert.deepEqual(buildExpoPushData({ href: null, eventId: null }), {});
    assert.deepEqual(buildExpoPushData({ eventId: "   " }), {});
  });

  it("includes eventId and deepLink without href when only eventId is set", () => {
    assert.deepEqual(buildExpoPushData({ eventId: "evt-1" }), {
      eventId: "evt-1",
      deepLink: "xpressclient://tab/home",
    });
  });
});

type Row = Record<string, unknown>;

type QueryLog = {
  table: string;
  inFilters: Record<string, unknown[]>;
  eqFilters: Record<string, unknown>;
  isFilters: Record<string, unknown>;
};

function makeAdmin(tables: Record<string, Row[]>) {
  const queries: QueryLog[] = [];

  function from(table: string) {
    const log: QueryLog = { table, inFilters: {}, eqFilters: {}, isFilters: {} };
    queries.push(log);
    const builder: Record<string, unknown> = {};
    const self = () => builder;
    builder.select = self;
    builder.in = (col: string, vals: unknown[]) => {
      log.inFilters[col] = vals;
      return builder;
    };
    builder.eq = (col: string, val: unknown) => {
      log.eqFilters[col] = val;
      return builder;
    };
    builder.is = (col: string, val: unknown) => {
      log.isFilters[col] = val;
      return builder;
    };
    const run = () => {
      let rows = tables[table] ?? [];
      for (const [col, val] of Object.entries(log.eqFilters)) {
        rows = rows.filter((r) => r[col] === val);
      }
      for (const [col, val] of Object.entries(log.isFilters)) {
        rows = rows.filter((r) => (val === null ? r[col] == null : r[col] === val));
      }
      for (const [col, vals] of Object.entries(log.inFilters)) {
        rows = rows.filter((r) => vals.includes(r[col]));
      }
      return { data: rows, error: null };
    };
    // Thenable so `await admin.from(...).select(...).eq(...)` resolves.
    builder.then = (resolve: (v: { data: Row[]; error: null }) => void) => resolve(run());
    return builder;
  }

  return { client: { from } as never, queries };
}

afterEach(() => {
  mock.restoreAll();
});

describe("sendPush admin couple-app fan-out", () => {
  it("delivers to both device_tokens and app_device_tokens for master_admin", async () => {
    const admin = makeAdmin({
      device_tokens: [
        {
          employee_id: "emp-admin",
          expo_push_token: "ExponentPushToken[xos-mobile]",
          is_active: true,
          auth_user_id: "auth-admin",
          effective_tier: "master_admin",
        },
      ],
      employees: [
        {
          id: "emp-admin",
          auth_user_id: "auth-admin",
          permission_tier: "master_admin",
          is_active: true,
        },
      ],
      app_device_tokens: [
        {
          auth_user_id: "auth-admin",
          expo_push_token: "ExponentPushToken[xpress-djs]",
          is_active: true,
        },
      ],
    });

    const sent: string[] = [];
    const payloads: { to: string; data?: Record<string, unknown> }[] = [];
    mock.method(globalThis, "fetch", async (_url: unknown, init?: { body?: string }) => {
      const batch = JSON.parse(String(init?.body ?? "[]")) as { to: string; data?: Record<string, unknown> }[];
      for (const m of batch) {
        sent.push(m.to);
        payloads.push(m);
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    await sendPush(
      admin.client,
      ["emp-admin"],
      ["master_admin"],
      {
        title: "Client joined",
        body: "Jane joined Smith Wedding",
        href: "/events/1",
        eventId: "1",
      },
      { admin: admin.client },
    );

    assert.deepEqual(sent.sort(), ["ExponentPushToken[xos-mobile]", "ExponentPushToken[xpress-djs]"].sort());
    assert.ok(admin.queries.some((q) => q.table === "app_device_tokens"));
    for (const m of payloads) {
      assert.deepEqual(m.data, {
        href: "/events/1",
        eventId: "1",
        deepLink: "xpressclient://tab/home",
      });
    }
  });

  it("delivers to both tables for admin tier", async () => {
    const admin = makeAdmin({
      device_tokens: [
        {
          employee_id: "emp-a",
          expo_push_token: "ExponentPushToken[staff]",
          is_active: true,
        },
      ],
      employees: [{ id: "emp-a", auth_user_id: "auth-a", permission_tier: "admin", is_active: true }],
      app_device_tokens: [
        { auth_user_id: "auth-a", expo_push_token: "ExponentPushToken[couple-app]", is_active: true },
      ],
    });

    const sent: string[] = [];
    mock.method(globalThis, "fetch", async (_url: unknown, init?: { body?: string }) => {
      const batch = JSON.parse(String(init?.body ?? "[]")) as { to: string }[];
      for (const m of batch) sent.push(m.to);
      return { ok: true } as Response;
    });

    await sendPush(admin.client, ["emp-a"], [], { title: "Ping" }, { admin: admin.client });
    assert.deepEqual(sent.sort(), ["ExponentPushToken[couple-app]", "ExponentPushToken[staff]"].sort());
  });

  it("still delivers app_device_tokens when the admin has no active device_tokens", async () => {
    const admin = makeAdmin({
      device_tokens: [],
      employees: [
        {
          id: "emp-admin",
          auth_user_id: "auth-admin",
          permission_tier: "master_admin",
          is_active: true,
        },
      ],
      app_device_tokens: [
        {
          auth_user_id: "auth-admin",
          expo_push_token: "ExponentPushToken[only-app]",
          is_active: true,
        },
      ],
    });

    const sent: string[] = [];
    mock.method(globalThis, "fetch", async (_url: unknown, init?: { body?: string }) => {
      const batch = JSON.parse(String(init?.body ?? "[]")) as { to: string }[];
      for (const m of batch) sent.push(m.to);
      return { ok: true } as Response;
    });

    await sendPush(admin.client, ["emp-admin"], [], { title: "Only app" }, { admin: admin.client });
    assert.deepEqual(sent, ["ExponentPushToken[only-app]"]);
    assert.ok(admin.queries.some((q) => q.table === "app_device_tokens"));
  });

  it("includes auth_user_id from unlinked owner device_tokens rows for admin tiers", async () => {
    const admin = makeAdmin({
      device_tokens: [
        {
          employee_id: null,
          expo_push_token: "ExponentPushToken[owner-xos]",
          auth_user_id: "auth-owner",
          effective_tier: "master_admin",
          is_active: true,
        },
      ],
      employees: [],
      app_device_tokens: [
        {
          auth_user_id: "auth-owner",
          expo_push_token: "ExponentPushToken[owner-app]",
          is_active: true,
        },
      ],
    });

    const sent: string[] = [];
    mock.method(globalThis, "fetch", async (_url: unknown, init?: { body?: string }) => {
      const batch = JSON.parse(String(init?.body ?? "[]")) as { to: string }[];
      for (const m of batch) sent.push(m.to);
      return { ok: true } as Response;
    });

    await sendPush(admin.client, [], ["master_admin"], { title: "Owner" }, { admin: admin.client });
    assert.deepEqual(sent.sort(), ["ExponentPushToken[owner-app]", "ExponentPushToken[owner-xos]"].sort());
  });

  it("does not query app_device_tokens for non-admin staff tiers", async () => {
    const admin = makeAdmin({
      device_tokens: [
        {
          employee_id: "emp-dj",
          expo_push_token: "ExponentPushToken[dj]",
          is_active: true,
        },
      ],
      employees: [
        {
          id: "emp-dj",
          auth_user_id: "auth-dj",
          permission_tier: "employee",
          is_active: true,
        },
      ],
      app_device_tokens: [
        {
          auth_user_id: "auth-dj",
          expo_push_token: "ExponentPushToken[should-not-send]",
          is_active: true,
        },
      ],
    });

    const sent: string[] = [];
    mock.method(globalThis, "fetch", async (_url: unknown, init?: { body?: string }) => {
      const batch = JSON.parse(String(init?.body ?? "[]")) as { to: string }[];
      for (const m of batch) sent.push(m.to);
      return { ok: true } as Response;
    });

    await sendPush(
      admin.client,
      ["emp-dj"],
      ["employee", "salesperson", "marketing"],
      { title: "Staff only" },
      { admin: admin.client },
    );

    assert.deepEqual(sent, ["ExponentPushToken[dj]"]);
    assert.equal(
      admin.queries.filter((q) => q.table === "app_device_tokens").length,
      0,
      "non-admin tiers must not fan out to app_device_tokens",
    );
  });

  it("deduplicates the same Expo token across device_tokens and app_device_tokens", async () => {
    const shared = "ExponentPushToken[shared]";
    const admin = makeAdmin({
      device_tokens: [
        {
          employee_id: "emp-admin",
          expo_push_token: shared,
          is_active: true,
        },
      ],
      employees: [
        {
          id: "emp-admin",
          auth_user_id: "auth-admin",
          permission_tier: "admin",
          is_active: true,
        },
      ],
      app_device_tokens: [{ auth_user_id: "auth-admin", expo_push_token: shared, is_active: true }],
    });

    const sent: string[] = [];
    mock.method(globalThis, "fetch", async (_url: unknown, init?: { body?: string }) => {
      const batch = JSON.parse(String(init?.body ?? "[]")) as { to: string }[];
      for (const m of batch) sent.push(m.to);
      return { ok: true } as Response;
    });

    await sendPush(admin.client, ["emp-admin"], [], { title: "Dedupe" }, { admin: admin.client });
    assert.deepEqual(sent, [shared]);
  });

  it("skips inactive app_device_tokens rows", async () => {
    const admin = makeAdmin({
      device_tokens: [],
      employees: [
        {
          id: "emp-admin",
          auth_user_id: "auth-admin",
          permission_tier: "master_admin",
          is_active: true,
        },
      ],
      app_device_tokens: [
        {
          auth_user_id: "auth-admin",
          expo_push_token: "ExponentPushToken[inactive]",
          is_active: false,
        },
        {
          auth_user_id: "auth-admin",
          expo_push_token: "ExponentPushToken[active]",
          is_active: true,
        },
      ],
    });

    const sent: string[] = [];
    mock.method(globalThis, "fetch", async (_url: unknown, init?: { body?: string }) => {
      const batch = JSON.parse(String(init?.body ?? "[]")) as { to: string }[];
      for (const m of batch) sent.push(m.to);
      return { ok: true } as Response;
    });

    await sendPush(admin.client, ["emp-admin"], [], { title: "Active only" }, { admin: admin.client });
    assert.deepEqual(sent, ["ExponentPushToken[active]"]);
  });
});

describe("sendPush expo data payload", () => {
  it("attaches href, eventId, and deepLink on delivered messages", async () => {
    const admin = makeAdmin({
      device_tokens: [
        {
          employee_id: "emp-a",
          expo_push_token: "ExponentPushToken[staff]",
          is_active: true,
        },
      ],
      employees: [{ id: "emp-a", auth_user_id: "auth-a", permission_tier: "employee", is_active: true }],
      app_device_tokens: [],
    });

    const payloads: Record<string, unknown>[] = [];
    mock.method(globalThis, "fetch", async (_url: unknown, init?: { body?: string }) => {
      const batch = JSON.parse(String(init?.body ?? "[]")) as { data?: Record<string, unknown> }[];
      for (const m of batch) payloads.push(m.data ?? {});
      return { ok: true } as Response;
    });

    await sendPush(
      admin.client,
      ["emp-a"],
      [],
      { title: "Joined", href: "/events/evt-9", eventId: "evt-9" },
      { admin: admin.client },
    );

    assert.equal(payloads.length, 1);
    assert.deepEqual(payloads[0], {
      href: "/events/evt-9",
      eventId: "evt-9",
      deepLink: "xpressclient://tab/home",
    });
  });

  it("omits eventId and deepLink when neither eventId nor /events href is present", async () => {
    const admin = makeAdmin({
      device_tokens: [
        {
          employee_id: "emp-a",
          expo_push_token: "ExponentPushToken[staff]",
          is_active: true,
        },
      ],
      employees: [{ id: "emp-a", auth_user_id: "auth-a", permission_tier: "employee", is_active: true }],
      app_device_tokens: [],
    });

    const payloads: Record<string, unknown>[] = [];
    mock.method(globalThis, "fetch", async (_url: unknown, init?: { body?: string }) => {
      const batch = JSON.parse(String(init?.body ?? "[]")) as { data?: Record<string, unknown> }[];
      for (const m of batch) payloads.push(m.data ?? {});
      return { ok: true } as Response;
    });

    await sendPush(admin.client, ["emp-a"], [], { title: "Ping", href: "/inbox" }, { admin: admin.client });
    assert.deepEqual(payloads[0], { href: "/inbox" });
  });
});

describe("notify source contracts", () => {
  it("selects auth_user_id on employee lookups used for push recipients", async () => {
    const { readFileSync } = await import("node:fs");
    const { dirname, join } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "notify.ts"), "utf8");
    assert.match(src, /select\("id, email, phone, permission_tier, auth_user_id"\)/);
    assert.match(src, /app_device_tokens/);
    assert.match(src, /createAdminClient/);
    assert.match(src, /APP_PUSH_ADMIN_TIERS/);
    assert.match(src, /buildExpoPushData/);
    assert.match(src, /eventId: ctx\.eventId \?\? null/);
    assert.match(src, /xpressclient:\/\/tab\/home/);
  });
});
