import type { DryRunRow, DryRunSummary, Payer } from "./types";

export type LegacyHiddenEvent = {
  id: string;
  name: string | null;
  venueId: string | null;
  venueName: string | null;
  packageAmount: number;
  packagePayer: string | null;
  addons: Array<{ id: string; name: string | null; amount: number; payer: string | null }>;
  payments: Array<{ id: string; method: string | null; amount: number; payer: string | null; deletedAt?: string | null }>;
};

/** Pure dry-run report — same sections as public.payer_model_dry_run(). */
export function buildDryRunReport(input: {
  events: LegacyHiddenEvent[];
  billingPartnerVenueIds: Set<string>;
}): DryRunSummary {
  const rows: DryRunRow[] = [];

  for (const e of input.events) {
    const atPartner = !!(e.venueId && input.billingPartnerVenueIds.has(e.venueId));

    if (!e.packagePayer) {
      rows.push({
        section: "venue_paid_package",
        eventId: e.id,
        eventName: e.name,
        detail: "Package would be tagged venue (legacy venue-paid)",
        proposedPayer: "venue",
        amount: e.packageAmount,
      });
    }

    for (const a of e.addons) {
      if (a.payer) continue;
      rows.push({
        section: "venue_paid_addon_client",
        eventId: e.id,
        eventName: e.name,
        detail: `Add-on ${a.name ?? a.id} would be tagged client`,
        proposedPayer: "client",
        amount: a.amount,
      });
    }

    for (const p of e.payments) {
      if (p.deletedAt || p.payer) continue;
      const method = (p.method ?? "").trim().toLowerCase();
      if (method === "check") {
        rows.push({
          section: "check_payment_venue",
          eventId: e.id,
          eventName: e.name,
          detail: `Check payment ${p.id} would be tagged venue`,
          proposedPayer: "venue",
          amount: p.amount,
        });
      } else if (["zelle", "paypal", "stripe", "card", "credit card", "credit_card"].includes(method)) {
        rows.push({
          section: "electronic_payment_client",
          eventId: e.id,
          eventName: e.name,
          detail: `${p.method} payment ${p.id} would be tagged client`,
          proposedPayer: "client",
          amount: p.amount,
        });
      } else if (method === "cash") {
        rows.push({
          section: "cash_review",
          eventId: e.id,
          eventName: e.name,
          detail: `Cash payment ${p.id} needs review`,
          proposedPayer: null,
          amount: p.amount,
        });
      }
    }

    if (!atPartner) {
      rows.push({
        section: "odd_venue_review",
        eventId: e.id,
        eventName: e.name,
        detail: `Venue-paid flag but venue is ${e.venueName ?? "(none)"} — review`,
        proposedPayer: null,
        amount: null,
      });
    }
  }

  const counts: Record<string, number> = {};
  for (const r of rows) {
    counts[r.section] = (counts[r.section] ?? 0) + 1;
  }
  return { counts, rows };
}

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
    amount: number | null;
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
