import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { createClient } from "@/lib/supabase/server";
import { getMe } from "@/lib/auth";
import { bcp47 } from "@/lib/locale";
import { money } from "@/lib/types";
import { formatStatusLabel } from "@/lib/myHours";

export const dynamic = "force-dynamic";

export default async function MyPayPage() {
  const supabase = await createClient();
  const me = await getMe(supabase);
  const t = await getTranslations("myPay");
  const tCommon = await getTranslations("common");
  const locale = await getLocale();

  const fmtDate = (iso: string | null | undefined) =>
    iso
      ? new Date(iso.length <= 10 ? `${iso}T12:00:00` : iso).toLocaleDateString(bcp47(locale), {
          month: "short",
          day: "numeric",
          year: "numeric",
        })
      : tCommon("none");

  function sourceLabel(source: string): string {
    if (source === "auto") return t("sourceEventHours");
    if (source === "general_shift") return t("sourceGeneralShift");
    if (source === "reimbursement") return t("sourceReimbursement");
    if (source === "manual") return t("sourceManual");
    return source;
  }

  if (!me || me.accountType !== "staff") redirect("/login");
  if (!me.employeeId) {
    return (
      <div className="mx-auto max-w-lg space-y-4">
        <h1 className="page-title">{t("title")}</h1>
        <p className="card p-5 text-sm text-zinc-500">{t("unavailable")}</p>
      </div>
    );
  }

  const { data: payables, error } = await supabase
    .from("payroll_payables")
    .select(
      "id, pay_period, description, amount_owed, source, created_at, payments:payroll_payments(id, amount, method, paid_at, notes)",
    )
    .eq("employee_id", me.employeeId)
    .order("pay_period", { ascending: false });

  if (error && /relation|does not exist|permission|policy|schema cache/i.test(error.message)) {
    return (
      <div className="mx-auto max-w-lg space-y-4">
        <h1 className="page-title">{t("title")}</h1>
        <div className="card p-5 text-sm text-zinc-600 dark:text-zinc-400">
          <p className="mb-2 font-semibold text-zinc-800 dark:text-zinc-200">{t("unavailable")}</p>
          <p>{t("noneYet")}</p>
        </div>
      </div>
    );
  }

  type Payment = { id: string; amount: number; method: string | null; paid_at: string; notes: string | null };
  type Payable = {
    id: string;
    pay_period: string;
    description: string | null;
    amount_owed: number;
    source: string;
    payments: Payment[] | null;
  };

  const rows = (payables ?? []) as Payable[];

  return (
    <div className="mx-auto max-w-lg space-y-5">
      <div>
        <h1 className="page-title">{t("title")}</h1>
        <p className="mt-1 text-sm text-zinc-500">{t("intro")}</p>
      </div>

      {rows.length === 0 ? (
        <div className="card p-6 text-center text-sm text-zinc-500">{t("noneYet")}</div>
      ) : (
        <ul className="space-y-3">
          {rows.map((p) => {
            const payments = p.payments ?? [];
            const paid = payments.reduce((s, x) => s + Number(x.amount), 0);
            const owed = Number(p.amount_owed);
            const remaining = Math.max(0, Math.round((owed - paid) * 100) / 100);
            const status =
              paid <= 0 ? "pending" : paid + 0.005 >= owed ? "paid" : "partial";
            const lastPaid = payments
              .slice()
              .sort((a, b) => b.paid_at.localeCompare(a.paid_at))[0]?.paid_at;
            return (
              <li key={p.id} className="card p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-zinc-800 dark:text-zinc-100">
                      {t("payPeriod")} {fmtDate(p.pay_period)}
                    </div>
                    <div className="mt-0.5 text-xs text-zinc-500">
                      {p.description || sourceLabel(p.source)}
                    </div>
                  </div>
                  <span
                    className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                      status === "paid"
                        ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300"
                        : status === "partial"
                          ? "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300"
                          : "bg-zinc-200 text-zinc-700 dark:bg-white/10 dark:text-zinc-300"
                    }`}
                  >
                    {formatStatusLabel(status === "pending" ? "pending" : status, locale)}
                  </span>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
                  <div>
                    <div className="label-xs">{t("owed")}</div>
                    <div className="font-semibold">{money(owed, locale)}</div>
                  </div>
                  <div>
                    <div className="label-xs">{t("paid")}</div>
                    <div className="font-semibold">{money(paid, locale)}</div>
                  </div>
                  <div>
                    <div className="label-xs">{t("remaining")}</div>
                    <div>{money(remaining, locale)}</div>
                  </div>
                  <div>
                    <div className="label-xs">{t("paidDate")}</div>
                    <div>{fmtDate(lastPaid)}</div>
                  </div>
                </div>
                {payments.length > 0 && (
                  <ul className="mt-3 space-y-1 border-t border-zinc-100 pt-3 text-xs text-zinc-500 dark:border-white/[0.06]">
                    {payments.map((pay) => (
                      <li key={pay.id}>
                        {money(Number(pay.amount), locale)}
                        {pay.method ? ` · ${pay.method}` : ""} · {fmtDate(pay.paid_at)}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
