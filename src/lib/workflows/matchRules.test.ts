import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { matchWorkflowRule, resolveWorkflowIdForEvent } from "./matchRules.ts";
import type { WorkflowRuleRow } from "./types.ts";

function rule(over: Partial<WorkflowRuleRow> & Pick<WorkflowRuleRow, "id" | "workflow_id" | "priority">): WorkflowRuleRow {
  return {
    event_type_id: null,
    venue_id: null,
    package_id: null,
    package_category_id: null,
    inquiry_source_id: null,
    is_active: true,
    ...over,
  };
}

const VILLA = "venue-villa";
const CAT = "cat-villa";
const CORP = "type-corp";

const rules: WorkflowRuleRow[] = [
  rule({ id: "r1", workflow_id: "wf-villa", priority: 10, venue_id: VILLA }),
  rule({ id: "r2", workflow_id: "wf-villa", priority: 20, package_category_id: CAT }),
  rule({ id: "r3", workflow_id: "wf-corp", priority: 30, event_type_id: CORP }),
  rule({ id: "r4", workflow_id: "wf-std", priority: 1000 }),
];

describe("matchWorkflowRule", () => {
  it("matches Villa venue before the default", () => {
    const m = matchWorkflowRule(rules, {
      venue_id: VILLA,
      event_type_id: "wedding",
      package_id: null,
      package_category_id: null,
      inquiry_source_id: null,
    });
    assert.equal(m?.workflow_id, "wf-villa");
    assert.equal(m?.priority, 10);
  });

  it("matches package category when venue does not", () => {
    const m = matchWorkflowRule(rules, {
      venue_id: "other-venue",
      event_type_id: "wedding",
      package_id: "p1",
      package_category_id: CAT,
      inquiry_source_id: null,
    });
    assert.equal(m?.workflow_id, "wf-villa");
    assert.equal(m?.priority, 20);
  });

  it("matches Corporate by event type", () => {
    const m = matchWorkflowRule(rules, {
      venue_id: null,
      event_type_id: CORP,
      package_id: null,
      package_category_id: null,
      inquiry_source_id: null,
    });
    assert.equal(m?.workflow_id, "wf-corp");
  });

  it("falls through to the empty-condition default", () => {
    const m = matchWorkflowRule(rules, {
      venue_id: null,
      event_type_id: "wedding",
      package_id: null,
      package_category_id: null,
      inquiry_source_id: null,
    });
    assert.equal(m?.workflow_id, "wf-std");
    assert.equal(m?.priority, 1000);
  });

  it("skips inactive rules", () => {
    const m = matchWorkflowRule(
      [rule({ id: "x", workflow_id: "wf-villa", priority: 5, venue_id: VILLA, is_active: false }), ...rules],
      {
        venue_id: VILLA,
        event_type_id: null,
        package_id: null,
        package_category_id: null,
        inquiry_source_id: null,
      },
    );
    assert.equal(m?.priority, 10);
  });
});

describe("resolveWorkflowIdForEvent", () => {
  it("honors manual override", () => {
    const id = resolveWorkflowIdForEvent({
      eventWorkflowId: "wf-manual",
      workflowOverride: true,
      rules,
      input: {
        venue_id: VILLA,
        event_type_id: null,
        package_id: null,
        package_category_id: null,
        inquiry_source_id: null,
      },
      defaultWorkflowId: "wf-std",
    });
    assert.equal(id, "wf-manual");
  });

  it("uses rules when not overridden", () => {
    const id = resolveWorkflowIdForEvent({
      eventWorkflowId: null,
      workflowOverride: false,
      rules,
      input: {
        venue_id: VILLA,
        event_type_id: null,
        package_id: null,
        package_category_id: null,
        inquiry_source_id: null,
      },
      defaultWorkflowId: "wf-std",
    });
    assert.equal(id, "wf-villa");
  });
});
