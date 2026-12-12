import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { requireModule } from "@/lib/auth";
import { money } from "@/lib/types";
import SaveButton from "@/components/SaveButton";
import { readPayerModelFlag } from "@/lib/payer/flag";
import { buildReceivableRow, summarizeAging } from "@/lib/payer/aging";
import type { AgeBucket, ReceivableRow } from "@/lib/payer/types";
import { recordVenueCheck } from "./actions";

export const dynamic = "force-dynamic";

const BUCKET_LABEL: Record<AgeBucket, string> = {
  not_due: "Not due",
  "1_30": "1–30 days",
  "31_60": "31–60 days",
  "60_plus": "60+ days",
  paid: "Paid",
};

type ViewRow = {
  billing_partner_id: string;
  partner_name: string;
  event_id: string;
  event_name: string | null;
  event_date: string | null;
  due_on: string | null;
  po_number: string | null;
  amount: number;
  paid: number;
  open_balance: number;
  age_bucket: AgeBucket;
  days_past_due: number;
};

function fmtDate(d: string | null) {
  if (!d) return "—";
  return new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

async function loadReceivablesFallback(
  supabase: Awaited<ReturnType<typeof createClient>>,
): Promise<ReceivableRow[]> {
  const { data: partners } = await supabase
    .from("billing_partners")
    .select("id, name, venue_id, terms_days")
    .eq("is_active", true)
    .eq("kind", "venue");
  const active = (partners ?? []).filter((p) => p.venue_id);
  if (!active.length) return [];

  const venueIds = active.map((p) => p.venue_id as string);
  const { data: events } = await supabase
    .from("events")
    .select("id, name, event_date, venue_id")
    .in("venue_id", venueIds)
    .is("archived_at", null)
    .limit(2000);

  const rows: ReceivableRow[] = [];
  for (const p of active) {
    const partnerEvents = (events ?? []).filter((e) => e.venue_id === p.venue_id);
    for (const e of partnerEvents) {
      const { data: bals } = await supabase.rpc("event_balances_by_payer", { p_event_id: e.id });
      const venueBal = ((bals ?? []) as Array<{
        payer: string;
        billing_partner_id: string | null;
        charges: number;
        paid: number;
        balance: number;
      }>).find(
        (b) =>
          b.payer === "venue" &&
          (b.billing_partner_id == null || b.billing_partner_id === p.id) &&
          Number(b.balance) > 0.009,
      );
      if (!venueBal) continue;
      rows.push(
        buildReceivableRow({
          billingPartnerId: p.id,
          partnerName: p.name,
          eventId: e.id,
          eventName: e.name || "(unnamed)",
          eventDate: e.event_date,
          termsDays: p.terms_days ?? 0,
          amount: Number(venueBal.charges),
          paid: Number(venueBal.paid),
        }),
      );
    }
  }
  return rows;
}

export default async function VenueReceivablesPage() {
  await requireModule("payments", "view", { mode: "redirect" });
  const supabase = await createClient();

  const { data: settings, error: settingsErr } = await supabase
    .from("company_settings")
    .select("payer_model_enabled")
    .eq("id", true)
    .maybeSingle();
  const flagOn = readPayerModelFlag(settings, settingsErr);

  if (!flagOn) {
    return (
      <div className="max-w-3xl">
        <h1 className="page-title mb-1">Venue receivables</h1>
        <p className="mb-5 text-sm text-zinc-500">Open balances owed by billing partners (venues).</p>
        <div className="card p-6 text-sm text-zinc-600 dark:text-zinc-400">
          The Who pays feature flag is off. Turn it on under{" "}
          <Link href="/settings/billing-partners" className="font-semibold text-brand underline dark:text-brand-lighter">
            Settings → Billing partners
          </Link>{" "}
          to track venue receivables.
        </div>
      </div>
    );
  }

  let rows: ReceivableRow[] = [];
  const viewRes = await supabase
    .from("venue_receivables")
    .select("*")
    .order("due_on", { ascending: true });

  if (viewRes.error) {
    rows = await loadReceivablesFallback(supabase);
  } else {
    rows = ((viewRes.data ?? []) as ViewRow[]).map((r) => ({
      billingPartnerId: r.billing_partner_id,
      partnerName: r.partner_name,
      eventId: r.event_id,
      eventName: r.event_name || "(unnamed)",
      eventDate: r.event_date,
      dueOn: r.due_on,
      poNumber: r.po_number,
      amount: Number(r.amount),
      paid: Number(r.paid),
      openBalance: Number(r.open_balance),
      ageBucket: r.age_bucket,
      daysPastDue: Number(r.days_past_due ?? 0),
    }));
  }

  const aging = summarizeAging(rows);
  const openTotal = rows.reduce((s, r) => s + r.openBalance, 0);

  return (
    <div className="max-w-[1700px]">
      <h1 className="page-title mb-1">Venue receivables</h1>
      <p className="mb-4 text-sm text-zinc-500">
        Open venue balances by partner and event, aged by terms after the event date. Record a venue check below —
        it tags the payment as from the venue partner.
      </p>

      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-lg bg-amber-500/10 p-4 sm:col-span-2 lg:col-span-1">
          <div className="text-xs uppercase tracking-wide text-amber-700 dark:text-amber-300">Open total</div>
          <div className="text-2xl font-black text-amber-900 dark:text-amber-100">{money(openTotal)}</div>
        </div>
        {(["not_due", "1_30", "31_60", "60_plus"] as AgeBucket[]).map((b) => (
          <div key={b} className="rounded-lg bg-zinc-500/10 p-4">
            <div className="text-xs uppercase tracking-wide text-zinc-600 dark:text-zinc-300">{BUCKET_LABEL[b]}</div>
            <div className="text-xl font-black text-zinc-900 dark:text-white">{money(aging[b])}</div>
          </div>
        ))}
      </div>

      <div className="card mb-6 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="table-head">
            <tr>
              <th className="px-3 py-2 text-left">Partner</th>
              <th className="px-3 py-2 text-left">Event</th>
              <th className="px-3 py-2 text-left">Event date</th>
              <th className="px-3 py-2 text-left">Due</th>
              <th className="px-3 py-2 text-left">Age</th>
              <th className="px-3 py-2 text-right">Amount</th>
              <th className="px-3 py-2 text-right">Paid</th>
              <th className="px-3 py-2 text-right">Open</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.billingPartnerId}-${r.eventId}`} className="border-t border-zinc-100 dark:border-white/[0.06]">
                <td className="px-3 py-2">{r.partnerName}</td>
                <td className="px-3 py-2">
                  <Link href={`/events/${r.eventId}?tab=financials`} className="font-medium text-brand hover:underline dark:text-brand-lighter">
                    {r.eventName}
                  </Link>
                  {r.poNumber ? <div className="text-[11px] text-zinc-400">PO {r.poNumber}</div> : null}
                </td>
                <td className="px-3 py-2">{fmtDate(r.eventDate)}</td>
                <td className="px-3 py-2">{fmtDate(r.dueOn)}</td>
                <td className="px-3 py-2">
                  <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-600 dark:bg-white/10 dark:text-zinc-300">
                    {BUCKET_LABEL[r.ageBucket]}
                  </span>
                  {r.daysPastDue > 0 ? (
                    <span className="ml-1 text-[11px] text-zinc-400">{r.daysPastDue}d</span>
                  ) : null}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{money(r.amount)}</td>
                <td className="px-3 py-2 text-right tabular-nums text-emerald-600 dark:text-emerald-400">
                  {money(r.paid)}
                </td>
                <td className="px-3 py-2 text-right tabular-nums font-semibold">{money(r.openBalance)}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={8} className="px-3 py-8 text-center text-zinc-400">
                  No open venue balances.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="card p-5">
        <h2 className="card-title">Record venue check</h2>
        <p className="mb-3 text-xs text-zinc-500">
          Posts an approved payment with Received from = venue partner (method defaults to check).
        </p>
        <form action={recordVenueCheck} className="flex flex-wrap items-end gap-3">
          <div className="min-w-64 flex-1">
            <label className="label-xs">Receivable</label>
            <select name="receivable_key" required className="input w-full" defaultValue="">
              <option value="" disabled>
                — Pick an open receivable —
              </option>
              {rows.map((r) => (
                <option
                  key={`${r.eventId}-${r.billingPartnerId}`}
                  value={`${r.eventId}|${r.billingPartnerId}`}
                >
                  {r.partnerName} · {r.eventName} · {money(r.openBalance)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label-xs">Amount</label>
            <input type="number" step="0.01" name="amount" required className="input w-28" />
          </div>
          <div>
            <label className="label-xs">Method</label>
            <input name="method" defaultValue="check" className="input w-28" />
          </div>
          <div>
            <label className="label-xs">Paid date</label>
            <input type="date" name="paid_at" className="input w-40" />
          </div>
          <div className="min-w-40 flex-1">
            <label className="label-xs">Notes</label>
            <input name="notes" className="input w-full" placeholder="Optional" />
          </div>
          <SaveButton savedLabel="Recorded">Record check</SaveButton>
        </form>
        {rows.length === 0 && (
          <p className="mt-2 text-xs text-zinc-400">No open rows to record against.</p>
        )}
      </div>
    </div>
  );
}
