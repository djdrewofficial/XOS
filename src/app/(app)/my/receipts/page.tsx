import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getMe } from "@/lib/auth";
import { eventSource } from "@/lib/eventSource";
import { money } from "@/lib/types";
import { formatStatusLabel } from "@/lib/myHours";
import SaveButton from "@/components/SaveButton";
import { submitReceipt } from "./actions";

export const dynamic = "force-dynamic";

const fmtDate = (iso: string | null | undefined) =>
  iso
    ? new Date(iso.length <= 10 ? `${iso}T12:00:00` : iso).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : "—";

export default async function MyReceiptsPage() {
  const supabase = await createClient();
  const me = await getMe(supabase);
  if (!me || me.accountType !== "staff") redirect("/login");
  if (!me.employeeId) {
    return (
      <div className="mx-auto max-w-lg space-y-4">
        <h1 className="page-title">Receipts</h1>
        <p className="card p-5 text-sm text-zinc-500">
          Your login isn&apos;t linked to a staff profile, so reimbursements aren&apos;t available here.
        </p>
      </div>
    );
  }

  const src = eventSource(true);
  const [{ data: receipts, error }, { data: assignments }] = await Promise.all([
    supabase
      .from("staff_reimbursements")
      .select("id, amount, merchant, purchased_on, note, status, paid_at, decline_reason, created_at, event_id")
      .eq("employee_id", me.employeeId)
      .order("created_at", { ascending: false }),
    supabase
      .from(src.eventStaff)
      .select(`event_id, event:${src.events}(id, name, event_date)`)
      .eq("employee_id", me.employeeId),
  ]);

  if (error && /relation|does not exist|schema cache/i.test(error.message)) {
    return (
      <div className="mx-auto max-w-lg space-y-4">
        <h1 className="page-title">Receipts</h1>
        <div className="card p-5 text-sm text-zinc-600 dark:text-zinc-400">
          <p className="mb-2 font-semibold text-zinc-800 dark:text-zinc-200">One-time setup needed</p>
          <p>
            Apply migration{" "}
            <code className="rounded bg-black/5 px-1.5 py-0.5 dark:bg-white/10">00249_staff_reimbursements.sql</code>{" "}
            then refresh this page.
          </p>
        </div>
      </div>
    );
  }

  type Ev = { id: string; name: string; event_date: string };
  const eventMap = new Map<string, Ev>();
  for (const a of assignments ?? []) {
    const raw = a.event as Ev | Ev[] | null;
    const ev = Array.isArray(raw) ? raw[0] ?? null : raw;
    if (ev?.id) eventMap.set(ev.id, ev);
  }
  const eventOptions = [...eventMap.values()].sort((a, b) =>
    (b.event_date ?? "").localeCompare(a.event_date ?? ""),
  );

  return (
    <div className="mx-auto max-w-lg space-y-5">
      <div>
        <h1 className="page-title">Receipts</h1>
        <p className="mt-1 text-sm text-zinc-500">
          Upload a receipt for reimbursement (dry ice, supplies, etc.). The office reviews before pay.
        </p>
      </div>

      <form action={submitReceipt} encType="multipart/form-data" className="card space-y-3 p-4">
        <h2 className="text-sm font-semibold text-zinc-800 dark:text-zinc-100">Submit a receipt</h2>
        <div>
          <label className="label-xs">Photo / file</label>
          <input type="file" name="receipt" accept="image/*,application/pdf" required className="input w-full" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label-xs">Amount</label>
            <input type="number" name="amount" step="0.01" min="0.01" required className="input w-full" />
          </div>
          <div>
            <label className="label-xs">Date purchased</label>
            <input type="date" name="purchased_on" required className="input w-full" />
          </div>
        </div>
        <div>
          <label className="label-xs">Merchant</label>
          <input name="merchant" required className="input w-full" placeholder="Store or vendor" />
        </div>
        <div>
          <label className="label-xs">Event (optional)</label>
          <select name="event_id" className="input w-full">
            <option value="">— None —</option>
            {eventOptions.map((e) => (
              <option key={e.id} value={e.id}>
                {e.event_date} · {e.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label-xs">Note (optional)</label>
          <input name="note" className="input w-full" placeholder="What was this for?" />
        </div>
        <SaveButton savedLabel="Submitted">Submit</SaveButton>
      </form>

      <section className="card overflow-hidden">
        <div className="border-b border-zinc-100 px-4 py-3 dark:border-white/[0.06]">
          <h2 className="text-sm font-semibold">Your submissions</h2>
        </div>
        {(receipts ?? []).length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-zinc-500">No receipts yet.</p>
        ) : (
          <ul className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
            {(receipts ?? []).map((r) => {
              const s = (r.status as string) ?? "submitted";
              const chip =
                s === "approved" || s === "paid"
                  ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300"
                  : s === "submitted"
                    ? "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300"
                    : "bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-300";
              const evName = r.event_id ? eventMap.get(r.event_id as string)?.name : null;
              return (
                <li key={r.id} className="px-4 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">{r.merchant}</div>
                      <div className="mt-0.5 text-xs text-zinc-500">
                        {fmtDate(r.purchased_on as string)}
                        {evName ? ` · ${evName}` : ""}
                      </div>
                      {r.note && <div className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">{r.note}</div>}
                      {s === "declined" && r.decline_reason && (
                        <div className="mt-1 text-xs text-rose-600 dark:text-rose-300">
                          Declined: {r.decline_reason}
                        </div>
                      )}
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-sm font-semibold">{money(Number(r.amount))}</div>
                      <span className={`mt-1 inline-block rounded px-2 py-0.5 text-[11px] font-semibold ${chip}`}>
                        {formatStatusLabel(s)}
                      </span>
                      {r.paid_at && (
                        <div className="mt-1 text-[11px] text-zinc-500">Paid {fmtDate(r.paid_at as string)}</div>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
