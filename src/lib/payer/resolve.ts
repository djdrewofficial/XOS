import type {
  BillingPartner,
  BillingPayerRule,
  LineKind,
  Payer,
  PayerSource,
  ResolveContext,
  ResolveResult,
} from "./types";

function dateOnly(iso: string | null | undefined): string | null {
  if (!iso) return null;
  return iso.slice(0, 10);
}

function ruleActiveOn(rule: BillingPayerRule, eventDate: string | null): boolean {
  if (!rule.is_active) return false;
  const d = eventDate ?? new Date().toISOString().slice(0, 10);
  if (rule.effective_from && rule.effective_from > d) return false;
  if (rule.effective_to && rule.effective_to < d) return false;
  return true;
}

function lineKindMatches(ruleKind: LineKind, want: LineKind): boolean {
  if (ruleKind === "any" || ruleKind === want) return true;
  if (ruleKind === "fees" && (want === "overtime" || want === "travel" || want === "setup_fee" || want === "fees")) {
    return true;
  }
  return false;
}

/** Pure rule matcher — mirrors public.resolve_line_payer. */
export function resolveLinePayer(
  ctx: ResolveContext,
  lineKind: LineKind,
  itemId: string | null = null,
): ResolveResult {
  const mode = ctx.payerMode ?? "auto";
  if (mode === "client_all") {
    return { payer: "client", billingPartnerId: null, ruleId: null, ruleNotes: "event payer_mode=client_all", source: "rule" };
  }
  if (mode === "venue_all") {
    const partner = ctx.partners.find((p) => p.is_active && p.venue_id && p.venue_id === ctx.venueId) ?? null;
    return {
      payer: "venue",
      billingPartnerId: partner?.id ?? null,
      ruleId: null,
      ruleNotes: "event payer_mode=venue_all",
      source: "rule",
    };
  }

  const eventDate = dateOnly(ctx.eventDate);
  const packageId = itemId && lineKind === "package" ? itemId : ctx.packageId;
  const packageCategoryId =
    packageId && packageId !== ctx.packageId
      ? (ctx.packageCategories?.[packageId] ?? null)
      : ctx.packageCategoryId;
  const addonCategoryId =
    lineKind === "addon" && itemId && ctx.addonCategories && itemId in ctx.addonCategories
      ? ctx.addonCategories[itemId]
      : (ctx.addonCategoryId ?? null);
  const activePartners = new Set(ctx.partners.filter((p) => p.is_active).map((p) => p.id));
  const sorted = [...ctx.rules]
    .filter((r) => activePartners.has(r.billing_partner_id))
    .filter((r) => ruleActiveOn(r, eventDate))
    .filter((r) => r.venue_id == null || r.venue_id === ctx.venueId)
    .filter((r) => r.inquiry_source_id == null || r.inquiry_source_id === ctx.inquirySourceId)
    .filter((r) => lineKindMatches(r.line_kind, lineKind))
    .filter((r) => {
      if (r.package_id == null) return true;
      return lineKind === "package" && r.package_id === packageId;
    })
    .filter((r) => {
      if (r.package_category_id == null) return true;
      return lineKind === "package" && r.package_category_id === packageCategoryId;
    })
    .filter((r) => {
      if (r.addon_id == null) return true;
      return lineKind === "addon" && r.addon_id === itemId;
    })
    .filter((r) => {
      if (r.addon_category_id == null) return true;
      return lineKind === "addon" && r.addon_category_id === addonCategoryId;
    })
    .sort(
      (a, b) =>
        a.priority - b.priority ||
        (a.created_at ?? "").localeCompare(b.created_at ?? "") ||
        a.id.localeCompare(b.id),
    );

  const hit = sorted[0];
  if (!hit) {
    return { payer: "client", billingPartnerId: null, ruleId: null, ruleNotes: "default client", source: "rule" };
  }
  return {
    payer: hit.payer,
    billingPartnerId: hit.payer === "venue" ? hit.billing_partner_id : null,
    ruleId: hit.id,
    ruleNotes: hit.notes ?? "matched rule",
    source: "rule",
  };
}

/**
 * Effective payer for a stored line. Override wins; stored tag wins; else rules
 * at read time (so untagged pre-backfill rows still display correctly).
 */
export function effectivePayer(input: {
  storedPayer: Payer | null | undefined;
  payerSource: PayerSource | null | undefined;
  ctx: ResolveContext;
  lineKind: LineKind;
  itemId?: string | null;
}): ResolveResult {
  if (input.payerSource === "override" && (input.storedPayer === "client" || input.storedPayer === "venue")) {
    return {
      payer: input.storedPayer,
      billingPartnerId: null,
      ruleId: null,
      ruleNotes: "manual override",
      source: "override",
    };
  }
  if (input.storedPayer === "client" || input.storedPayer === "venue") {
    const source: PayerSource =
      input.payerSource === "backfill" ? "backfill" : input.payerSource === "auto" ? "auto" : "rule";
    return {
      payer: input.storedPayer,
      billingPartnerId: null,
      ruleId: null,
      ruleNotes: source === "backfill" ? "backfill" : source === "auto" ? "auto" : "stored",
      source,
    };
  }
  return resolveLinePayer(input.ctx, input.lineKind, input.itemId ?? null);
}

/** True when an explicit payer override disagrees with the rule. */
export function overrideConflictsWithRule(rulePayer: Payer, requested: Payer): boolean {
  return rulePayer !== requested;
}

export function partnerForVenue(
  partners: BillingPartner[],
  venueId: string | null | undefined,
): BillingPartner | null {
  if (!venueId) return null;
  return partners.find((p) => p.is_active && p.venue_id === venueId) ?? null;
}
