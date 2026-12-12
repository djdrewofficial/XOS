import type { SupabaseClient } from "@supabase/supabase-js";
import { readPayerModelFlag } from "./flag";
import type { BillingPartner, BillingPayerRule, PayerMode, ResolveContext } from "./types";

export type PayerRuleBook = { rules: BillingPayerRule[]; partners: BillingPartner[] };

export async function loadPayerModelFlag(sb: SupabaseClient): Promise<boolean> {
  const { data, error } = await sb.from("company_settings").select("payer_model_enabled").eq("id", true).maybeSingle();
  return readPayerModelFlag(data as { payer_model_enabled?: boolean | null } | null, error);
}

/** Active rules + partners. Throws on error so a missing table never silently resolves everything to client. */
export async function loadPayerRuleBook(sb: SupabaseClient): Promise<PayerRuleBook> {
  const [rules, partners] = await Promise.all([
    sb.from("billing_payer_rules").select("*").eq("is_active", true).order("priority"),
    sb.from("billing_partners").select("*").eq("is_active", true),
  ]);
  if (rules.error) throw new Error(rules.error.message);
  if (partners.error) throw new Error(partners.error.message);
  return { rules: (rules.data ?? []) as BillingPayerRule[], partners: (partners.data ?? []) as BillingPartner[] };
}

export type ResolveEventFacts = {
  id: string;
  venue_id?: string | null;
  inquiry_source_id?: string | null;
  event_date?: string | null;
  package_id?: string | null;
  payer_mode?: string | null;
};

export function buildResolveContext(
  event: ResolveEventFacts,
  book: PayerRuleBook,
  extra: { packageCategoryId?: string | null; addonCategories?: Record<string, string | null> } = {},
): ResolveContext {
  return {
    eventId: event.id,
    venueId: event.venue_id ?? null,
    inquirySourceId: event.inquiry_source_id ?? null,
    eventDate: event.event_date ?? null,
    packageId: event.package_id ?? null,
    packageCategoryId: extra.packageCategoryId ?? null,
    payerMode: (event.payer_mode as PayerMode | null) ?? "auto",
    addonCategories: extra.addonCategories ?? {},
    rules: book.rules,
    partners: book.partners,
  };
}

/** Resolve context for one event, with the categories of its add-ons. Empty when the flag is off. */
export async function loadPayerResolveContext(
  admin: SupabaseClient,
  eventId: string,
  opts: { extraAddonIds?: string[]; extraPackageIds?: string[] } = {},
): Promise<{ enabled: boolean; ctx: ResolveContext | null }> {
  const enabled = await loadPayerModelFlag(admin);
  if (!enabled) return { enabled: false, ctx: null };

  const { data: event, error } = await admin
    .from("events")
    .select("id, venue_id, inquiry_source_id, event_date, package_id, payer_mode")
    .eq("id", eventId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!event) return { enabled: true, ctx: null };

  const { data: lines } = await admin.from("event_addons").select("addon_id").eq("event_id", eventId);
  const addonIds = [
    ...new Set([...(lines ?? []).map((l) => l.addon_id as string | null), ...(opts.extraAddonIds ?? [])].filter(Boolean)),
  ] as string[];
  const packageIds = [
    ...new Set([event.package_id as string | null, ...(opts.extraPackageIds ?? [])].filter(Boolean)),
  ] as string[];

  const [book, addonCats, pkgCats] = await Promise.all([
    loadPayerRuleBook(admin),
    addonIds.length ? admin.from("addons").select("id, category_id").in("id", addonIds) : Promise.resolve({ data: [] }),
    packageIds.length ? admin.from("packages").select("id, category_id").in("id", packageIds) : Promise.resolve({ data: [] }),
  ]);
  const addonCategories: Record<string, string | null> = {};
  for (const a of (addonCats.data ?? []) as Array<{ id: string; category_id: string | null }>) addonCategories[a.id] = a.category_id ?? null;
  const packageCategories: Record<string, string | null> = {};
  for (const p of (pkgCats.data ?? []) as Array<{ id: string; category_id: string | null }>) packageCategories[p.id] = p.category_id ?? null;

  const ctx = buildResolveContext(event as ResolveEventFacts, book, {
    packageCategoryId: event.package_id ? (packageCategories[event.package_id as string] ?? null) : null,
    addonCategories,
  });
  ctx.packageCategories = packageCategories;
  return { enabled: true, ctx };
}
