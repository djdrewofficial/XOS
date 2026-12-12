import type { SupabaseClient } from "@supabase/supabase-js";
import { readPayerModelFlag } from "./flag";
import type { BillingPartner, BillingPayerRule, ResolveContext } from "./types";

/** Load resolve context for an event (rules + partners). Empty when flag off. */
export async function loadPayerResolveContext(
  admin: SupabaseClient,
  eventId: string,
): Promise<{ enabled: boolean; ctx: ResolveContext | null }> {
  const flag = await admin.from("company_settings").select("payer_model_enabled").eq("id", true).maybeSingle();
  const enabled = readPayerModelFlag(
    flag.data as { payer_model_enabled?: boolean } | null,
    flag.error,
  );
  if (!enabled) return { enabled: false, ctx: null };

  const { data: event } = await admin
    .from("events")
    .select("id, venue_id, inquiry_source_id, event_date, package_id, payer_mode, package:packages(category_id)")
    .eq("id", eventId)
    .maybeSingle();
  if (!event) return { enabled: true, ctx: null };

  const [{ data: rules }, { data: partners }] = await Promise.all([
    admin.from("billing_payer_rules").select("*").eq("is_active", true).order("priority"),
    admin.from("billing_partners").select("*").eq("is_active", true),
  ]);

  const pkg = event.package as { category_id?: string | null } | null;
  return {
    enabled: true,
    ctx: {
      eventId,
      venueId: (event.venue_id as string | null) ?? null,
      inquirySourceId: (event.inquiry_source_id as string | null) ?? null,
      eventDate: (event.event_date as string | null) ?? null,
      packageId: (event.package_id as string | null) ?? null,
      packageCategoryId: pkg?.category_id ?? null,
      payerMode: ((event as { payer_mode?: string }).payer_mode as "auto" | "client_all" | "venue_all") ?? "auto",
      rules: (rules ?? []) as BillingPayerRule[],
      partners: (partners ?? []) as BillingPartner[],
    },
  };
}
