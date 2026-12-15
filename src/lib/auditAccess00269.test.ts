/* Source + unit checks for audit A1–A4 (migration 00269). */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decideMfaGate } from "./mfaGate.ts";
import { liveMcpScopesForUser, resolveOAuthStaffUser } from "./mcp/oauth/staffUser.ts";
import { eventSource, isMissingRelationError, resetOfficeEventsTableCache } from "./eventSource.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const migration = readFileSync(join(root, "supabase/migrations/00269_audit_a1_a4_access_fixes.sql"), "utf8");
const rollback = readFileSync(
  join(root, "supabase/migrations/rollback/00269_audit_a1_a4_access_fixes_down.sql"),
  "utf8",
);
const authSrc = readFileSync(join(root, "src/lib/auth.ts"), "utf8");
const middlewareSrc = readFileSync(join(root, "src/middleware.ts"), "utf8");
const eventsActions = readFileSync(join(root, "src/app/(app)/events/actions.ts"), "utf8");

describe("00269 migration SQL (A1/A2/A4 DB)", () => {
  it("requires is_active in xos_is_staff and related helpers", () => {
    assert.match(migration, /create or replace function public\.xos_is_staff/);
    assert.match(migration, /coalesce\(e\.is_active, false\)/);
    assert.match(migration, /create or replace function public\.xos_is_field_staff/);
    assert.match(migration, /create or replace function public\.xos_current_employee_id/);
    assert.match(migration, /create or replace function public\.xos_current_tier/);
    // Tier no longer coalesces missing rows to master_admin for linked logins.
    assert.doesNotMatch(
      migration,
      /coalesce\(\s*\(select permission_tier from employees where auth_user_id = auth\.uid\(\) limit 1\),\s*case when xos_is_staff\(\) then 'master_admin'/,
    );
    assert.match(migration, /xos_current_tier\(\) = 'master_admin'/);
  });

  it("revokes table SELECT and re-grants only safe columns; adds xos_staff_events", () => {
    assert.match(migration, /xos_staff_events/);
    assert.match(migration, /revoke select on public\.events from public, anon, authenticated/);
    assert.match(migration, /grant select \(%s\) on public\.events to authenticated/);
    assert.match(migration, /'package_price_locked'/);
    assert.doesNotMatch(migration, /granted := array_append\(granted, format\('%I', 'internal_notes'\)\)/);
    assert.match(migration, /event_couple_view/);
    assert.match(rollback, /drop view if exists public\.xos_staff_events/);
    assert.match(rollback, /grant select on public\.events to authenticated/);
  });
});

describe("A1 app-layer active staff", () => {
  it("getMe and middleware select is_active and clear inactive sessions", () => {
    assert.match(authSrc, /is_active/);
    assert.match(authSrc, /emp\.is_active === false/);
    assert.match(middlewareSrc, /is_active/);
    assert.match(middlewareSrc, /empActive\.is_active === false/);
    assert.match(middlewareSrc, /kind: "nostaff"/);
  });

  it("office eventSource reads xos_staff_events after column revokes", () => {
    assert.equal(eventSource(false).events, "xos_staff_events");
    assert.equal(eventSource(true).events, "xos_fs_events");
  });

  it("treats PostgREST missing-table errors as deploy-fallback signals", () => {
    assert.equal(isMissingRelationError({ code: "PGRST205", message: "Could not find the table" }), true);
    assert.equal(isMissingRelationError({ code: "42P01", message: "relation does not exist" }), true);
    assert.equal(isMissingRelationError({ code: "42501", message: "permission denied for column" }), false);
    resetOfficeEventsTableCache();
  });

  it("caches only a positive xos_staff_events probe (missing-view is not sticky)", () => {
    const eventSourceSrc = readFileSync(join(root, "src/lib/eventSource.ts"), "utf8");
    assert.match(eventSourceSrc, /Only the positive result is process-cached/);
    assert.match(eventSourceSrc, /officeEventsTableCache = "xos_staff_events"/);
    assert.doesNotMatch(eventSourceSrc, /officeEventsTableCache = isMissingRelationError/);
    assert.match(migration, /Recreate \(DROP\+CREATE AS SELECT e\.\*\) whenever events gains columns/);
  });

  it("routes office event reads through resolveEventSource / selectEventRow helpers", () => {
    const eventSourceSrc = readFileSync(join(root, "src/lib/eventSource.ts"), "utf8");
    assert.match(eventSourceSrc, /resolveOfficeEventsTable/);
    assert.match(eventSourceSrc, /resolveEventSource/);
    assert.match(eventSourceSrc, /selectEventRow/);
    assert.match(eventsActions, /selectEventRow/);
    const chip = readFileSync(join(root, "src/components/EventChip.tsx"), "utf8");
    assert.match(chip, /resolveEventSource/);
    const docRender = readFileSync(join(root, "src/lib/documentRender.ts"), "utf8");
    assert.match(docRender, /createAdminClient/);
  });
});

describe("A3 fail-closed MFA and middleware", () => {
  it("challenges MFA-required roles when assurance is unread", () => {
    assert.equal(
      decideMfaGate({
        aalKnown: false,
        currentLevel: null,
        nextLevel: null,
        emailEnrolled: false,
        emailStepUp: false,
        passkeyEnrolled: false,
        passkeyStepUp: false,
        roleRequiresMfa: true,
      }),
      "challenge",
    );
  });

  it("middleware fails closed outside recovery routes", () => {
    assert.match(middlewareSrc, /failing closed/);
    assert.match(middlewareSrc, /error", "session"/);
    assert.match(middlewareSrc, /pathname\.startsWith\("\/2fa"\)/);
    assert.match(middlewareSrc, /pathname\.startsWith\("\/account\/security"\)/);
    assert.doesNotMatch(middlewareSrc, /failing open/);
  });
});

describe("A4 role lookup denies on failure", () => {
  it("event delete tier uses getMe and never defaults to master_admin", () => {
    assert.match(eventsActions, /async function currentTier/);
    assert.match(eventsActions, /getMe\(supabase\)/);
    assert.doesNotMatch(eventsActions, /\?\? "master_admin"/);
    assert.match(eventsActions, /if \(!tier \|\| !allowed\.includes\(tier\)\)/);
  });
});

describe("A1 MCP OAuth inactive staff", () => {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.OWNER_EMAILS;
    process.env.OWNER_EMAILS = "owner@example.com";
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.OWNER_EMAILS;
    else process.env.OWNER_EMAILS = saved;
  });

  function fakeAdmin(emp: Record<string, unknown> | null): SupabaseClient {
    const chain = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: async () => ({ data: emp, error: null }),
    };
    return {
      from: () => chain,
      auth: { admin: { getUserById: async () => ({ data: { user: null }, error: null }) } },
    } as unknown as SupabaseClient;
  }

  it("refuses deactivated employees for connect and live scopes", async () => {
    const inactive = {
      id: "e1",
      first_name: "Ex",
      last_name: "Staff",
      email: "ex@example.com",
      permission_tier: "admin",
      is_active: false,
    };
    assert.equal(await resolveOAuthStaffUser(fakeAdmin(inactive), { id: "u1", email: "ex@example.com" }), null);
    assert.equal(await liveMcpScopesForUser(fakeAdmin(inactive), "u1"), null);
  });

  it("still allows an active master_admin without permission-table reads", async () => {
    const active = {
      id: "e1",
      first_name: "Ada",
      last_name: "Min",
      email: "ada@example.com",
      permission_tier: "master_admin",
      is_active: true,
    };
    const user = await resolveOAuthStaffUser(fakeAdmin(active), { id: "u1", email: "ada@example.com" });
    assert.ok(user);
    assert.equal(user.role, "master_admin");
  });
});
