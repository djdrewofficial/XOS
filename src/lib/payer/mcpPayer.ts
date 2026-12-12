/**
 * Pure helpers for the MCP payer tools (payerTools.ts, payments_add).
 * Side-effect-free so unit tests cover override detection and log text.
 */

import { overrideConflictsWithRule, resolveLinePayer } from "./resolve";
import type { Payer, PayerSource, ResolveContext } from "./types";

export function parsePayerArg(value: unknown): Payer | null {
  if (value === "client" || value === "venue") return value;
  return null;
}

export function overrideLogAction(input: {
  lineLabel: string;
  from: Payer;
  to: Payer;
  reason: string;
}): string {
  return `Payer on ${input.lineLabel}: ${input.from} → ${input.to} (${input.reason})`.slice(0, 500);
}

export type PurchaseOrderLineInput = {
  kind: "package" | "addon";
  itemId: string;
  name: string;
  quantity: number;
  price: number;
  requestedPayer?: Payer | null;
  reason?: string | null;
};

/** Each PO line with its payer: the requested payer when given, else the rule's.
    needsConfirm marks lines that go against the rule (shown in the preview,
    and they require payer_reason). */
export function resolvePurchaseOrderLines(
  ctx: ResolveContext,
  lines: PurchaseOrderLineInput[],
): Array<PurchaseOrderLineInput & { payer: Payer; payer_source: PayerSource; rule: string | null; needsConfirm: boolean }> {
  return lines.map((line) => {
    const rule = resolveLinePayer(ctx, line.kind, line.itemId);
    const requested = line.requestedPayer ?? null;
    const conflicts = Boolean(requested && overrideConflictsWithRule(rule.payer, requested));
    return {
      ...line,
      payer: requested ?? rule.payer,
      payer_source: conflicts ? "override" : "rule",
      rule: rule.ruleNotes,
      needsConfirm: conflicts,
    };
  });
}
