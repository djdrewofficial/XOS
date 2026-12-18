import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { sendPush } from "./notify.ts";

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
    mock.method(globalThis, "fetch", async (_url: unknown, init?: { body?: string }) => {
      const batch = JSON.parse(String(init?.body ?? "[]")) as { to: string }[];
      for (const m of batch) sent.push(m.to);
      return { ok: true, json: async () => ({}) } as Response;
    });

    await sendPush(
      admin.client,
      ["emp-admin"],
      ["master_admin"],
      { title: "Client joined", body: "Jane joined Smith Wedding", href: "/events/1" },
      { admin: admin.client },
    );

    assert.deepEqual(sent.sort(), ["ExponentPushToken[xos-mobile]", "ExponentPushToken[xpress-djs]"].sort());
    assert.ok(admin.queries.some((q) => q.table === "app_device_tokens"));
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
  });
});
