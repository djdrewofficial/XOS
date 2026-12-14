import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

const root = join(import.meta.dirname, "../..");
const sql = readFileSync(join(root, "supabase/migrations/00267_rls_initplan_perf.sql"), "utf8");

describe("00267 RLS InitPlan perf migration", () => {
  it("wraps nullary helpers in (select ...) on the hot tables", () => {
    for (const table of [
      "payments",
      "events",
      "event_addons",
      "event_staff",
      "clients",
      "notifications",
      "employee_time_off",
      "scheduled_payments",
    ]) {
      assert.match(sql, new RegExp(`on public\\.${table}`));
    }
    assert.match(sql, /\(select public\.xos_sees_all_events\(\)\)/);
    assert.match(sql, /\(select public\.xos_is_staff\(\)\)/);
    assert.match(sql, /\(select public\.xos_current_tier\(\)\)/);
    assert.match(sql, /\(select public\.xos_current_employee_id\(\)\)/);
    assert.match(sql, /\(select public\.xos_my_client_id\(\)\)/);
    assert.match(sql, /as restrictive/);
  });

  it("rewrites xos_is_field_staff with exists branches and (select auth.uid())", () => {
    assert.match(sql, /create or replace function public\.xos_is_field_staff/);
    assert.match(sql, /\(select auth\.uid\(\)\)/);
    assert.match(sql, /exists \(/);
    assert.match(sql, /account_type = 'staff'/);
    assert.match(sql, /'employee', 'marketing'/);
  });

  it("adds the approved payments partial index idempotently", () => {
    assert.match(
      sql,
      /create index if not exists payments_approved_paid_at_idx[\s\S]*paid_at desc[\s\S]*status = 'approved'[\s\S]*deleted_at is null/,
    );
    assert.match(sql, /drop policy if exists/);
  });
});
