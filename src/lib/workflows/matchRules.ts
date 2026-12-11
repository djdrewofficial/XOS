import type { WorkflowRuleRow } from "./types";

export type RuleMatchInput = {
  event_type_id: string | null;
  venue_id: string | null;
  package_id: string | null;
  package_category_id: string | null;
  inquiry_source_id: string | null;
};

/**
 * First matching rule by ascending priority wins.
 * Null condition columns are wildcards. A fully-null rule is the default fallback.
 */
export function matchWorkflowRule(
  rules: WorkflowRuleRow[],
  input: RuleMatchInput,
): WorkflowRuleRow | null {
  const active = rules
    .filter((r) => r.is_active)
    .slice()
    .sort((a, b) => a.priority - b.priority);

  for (const rule of active) {
    if (rule.event_type_id && rule.event_type_id !== input.event_type_id) continue;
    if (rule.venue_id && rule.venue_id !== input.venue_id) continue;
    if (rule.package_id && rule.package_id !== input.package_id) continue;
    if (rule.package_category_id && rule.package_category_id !== input.package_category_id) continue;
    if (rule.inquiry_source_id && rule.inquiry_source_id !== input.inquiry_source_id) continue;
    return rule;
  }
  return null;
}

export function resolveWorkflowIdForEvent(args: {
  eventWorkflowId: string | null;
  workflowOverride: boolean;
  rules: WorkflowRuleRow[];
  input: RuleMatchInput;
  defaultWorkflowId: string | null;
}): string | null {
  if (args.workflowOverride && args.eventWorkflowId) return args.eventWorkflowId;
  const matched = matchWorkflowRule(args.rules, args.input);
  if (matched) return matched.workflow_id;
  if (args.eventWorkflowId) return args.eventWorkflowId;
  return args.defaultWorkflowId;
}
