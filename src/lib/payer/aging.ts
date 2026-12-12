import type { AgeBucket, ReceivableRow } from "./types";

const round2 = (n: number) => Math.round(n * 100) / 100;

function daysBetween(a: string, b: string): number {
  const ms = new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime();
  return Math.round(ms / 86_400_000);
}

/** Due date: event_date + terms_days (due after the event, net N). */
export function dueOnAfterEvent(eventDate: string | null | undefined, termsDays: number): string | null {
  if (!eventDate) return null;
  const d = new Date(`${eventDate.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() + Math.max(0, termsDays));
  return d.toISOString().slice(0, 10);
}

export function ageBucketFor(input: {
  openBalance: number;
  dueOn: string | null;
  today?: string;
}): { bucket: AgeBucket; daysPastDue: number } {
  if (input.openBalance <= 0.009) return { bucket: "paid", daysPastDue: 0 };
  const today = input.today ?? new Date().toISOString().slice(0, 10);
  if (!input.dueOn || input.dueOn >= today) return { bucket: "not_due", daysPastDue: 0 };
  const days = daysBetween(input.dueOn, today);
  if (days <= 30) return { bucket: "1_30", daysPastDue: days };
  if (days <= 60) return { bucket: "31_60", daysPastDue: days };
  return { bucket: "60_plus", daysPastDue: days };
}

export function buildReceivableRow(input: {
  billingPartnerId: string;
  partnerName: string;
  eventId: string;
  eventName: string;
  eventDate: string | null;
  termsDays: number;
  poNumber?: string | null;
  amount: number;
  paid: number;
  today?: string;
}): ReceivableRow {
  const openBalance = round2(input.amount - input.paid);
  const dueOn = dueOnAfterEvent(input.eventDate, input.termsDays);
  const { bucket, daysPastDue } = ageBucketFor({ openBalance, dueOn, today: input.today });
  return {
    billingPartnerId: input.billingPartnerId,
    partnerName: input.partnerName,
    eventId: input.eventId,
    eventName: input.eventName,
    eventDate: input.eventDate,
    dueOn,
    poNumber: input.poNumber ?? null,
    amount: round2(input.amount),
    paid: round2(input.paid),
    openBalance,
    ageBucket: bucket,
    daysPastDue,
  };
}

export function summarizeAging(rows: ReceivableRow[]): Record<AgeBucket, number> {
  const out: Record<AgeBucket, number> = {
    not_due: 0,
    "1_30": 0,
    "31_60": 0,
    "60_plus": 0,
    paid: 0,
  };
  for (const r of rows) {
    if (r.openBalance <= 0.009) continue;
    out[r.ageBucket] = round2(out[r.ageBucket] + r.openBalance);
  }
  return out;
}
