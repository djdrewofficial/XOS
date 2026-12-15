/**
 * Client vs venue balances for workflow auto-checks and next-step copy.
 * When payer model is off (or balances unset), fall back to overall balance_due.
 */
import type { WorkflowEventFacts } from "./types";

const EPS = 0.009;

export function clientOwesAmount(event: WorkflowEventFacts): number {
  if (event.payer_model_on && event.client_balance != null) {
    return Math.max(0, Number(event.client_balance) || 0);
  }
  return Math.max(0, Number(event.balance_due) || 0);
}

export function venueOwesAmount(event: WorkflowEventFacts): number {
  if (!event.payer_model_on || event.venue_balance == null) return 0;
  return Math.max(0, Number(event.venue_balance) || 0);
}

export function venueLabelForSteps(event: WorkflowEventFacts): string {
  const label = (event.venue_label ?? "").trim();
  return label || "Venue";
}

export function clientBalanceCleared(event: WorkflowEventFacts): boolean {
  return clientOwesAmount(event) <= EPS;
}

export function venueBalanceOpen(event: WorkflowEventFacts): boolean {
  return venueOwesAmount(event) > EPS;
}

/** Pure copy-pay-link office step (manual, no auto-check) — hide when client owes $0 or past. */
export function isPureCopyPayLinkStep(step: {
  completion: string;
  auto_check: string | null;
  builtin_action: string | null;
  name?: string;
}): boolean {
  if (step.builtin_action !== "copy_pay_link") return false;
  if (step.completion !== "manual") return false;
  if (step.auto_check) return false;
  return true;
}
