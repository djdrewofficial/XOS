/**
 * Pure helpers for MCP payer tools (office.ts).
 * Keep side-effect-free so unit tests cover confirm gating and PO payloads.
 */

import { overrideConflictsWithRule, resolveLinePayer } from "./resolve";
import { clientBalance, venueBalance } from "./balances";
import type {
  BalanceByPayer,
  LineKind,
  Payer,
  PayerSource,
  ResolveContext,
  ResolveResult,
} from "./types";

export type PayerArg = Payer;

/** When the flag is off, strip every payer-related MCP argument. */
export function ignorePayerArgsWhenFlagOff<T extends Record<string, unknown>>(
  enabled: boolean,
  args: T,
): T {
  if (enabled) return args;
  const next = { ...args };
  delete next.payer;
  delete next.payer_reason;
  delete next.package_payer;
  delete next.package_payer_reason;
  delete next.fees_payer;
  delete next.fees_payer_reason;
  delete next.billing_partner_id;
  delete next.confirm;
  return next;
}

export function parsePayerArg(value: unknown): Payer | null {
  if (value === "client" || value === "venue") return value;
  return null;
}

export type PayerOverrideGate = {
  /** Apply an explicit payer on the write. */
  apply: boolean;
  isOverride: boolean;
  payer: Payer | null;
  source: PayerSource | null;
  error: string | null;
};

/**
 * Decide whether an optional MCP payer may be applied.
 * Flag off / no payer → ignore. Matching rule → apply as rule. Conflict →
 * require confirm:true + reason.
 */
export function gateMcpPayerOverride(input: {
  enabled: boolean;
  requested: Payer | null;
  rulePayer: Payer;
  reason: string | null | undefined;
  confirm: boolean;
}): PayerOverrideGate {
  if (!input.enabled || !input.requested) {
    return { apply: false, isOverride: false, payer: null, source: null, error: null };
  }
  const conflicts = overrideConflictsWithRule(input.rulePayer, input.requested);
  if (!conflicts) {
    return {
      apply: true,
      isOverride: false,
      payer: input.requested,
      source: "rule",
      error: null,
    };
  }
  const reason = (input.reason ?? "").trim();
  if (!reason) {
    return {
      apply: false,
      isOverride: true,
      payer: input.requested,
      source: null,
      error: `payer_reason is required when overriding the rule (rule says ${input.rulePayer}, you asked for ${input.requested}).`,
    };
  }
  if (!input.confirm) {
    return {
      apply: false,
      isOverride: true,
      payer: input.requested,
      source: null,
      error: `Payer override conflicts with rule (rule says ${input.rulePayer}). Set confirm:true and payer_reason to proceed.`,
    };
  }
  return {
    apply: true,
    isOverride: true,
    payer: input.requested,
    source: "override",
    error: null,
  };
}

export function addonLinePayload(input: {
  eventAddonId: string;
  addonId: string;
  quantity: number;
  price: number;
  resolved: ResolveResult;
}): {
  ok: true;
  event_addon_id: string;
  addon_id: string;
  quantity: number;
  price: number;
  payer: Payer;
  payer_source: PayerSource;
  rule: string | null;
  billing_partner_id: string | null;
} {
  return {
    ok: true,
    event_addon_id: input.eventAddonId,
    addon_id: input.addonId,
    quantity: input.quantity,
    price: input.price,
    payer: input.resolved.payer,
    payer_source: input.resolved.source,
    rule: input.resolved.ruleNotes,
    billing_partner_id: input.resolved.billingPartnerId,
  };
}

export type PurchaseOrderLinePayload = {
  kind: "package" | "addon";
  event_addon_id?: string | null;
  addon_id?: string | null;
  package_id?: string | null;
  quantity?: number;
  price: number;
  payer: Payer;
  payer_source: PayerSource;
  rule: string | null;
  billing_partner_id: string | null;
};

/** Pure PO tool result builder — covered by mcpPayer.test.ts. */
export function buildPurchaseOrderPayload(input: {
  billingOrderId: string;
  poNumber: string;
  eventId: string;
  lines: PurchaseOrderLinePayload[];
  balances: BalanceByPayer[];
}) {
  return {
    ok: true as const,
    billing_order_id: input.billingOrderId,
    po_number: input.poNumber,
    event_id: input.eventId,
    lines: input.lines,
    balances: {
      client: clientBalance(input.balances),
      venue: venueBalance(input.balances),
      by_payer: input.balances,
    },
  };
}

export function overrideLogAction(input: {
  lineLabel: string;
  from: Payer;
  to: Payer;
  reason: string;
}): string {
  return `Payer override on ${input.lineLabel}: ${input.from} → ${input.to} (${input.reason})`.slice(0, 500);
}

/** Preview / gate for an MCP payer override (used by payerTools). */
export function mcpPayerOverridePreview(input: {
  ctx: ResolveContext;
  lineKind: LineKind;
  itemId: string | null;
  requestedPayer: Payer;
  reason: string | null | undefined;
}): {
  needsConfirm: boolean;
  rule: ResolveResult;
  message: string;
  reasonRequired: boolean;
} {
  const rule = resolveLinePayer(input.ctx, input.lineKind, input.itemId);
  const conflicts = overrideConflictsWithRule(rule.payer, input.requestedPayer);
  const reasonMissing = !input.reason || !String(input.reason).trim();
  return {
    needsConfirm: conflicts,
    rule,
    reasonRequired: conflicts,
    message: conflicts
      ? `Rule says ${rule.payer}${rule.ruleNotes ? ` (${rule.ruleNotes})` : ""}, you asked for ${input.requestedPayer}${
          reasonMissing ? ". Provide payer_reason." : ""
        }`
      : `Payer ${input.requestedPayer} matches the rule`,
  };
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

export function resolvePurchaseOrderLines(
  ctx: ResolveContext,
  lines: PurchaseOrderLineInput[],
): Array<PurchaseOrderLineInput & { payer: Payer; payer_source: PayerSource; rule: string | null; needsConfirm: boolean }> {
  return lines.map((line) => {
    const rule = resolveLinePayer(ctx, line.kind, line.itemId);
    const requested = line.requestedPayer ?? null;
    const conflicts = Boolean(requested && overrideConflictsWithRule(rule.payer, requested));
    const payer = requested ?? rule.payer;
    return {
      ...line,
      payer,
      payer_source: conflicts ? "override" : "rule",
      rule: rule.ruleNotes,
      needsConfirm: conflicts,
    };
  });
}

export function purchaseOrderNeedsConfirm(lines: PurchaseOrderLineInput[], ctx: ResolveContext): boolean {
  return resolvePurchaseOrderLines(ctx, lines).some((l) => l.needsConfirm);
}
