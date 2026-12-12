import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { getMe, requireModule } from "@/lib/auth";
import { canEditPayerModel } from "@/lib/payer/flag";
import { money } from "@/lib/types";

export const dynamic = "force-dynamic";

type DryRunRpcRow = {
  section: string;
  event_id: string;
  event_name: string | null;
  detail: string;
  proposed_payer: string | null;
  amount: number | null;
};

const SECTION_LABELS: Record<string, string> = {
  venue_paid_package: "Venue-paid packages → tag venue",
  venue_paid_addon_client: "Add-ons on venue-paid → tag client",
  check_payment_venue: "Check payments → tag venue",
  electronic_payment_client: "Electronic payments → tag client",
  cash_review: "Cash payments needing review",
  odd_venue_review: "Odd venue / review",
};

export default async function PayerModelDryRunPage() {
  await requireModule("settings", "view", { mode: "redirect" });
  if (!canEditPayerModel(await getMe())) {
    return (
      <div className="max-w-3xl">
        <h1 className="page-title mb-5">Payer model dry-run</h1>
        <div className="card p-6 text-sm text-zinc-600 dark:text-zinc-400">
          Only the owner or an admin can run the dry-run report.
        </div>
      </div>
    );
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("payer_model_dry_run");

  if (error) {
    const missing =
      error.code === "42883" ||
      /does not exist|schema cache/i.test(error.message ?? "");
    return (
      <div className="max-w-3xl">
        <div className="mb-1 text-xs text-zinc-400">
          <Link href="/settings/billing-partners" className="hover:text-brand">
            Billing partners
          </Link>{" "}
          / Dry-run
        </div>
        <h1 className="page-title mb-5">Payer model dry-run</h1>
        <div className="card p-6 text-sm text-zinc-600 dark:text-zinc-400">
          {missing ? (
            <>
              <p className="mb-2 font-semibold text-zinc-800 dark:text-zinc-200">One-time setup needed</p>
              <p>
                Apply migration{" "}
                <code className="rounded bg-black/5 px-1.5 py-0.5 dark:bg-white/10">00261_payer_model.sql</code> first.
                This page only calls{" "}
                <code className="rounded bg-black/5 px-1.5 py-0.5 dark:bg-white/10">payer_model_dry_run()</code> and never
                writes.
              </p>
            </>
          ) : (
            <p>{error.message}</p>
          )}
        </div>
      </div>
    );
  }

  const rows = (data ?? []) as DryRunRpcRow[];
  const counts: Record<string, number> = {};
  for (const r of rows) {
    counts[r.section] = (counts[r.section] ?? 0) + 1;
  }
  const sections = Object.keys(counts).sort();

  return (
    <div className="max-w-5xl">
      <div className="mb-1 text-xs text-zinc-400">
        <Link href="/settings/billing-partners" className="hover:text-brand">
          Billing partners
        </Link>{" "}
        / Dry-run
      </div>
      <h1 className="page-title mb-1">Payer model dry-run</h1>
      <p className="mb-5 text-sm text-zinc-500">
        Read-only preview of what a backfill would tag. Nothing is written. {rows.length} row
        {rows.length === 1 ? "" : "s"} total.
      </p>

      <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {sections.length === 0 && (
          <div className="card p-4 text-sm text-zinc-500">No untagged rows — nothing to propose.</div>
        )}
        {sections.map((s) => (
          <div key={s} className="card p-4">
            <div className="text-xs uppercase tracking-wide text-zinc-500">{SECTION_LABELS[s] ?? s}</div>
            <div className="mt-1 text-2xl font-black text-zinc-900 dark:text-white">{counts[s]}</div>
          </div>
        ))}
      </div>

      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="table-head">
            <tr>
              <th className="px-3 py-2 text-left">Section</th>
              <th className="px-3 py-2 text-left">Event</th>
              <th className="px-3 py-2 text-left">Detail</th>
              <th className="px-3 py-2 text-left">Proposed</th>
              <th className="px-3 py-2 text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={`${r.section}-${r.event_id}-${i}`} className="border-t border-zinc-100 dark:border-white/[0.06]">
                <td className="px-3 py-2 text-xs text-zinc-500">{r.section}</td>
                <td className="px-3 py-2">
                  <Link href={`/events/${r.event_id}`} className="font-medium text-brand hover:underline dark:text-brand-lighter">
                    {r.event_name || r.event_id.slice(0, 8)}
                  </Link>
                </td>
                <td className="px-3 py-2 text-zinc-600 dark:text-zinc-300">{r.detail}</td>
                <td className="px-3 py-2">{r.proposed_payer ?? "—"}</td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {r.amount != null ? money(Number(r.amount)) : "—"}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-8 text-center text-zinc-400">
                  Empty report.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
