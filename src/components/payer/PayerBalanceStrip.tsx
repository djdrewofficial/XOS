import { money } from "@/lib/types";

/** Small "Client pays" / "Venue pays" chip for fee lines when the payer model is on. */
export function PayerTag({ payer }: { payer: "client" | "venue" }) {
  return (
    <span className="ml-2 inline-flex rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-600 dark:bg-white/10 dark:text-zinc-300">
      {payer === "venue" ? "Venue pays" : "Client pays"}
    </span>
  );
}

/** Compact Client owes / Venue owes under BALANCE DUE when payer_model_enabled. */
export default function PayerBalanceStrip({
  clientBalance,
  venueBalance,
  venueLabel = "Venue",
}: {
  clientBalance: number;
  venueBalance: number;
  venueLabel?: string;
}) {
  return (
    <dl className="mt-2 grid grid-cols-2 gap-2 text-sm">
      <div className="rounded-lg bg-brand/5 px-3 py-2 dark:bg-brand/10">
        <dt className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">Client owes</dt>
        <dd className="mt-0.5 font-bold text-zinc-900 dark:text-white">{money(clientBalance)}</dd>
      </div>
      <div className="rounded-lg bg-amber-400/10 px-3 py-2">
        <dt className="text-[11px] font-semibold uppercase tracking-wide text-amber-800/80 dark:text-amber-200/80">
          {venueLabel} owes
        </dt>
        <dd className="mt-0.5 font-bold text-amber-900 dark:text-amber-100">{money(venueBalance)}</dd>
      </div>
    </dl>
  );
}
