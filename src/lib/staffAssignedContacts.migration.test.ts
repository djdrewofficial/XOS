import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIG = join(process.cwd(), "supabase/migrations/00255_staff_assigned_contacts.sql");
const RLS_TEST = join(process.cwd(), "supabase/tests/field_staff_rls.sql");
const PAGE = join(process.cwd(), "src/app/(app)/my/contacts/page.tsx");
const FS_PAGE = join(process.cwd(), "src/app/(app)/events/[id]/FieldStaffEventPage.tsx");
const HUB = join(process.cwd(), "src/lib/employeeHub.ts");

describe("00255 staff assigned contacts migration", () => {
  const sql = readFileSync(MIG, "utf8");

  it("resolves employee id via accounts then employees.auth_user_id", () => {
    assert.match(sql, /create or replace function public\.xos_current_employee_id/);
    assert.match(sql, /accounts a/);
    assert.match(sql, /account_type = 'staff'/);
    assert.match(sql, /employees e where e\.auth_user_id = auth\.uid\(\)/);
  });

  it("resolves tier via xos_current_employee_id (not auth_user_id alone)", () => {
    assert.match(sql, /create or replace function public\.xos_current_tier/);
    assert.match(sql, /e\.id = public\.xos_current_employee_id\(\)/);
  });

  it("keeps assigned client ids covering primary + event_clients", () => {
    assert.match(sql, /create or replace function public\.xos_assigned_client_ids/);
    assert.match(sql, /select e\.client_id from events e/);
    assert.match(sql, /select ec\.client_id from event_clients ec/);
  });

  it("makes clients and event_clients read-only for field staff", () => {
    assert.match(sql, /on public\.clients[\s\S]*as restrictive for select/s);
    assert.match(sql, /field staff no write.*on public\.clients/s);
    assert.match(sql, /on public\.event_clients[\s\S]*as restrictive for select/s);
    assert.match(sql, /field staff no write.*on public\.event_clients/s);
    assert.match(sql, /with check \(xos_sees_all_events\(\)\)/);
  });

  it("ships money-free xos_fs_event_contacts view (select only)", () => {
    assert.match(sql, /create view public\.xos_fs_event_contacts/);
    assert.match(sql, /security_invoker = false/);
    assert.match(sql, /grant select on public\.xos_fs_event_contacts/);
    assert.doesNotMatch(sql, /grant (insert|update|delete) on public\.xos_fs_event_contacts/i);
    // no money columns
    assert.doesNotMatch(sql, /xos_fs_event_contacts[\s\S]{0,800}(amount|balance|price|fee)/i);
  });

  it("documents do-not-apply-from-agent and past/upcoming policy", () => {
    assert.match(sql, /DO NOT apply from this agent run/i);
    assert.match(sql, /Past vs upcoming/i);
  });
});

describe("staff contacts UI wiring", () => {
  it("adds My Contacts to the employee hub", () => {
    const hub = readFileSync(HUB, "utf8");
    assert.match(hub, /\/my\/contacts/);
    assert.match(hub, /My Contacts/);
    assert.match(hub, /"contacts"/);
  });

  it("field-staff event page labels Contacts and stays read-only", () => {
    const page = readFileSync(FS_PAGE, "utf8");
    assert.match(page, /label: "Contacts"/);
    assert.match(page, /Read-only/);
    assert.doesNotMatch(page, /action=\{.*[Uu]pdateClient/);
    assert.doesNotMatch(page, /name="cell_phone"/);
  });

  it("my/contacts page is staff-only and hides financials", () => {
    const page = readFileSync(PAGE, "utf8");
    assert.match(page, /accountType !== "staff"/);
    assert.match(page, /Money stays hidden/);
    assert.doesNotMatch(page, /balance_due|payments_received|from\("payments"\)/);
  });
});

describe("field_staff_rls.sql covers contact positive/negative", () => {
  const testSql = readFileSync(RLS_TEST, "utf8");

  it("asserts assigned clients visible and unassigned hidden", () => {
    assert.match(testSql, /clients: A and B \(assigned\), not C/);
  });

  it("asserts client writes blocked for field staff after 00255", () => {
    assert.match(testSql, /write: clients update blocked/);
    assert.match(testSql, /write: event_clients insert blocked/);
  });

  it("asserts payments stay denied for field staff", () => {
    assert.match(testSql, /payments denied/);
    assert.match(testSql, /write: payments insert blocked/);
  });

  it("covers planner on assigned event and accounts-linked assignment", () => {
    assert.match(testSql, /role = 'Planner'/);
    assert.match(testSql, /accounts_linked_employee.*clients of A/s);
  });
});
