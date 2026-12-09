/* OAuth connector tokens re-read the approver's live scopes on every call and
   (since 00256 / H5) fail closed when that lookup returns null. The owner
   (OWNER_EMAILS) login has no employee row, so it must still resolve. */

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { liveMcpScopesForUser } from "./mcp/oauth/staffUser.ts";
import { mcpScopesForRole } from "./mcp/oauth/roleScopes.ts";
import { supabaseStore } from "./mcp/supabaseStore.ts";
import { hashToken } from "./mcp/crypto.ts";

const ownerId = "44444444-4444-4444-8444-444444444444";
const grantId = "66666666-6666-4666-8666-666666666666";
const rawAccess = "xos_at_owner_connector_access_token_value";

type Tables = Record<string, unknown>;

function fakeAdmin(rows: Tables, users: Record<string, string>): SupabaseClient {
  const chainFor = (table: string) => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: async () => ({ data: rows[table] ?? null, error: null }),
    };
    return chain;
  };
  return {
    from: (table: string) => chainFor(table),
    auth: {
      admin: {
        getUserById: async (id: string) => ({ data: { user: users[id] ? { id, email: users[id] } : null }, error: null }),
      },
    },
  } as unknown as SupabaseClient;
}

describe("live MCP scopes for the owner login", () => {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.OWNER_EMAILS;
    process.env.OWNER_EMAILS = "owner@example.com";
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.OWNER_EMAILS;
    else process.env.OWNER_EMAILS = saved;
  });

  it("returns master scopes for the owner email with no employee row", async () => {
    const scopes = await liveMcpScopesForUser(fakeAdmin({}, { [ownerId]: "owner@example.com" }), ownerId);
    assert.deepEqual(scopes, mcpScopesForRole("master_admin"));
  });

  it("returns null for a non-owner login with no employee row", async () => {
    const scopes = await liveMcpScopesForUser(fakeAdmin({}, { [ownerId]: "someone@example.com" }), ownerId);
    assert.equal(scopes, null);
  });

  it("still refuses field-staff approvers", async () => {
    const scopes = await liveMcpScopesForUser(
      fakeAdmin({ employees: { id: "e1", permission_tier: "employee" } }, {}),
      ownerId,
    );
    assert.equal(scopes, null);
  });

  it("an owner-approved OAuth access token keeps authenticating", async () => {
    const now = new Date();
    const admin = fakeAdmin(
      {
        mcp_oauth_access_tokens: {
          token_hash: hashToken(rawAccess),
          grant_token_id: grantId,
          scopes: ["read.events"],
          resource: "https://xos.xpressdjs.com/api/mcp",
          expires_at: new Date(now.getTime() + 3600_000).toISOString(),
          revoked_at: null,
        },
        mcp_service_tokens: {
          id: grantId,
          name: "Grok Bot",
          scopes: ["read.events"],
          expires_at: null,
          revoked_at: null,
          overlap_until: null,
          token_hash: "grant",
          approved_by: ownerId,
          auth_kind: "oauth",
        },
      },
      { [ownerId]: "owner@example.com" },
    );
    const res = await supabaseStore(admin).authenticateBearer(rawAccess, now);
    assert.equal(res.ok, true, JSON.stringify(res));
    if (res.ok) assert.deepEqual(res.token.scopes, mcpScopesForRole("master_admin"));
  });
});
