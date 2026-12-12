import type { DryRunRow, DryRunSummary, Payer } from "./types";

/** Section keys returned by payer_model_dry_run() (migration 00261). */
export const DRY_RUN_SECTION_LABELS: Record<string, string> = {
  venue_paid_package: "Packages at a billing-partner venue → tag venue",
  venue_paid_fees_client: "Fees at a billing-partner venue → tag client",
  venue_paid_addon_client: "Add-ons on venue-paid events → tag client",
  check_payment_venue: "Check payments at a billing-partner venue → tag venue",
  electronic_payment_client: "Electronic payments (Zelle / PayPal / Stripe / card) → tag client",
  cash_review: "Cash payments — review by hand",
  check_review_no_partner: "Checks on venue-paid events with no billing partner — review",
  odd_venue_review: "Venue-paid events at a venue with no billing partner — review",
  partner_venue_unflagged_review: "Billing-partner venue but venue_pays_dj is off — review",
  venue_paid_schedule_review: "Payment schedules on venue-paid events — review",
};

export function summarizeDryRunPayers(rows: DryRunRow[]): { venue: number; client: number; review: number } {
  let venue = 0;
  let client = 0;
  let review = 0;
  for (const r of rows) {
    if (r.proposedPayer === "venue") venue += 1;
    else if (r.proposedPayer === "client") client += 1;
    else review += 1;
  }
  return { venue, client, review };
}

export function mapSqlDryRunRows(
  rows: Array<{
    section: string;
    event_id: string;
    event_name: string | null;
    detail: string;
    proposed_payer: string | null;
    amount: number | string | null;
  }>,
): DryRunSummary {
  const mapped: DryRunRow[] = rows.map((r) => ({
    section: r.section,
    eventId: r.event_id,
    eventName: r.event_name,
    detail: r.detail,
    proposedPayer: (r.proposed_payer as Payer | null) ?? null,
    amount: r.amount == null ? null : Number(r.amount),
  }));
  const counts: Record<string, number> = {};
  for (const r of mapped) counts[r.section] = (counts[r.section] ?? 0) + 1;
  return { counts, rows: mapped };
}
