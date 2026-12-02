import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getMe, requireModule } from "@/lib/auth";
import { money } from "@/lib/types";
import { formatStatusLabel } from "@/lib/myHours";
import SaveButton from "@/components/SaveButton";
import { approveReimbursement, declineReimbursement } from "./actions";

export const dynamic = "force-dynamic";

const fmtDate = (iso: string | null | undefined) =>
  iso
    ? new Date(iso.length <= 10 ? `${iso}T12:00:00` : iso).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : "—";

export default async function PayrollReceiptsPage() {
  const supabase = await createClient();
  await requireModule("payroll", "edit", { supabase });
  const me = await getMe(supabase);
  if (!me || me.accountType !== "staff" || me.fieldStaff) redirect("/no-access");

  const { data: rows, error } = await supabase
    .from("staff_reimbursements")
    .select(
      "id, amount, merchant, purchased_on, note, status, decline_reason, receipt_path, event_id, employee_id, created_at, employee:employees!staff_reimbursements_employee_id_fkey(first_name, last_name), event:events(name)",
    )
    .eq("status", "submitted")
    .order("created_at", { ascending: true });

  if (error && /relation|does not exist|schema cache/i.test(error.message)) {
    return (
      <div className="max-w-4xl space-y-4">
        <h1 className="page-title">Staff Receipts</h1>
        <div className="card p-6 text-sm text-zinc-600 dark:text-zinc-400">
          <p className="mb-2 font-semibold text-zinc-800 dark:text-zinc-200">One-time setup needed</p>
          <p>
            Apply migration{" "}
            <code className="rounded bg-black/5 px-1.5 py-0.5 dark:bg-white/10">00249_staff_reimbursements.sql</code>{" "}
            then refresh.
          </p>
        </div>
      </div>
    );
  }

  const list = rows ?? [];
  const signed = new Map<string, string>();
  await Promise.all(
    list.map(async (r) => {
      const path = r.receipt_path as string;
      if (!path) return;
      const { data } = await supabase.storage.from("staff-receipts").createSignedUrl(path, 3600);
      if (data?.signedUrl) signed.set(r.id as string, data.signedUrl);
    }),
  );

  return (
    <div className="max-w-4xl space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">Staff Receipts</h1>
          <p className="mt-1 text-sm text-zinc-500">Review submitted reimbursements before they hit payroll.</p>
        </div>
        <Link href="/payroll" className="text-sm font-semibold text-brand dark:text-brand-lighter hover:underline">
          ← Payroll
        </Link>
      </div>

      {list.length === 0 ? (
        <div className="card p-8 text-center text-sm text-zinc-500">No receipts waiting for review.</div>
      ) : (
        <ul className="space-y-4">
          {list.map((r) => {
            const emp = r.employee as { first_name?: string; last_name?: string } | null;
            const who = `${emp?.first_name ?? ""} ${emp?.last_name ?? ""}`.trim() || "Staff";
            const ev = r.event as { name?: string } | null;
            const url = signed.get(r.id as string);
            const isSelf = me?.employeeId && r.employee_id === me.employeeId;
            return (
              <li key={r.id} className="card p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-zinc-800 dark:text-zinc-100">
                      {who} · {money(Number(r.amount))}
                    </div>
                    <div className="mt-0.5 text-xs text-zinc-500">
                      {r.merchant} · {fmtDate(r.purchased_on as string)}
                      {ev?.name ? ` · ${ev.name}` : ""}
                    </div>
                    {r.note && <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{r.note}</p>}
                    {url && (
                      <a
                        href={url}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-2 inline-block text-sm font-semibold text-brand dark:text-brand-lighter hover:underline"
                      >
                        View receipt
                      </a>
                    )}
                  </div>
                  <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                    {formatStatusLabel(r.status as string)}
                  </span>
                </div>

                {isSelf ? (
                  <p className="mt-4 text-sm text-amber-700 dark:text-amber-300">
                    You submitted this receipt — another office user must review it.
                  </p>
                ) : (
                  <div className="mt-4 flex flex-wrap items-end gap-4">
                    <form action={approveReimbursement.bind(null, r.id as string)} className="flex flex-wrap items-end gap-3">
                      <label className="flex items-center gap-2 text-sm text-zinc-600 dark:text-zinc-400">
                        <input type="checkbox" name="create_expense" defaultChecked className="size-4 accent-brand-light" />
                        Also log as expense
                      </label>
                      <SaveButton savedLabel="Approved">Approve</SaveButton>
                    </form>
                    <form action={declineReimbursement.bind(null, r.id as string)} className="flex flex-wrap items-end gap-2">
                      <div>
                        <label className="label-xs">Decline reason</label>
                        <input name="decline_reason" required className="input w-56" placeholder="Why?" />
                      </div>
                      <button className="rounded-md bg-zinc-200 px-3 py-2 text-xs font-semibold text-zinc-700 hover:bg-zinc-300 dark:bg-white/10 dark:text-zinc-300">
                        Decline
                      </button>
                    </form>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
