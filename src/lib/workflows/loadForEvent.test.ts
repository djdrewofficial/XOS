import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { legacyChecklistVisible, loadWorkflowBundleForEvent } from "./loadForEvent.ts";

type Result = { data: unknown; error: unknown };

/** Minimal PostgREST stand-in: every chain on `table` resolves to tables[table]. */
function fakeSupabase(tables: Record<string, Result>, calls: string[] = [], throwOn?: string) {
  return {
    from(table: string) {
      calls.push(table);
      if (table === throwOn) throw new Error("boom");
      const result = tables[table] ?? { data: [], error: null };
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order", "limit", "in"]) chain[m] = () => chain;
      chain.maybeSingle = () => Promise.resolve(result);
      chain.then = (ok: (r: Result) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(result).then(ok, bad);
      return chain;
    },
  } as unknown as SupabaseClient;
}

const leads = { is_leads_group: true, is_pending_group: false, is_booked_group: false, is_lost_sale_group: false };
const pending = { ...leads, is_leads_group: false, is_pending_group: true };
const booked = { ...leads, is_leads_group: false, is_booked_group: true };
const ghostLead = { ...leads, is_lost_sale_group: true };

function args(over: Partial<Parameters<typeof loadWorkflowBundleForEvent>[1]> = {}) {
  return {
    settings: { workflows_enabled: true, timezone: "America/New_York" },
    event: { id: "ev1", event_date: "2099-06-01", status: booked },
    staff: [],
    paymentsApprovedTotal: 0,
    balanceDue: 0,
    hasSignedDocument: false,
    equipmentCount: 0,
    packedEquipmentCount: 0,
    plannerStarted: false,
    plannerComplete: false,
    ...over,
  } as Parameters<typeof loadWorkflowBundleForEvent>[1];
}

const wfId = "wf-std";
const seeded: Record<string, Result> = {
  workflows: { data: [{ id: wfId, name: "Standard wedding", is_default: true, is_active: true }], error: null },
  workflow_stages: {
    data: [
      { id: "lead", workflow_id: wfId, name: "Lead", position: 1, entry_status_group: "leads", entry_timing_anchor: "event_date", entry_days_offset: null, primary_helper_id: null, is_active: true },
      { id: "booked", workflow_id: wfId, name: "Booked", position: 3, entry_status_group: "booked", entry_timing_anchor: "event_date", entry_days_offset: null, primary_helper_id: "h1", is_active: true },
    ],
    error: null,
  },
  workflow_steps: {
    data: [
      { id: "s1", stage_id: "booked", name: "Run of show", position: 0, timing_anchor: "event_date", timing_days: null, owner: "office", completion: "auto", auto_check: "run_of_show_generated", helper_id: null, builtin_action: null, is_active: true },
    ],
    error: null,
  },
  workflow_rules: { data: [{ id: "r1", workflow_id: wfId, priority: 1000, is_active: true }], error: null },
  event_step_status: { data: [], error: null },
  run_of_show_jobs: { data: { id: "ros1" }, error: null },
};

describe("legacyChecklistVisible (flag off must match today's page)", () => {
  it("shows for leads and pending, hides for booked and no status", () => {
    assert.equal(legacyChecklistVisible(leads), true);
    assert.equal(legacyChecklistVisible(pending), true);
    assert.equal(legacyChecklistVisible(booked), false);
    assert.equal(legacyChecklistVisible(null), false);
  });

  it("still shows for a status flagged both leads and lost (Ghost Lead in prod)", () => {
    assert.equal(legacyChecklistVisible(ghostLead), true);
  });
});

describe("loadWorkflowBundleForEvent", () => {
  it("flag off: legacy result and no extra queries", async () => {
    const calls: string[] = [];
    const out = await loadWorkflowBundleForEvent(
      fakeSupabase(seeded, calls),
      args({ settings: { workflows_enabled: false }, event: { id: "ev1", status: ghostLead } }),
    );
    assert.deepEqual(out, { enabled: false, view: null, showLegacyChecklist: true });
    assert.deepEqual(calls, []);
  });

  it("before migration 00257 (settings row unreadable): legacy, no queries", async () => {
    const calls: string[] = [];
    const out = await loadWorkflowBundleForEvent(fakeSupabase(seeded, calls), args({ settings: null, event: { id: "ev1", status: booked } }));
    assert.deepEqual(out, { enabled: false, view: null, showLegacyChecklist: false });
    assert.deepEqual(calls, []);
  });

  it("flag on: resolves workflow, stage, auto-check and primary helper", async () => {
    const out = await loadWorkflowBundleForEvent(fakeSupabase(seeded), args());
    assert.equal(out.enabled, true);
    assert.equal(out.showLegacyChecklist, false);
    assert.equal(out.view?.workflow.id, wfId);
    assert.equal(out.view?.currentStage?.id, "booked");
    assert.equal(out.view?.primaryHelperId, "h1");
    assert.equal(out.view?.steps[0]?.done, true);
    assert.match(out.todayYmd ?? "", /^\d{4}-\d{2}-\d{2}$/);
  });

  it("flag on but a workflow table errors: falls back to legacy", async () => {
    const out = await loadWorkflowBundleForEvent(
      fakeSupabase({ ...seeded, workflow_stages: { data: null, error: { message: "relation does not exist" } } }),
      args({ event: { id: "ev1", status: pending } }),
    );
    assert.deepEqual(out, { enabled: false, view: null, showLegacyChecklist: true });
  });

  it("flag on but the client throws: falls back to legacy", async () => {
    const out = await loadWorkflowBundleForEvent(fakeSupabase(seeded, [], "workflow_rules"), args({ event: { id: "ev1", status: leads } }));
    assert.deepEqual(out, { enabled: false, view: null, showLegacyChecklist: true });
  });

  it("flag on with no workflows seeded: keeps the legacy banner", async () => {
    const out = await loadWorkflowBundleForEvent(
      fakeSupabase({ ...seeded, workflows: { data: [], error: null }, workflow_rules: { data: [], error: null } }),
      args({ event: { id: "ev1", status: leads } }),
    );
    assert.deepEqual(out, { enabled: false, view: null, showLegacyChecklist: true });
  });
});
