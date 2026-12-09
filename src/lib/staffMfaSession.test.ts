import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { STAFF_MFA_SESSION_TTL_SEC, staffSessionHasMfa } from "./staffMfaSession.ts";

const userId = "44444444-4444-4444-8444-444444444444";
const sessionId = "55555555-5555-4555-8555-555555555555";

function jwt(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}.sig`;
}

/** Bearer-style client: mirrors supabase-js, which reads aal from the JWT only when it is passed in. */
function bearerClient(aal: "aal1" | "aal2") {
  const seen: (string | undefined)[] = [];
  const client = {
    auth: {
      mfa: {
        async getAuthenticatorAssuranceLevel(token?: string) {
          seen.push(token);
          return { data: { currentLevel: token ? aal : null, nextLevel: aal, currentAuthenticationMethods: [] }, error: null };
        },
      },
    },
  };
  return { client: client as unknown as SupabaseClient, seen };
}

function adminClient(opts: {
  recorded?: boolean;
  grandfathered?: boolean;
  rpcError?: { code: string; message: string };
}) {
  const chain = {
    select: () => chain,
    eq: () => chain,
    gt: () => chain,
    maybeSingle: async () => ({ data: opts.recorded ? { session_id: sessionId } : null, error: null }),
  };
  return {
    from: () => chain,
    rpc: async () =>
      opts.rpcError ? { data: null, error: opts.rpcError } : { data: opts.grandfathered === true, error: null },
  } as unknown as SupabaseClient;
}

describe("staffSessionHasMfa", () => {
  it("accepts a TOTP (aal2) Bearer session by passing the JWT to supabase-js", async () => {
    const token = jwt({ sub: userId, session_id: sessionId, aal: "aal2" });
    const { client, seen } = bearerClient("aal2");
    const res = await staffSessionHasMfa({
      supabase: client,
      accessToken: token,
      userId,
      role: "employee",
      admin: adminClient({}),
    });
    assert.deepEqual(res, { ok: true, reason: "aal2" });
    assert.equal(seen[0], token);
  });

  it("accepts a recorded email / SSO proof", async () => {
    const res = await staffSessionHasMfa({
      supabase: bearerClient("aal1").client,
      accessToken: jwt({ sub: userId, session_id: sessionId, aal: "aal1" }),
      userId,
      role: "admin",
      admin: adminClient({ recorded: true }),
    });
    assert.deepEqual(res, { ok: true, reason: "recorded" });
  });

  it("accepts any staff session inside the grandfather window", async () => {
    const res = await staffSessionHasMfa({
      supabase: bearerClient("aal1").client,
      accessToken: jwt({ sub: userId, session_id: sessionId, aal: "aal1" }),
      userId,
      role: "employee",
      admin: adminClient({ grandfathered: true }),
    });
    assert.deepEqual(res, { ok: true, reason: "grandfathered" });
  });

  it("does not lock staff out when the code ships before migration 00256", async () => {
    const res = await staffSessionHasMfa({
      supabase: bearerClient("aal1").client,
      accessToken: jwt({ sub: userId, session_id: sessionId, aal: "aal1" }),
      userId,
      role: "employee",
      admin: adminClient({ rpcError: { code: "PGRST202", message: "Could not find the function" } }),
    });
    assert.equal(res.ok, true);
  });

  it("refuses an aal1 session with no proof after the window", async () => {
    const res = await staffSessionHasMfa({
      supabase: bearerClient("aal1").client,
      accessToken: jwt({ sub: userId, session_id: sessionId, aal: "aal1" }),
      userId,
      role: "employee",
      admin: adminClient({ grandfathered: false }),
    });
    assert.deepEqual(res, { ok: false, reason: "missing" });
  });

  it("stays closed on other RPC errors", async () => {
    const res = await staffSessionHasMfa({
      supabase: bearerClient("aal1").client,
      accessToken: jwt({ sub: userId, session_id: sessionId, aal: "aal1" }),
      userId,
      role: "employee",
      admin: adminClient({ rpcError: { code: "57014", message: "statement timeout" } }),
    });
    assert.equal(res.ok, false);
  });

  it("keeps a recorded proof for the life of a mobile session, not 12 hours", () => {
    assert.ok(STAFF_MFA_SESSION_TTL_SEC >= 90 * 24 * 60 * 60);
  });
});
