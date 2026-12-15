import { Fragment, type ReactNode } from "react";
import { money } from "@/lib/types";
import { PayerTag } from "@/components/payer/PayerBalanceStrip";
import AddonPicker from "@/components/AddonPicker";
import ChangePackageDialog from "@/components/ChangePackageDialog";
import SaveButton from "@/components/SaveButton";
import InlineEditCard, { type InlineField } from "@/components/InlineEditCard";
import EventTabLayout from "@/components/event-v2/EventTabLayout";
import type { MoneyServiceBox, ProfitByService } from "@/lib/serviceBoxes/types";
import type { Payer } from "@/lib/payer/types";

export type MoneyTabPackage = {
  id: string | null;
  name: string | null;
  versionNo: number | null;
  hours: number | null;
  overtimeHourly: number;
  price: number;
  payer: Payer | null;
  /** Service box names this package currently fills. */
  fillsBoxes: string[];
};

export type MoneyTabPayment = {
  id: string;
  paidAt: string;
  method: string;
  amount: number;
  status: string | null;
  reason: string | null;
  payer: Payer | null;
  notes: string | null;
};

export type MoneyTabTotals = {
  total: number;
  collected: number;
  balance: number;
  clientBalance: number | null;
  venueBalance: number | null;
  venueLabel: string;
  payerModelOn: boolean;
};

type CatalogAddon = { id: string; name: string; default_price: number; serviceCategoryId?: string | null };
type CatalogPackage = { id: string; name: string; default_price?: number };

export default function EventMoneyTab({
  totals,
  pkg,
  boxes,
  emptyBoxes,
  payments,
  profit,
  canEdit,
  canRecordVenueCheck,
  catalogAddons,
  packagesList,
  eventId,
  currentPackageId,
  addAddonAction,
  addPaymentForm,
  recordVenueCheckForm,
  expensesBlock,
  tripsBlock,
  scheduleBlock,
  feeFields,
  saveFees,
  packageDescription,
  packageDescriptionEditor,
  addonControls,
  pendingPaymentsNotice,
  paymentControls,
  removedPaymentsBlock,
  afterTotals,
}: {
  totals: MoneyTabTotals;
  pkg: MoneyTabPackage;
  boxes: MoneyServiceBox[];
  emptyBoxes: MoneyServiceBox[];
  payments: MoneyTabPayment[];
  profit: ProfitByService | null;
  canEdit: boolean;
  canRecordVenueCheck: boolean;
  catalogAddons: CatalogAddon[];
  packagesList: CatalogPackage[];
  eventId: string;
  currentPackageId: string | null;
  addAddonAction: (formData: FormData) => Promise<void>;
  addPaymentForm: ReactNode;
  recordVenueCheckForm: ReactNode | null;
  expensesBlock: ReactNode;
  tripsBlock: ReactNode;
  scheduleBlock?: ReactNode;
  /** Classic "Edit Fees" fields (override, deposit, overtime, travel, discounts). */
  feeFields?: InlineField[];
  saveFees?: (formData: FormData) => Promise<void>;
  /** Package wording shown read-only by default (override or catalog). */
  packageDescription?: string | null;
  packageDescriptionEditor?: ReactNode;
  /** Edit / remove controls per event_addons id. */
  addonControls?: Record<string, ReactNode>;
  pendingPaymentsNotice?: ReactNode;
  /** Edit / confirm / remove controls per payment id. */
  paymentControls?: Record<string, ReactNode>;
  removedPaymentsBlock?: ReactNode;
  /** Copy pay link / venue-paid notice / schedule rebalance — after totals, before package. */
  afterTotals?: ReactNode;
}) {
  const collectedPct = totals.total > 0 ? Math.min(100, Math.round((totals.collected / totals.total) * 1000) / 10) : 0;
  // Money shows lines/gear only — staff on a box is Crew & Gear, not a reason to show the card.
  const visibleBoxes = boxes.filter((b) => b.lines.length > 0 || b.gear.length > 0);

  const packageStrip = (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="card-title mb-1">Package</h2>
          {pkg.name ? (
            <>
              <p className="text-base font-semibold text-zinc-900 dark:text-white">
                {pkg.name}
                {pkg.payer && <PayerTag payer={pkg.payer} />}
              </p>
              <p className="mt-1 text-xs text-zinc-500">
                {[
                  pkg.versionNo != null ? `Version ${pkg.versionNo}` : null,
                  pkg.hours != null ? `${pkg.hours} hours` : null,
                  pkg.fillsBoxes.length ? `Fills: ${pkg.fillsBoxes.join(", ")}` : null,
                  `Overtime ${money(pkg.overtimeHourly)}/hr`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <p className="mt-2 text-sm font-bold text-zinc-900 dark:text-white">{money(pkg.price)}</p>
            </>
          ) : (
            <p className="text-sm text-zinc-500">No package selected.</p>
          )}
        </div>
        {canEdit && (
          <ChangePackageDialog
            eventId={eventId}
            currentPackageId={currentPackageId}
            packages={packagesList.map((p) => ({
              id: p.id,
              name: p.name,
              default_price: p.default_price,
            }))}
          />
        )}
      </div>
      {pkg.name && (packageDescription || packageDescriptionEditor) && (
        <div className="mt-3 border-t border-zinc-100 pt-3 dark:border-white/10">
          {packageDescription ? (
            <p className="whitespace-pre-line text-sm text-zinc-600 dark:text-zinc-300">{packageDescription}</p>
          ) : (
            <p className="text-sm text-zinc-500">No description on file.</p>
          )}
          {packageDescriptionEditor && <div className="mt-2 text-xs">{packageDescriptionEditor}</div>}
        </div>
      )}
    </>
  );

  const totalsCard = (
    <div className="card p-5">
      <h2 className="card-title mb-3">Totals &amp; balance</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Total fee" value={money(totals.total)} />
        <Stat label="Collected" value={money(totals.collected)} tone="emerald" />
        {totals.payerModelOn && totals.clientBalance != null && totals.venueBalance != null ? (
          <>
            <Stat label="Client owes" value={money(totals.clientBalance)} tone="brand" />
            <Stat label={`${totals.venueLabel} owes`} value={money(totals.venueBalance)} tone="amber" />
          </>
        ) : (
          <Stat label="Balance due" value={money(totals.balance)} tone="amber" />
        )}
      </div>
      <div className="mt-4">
        <div className="mb-1 flex justify-between text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
          <span>Collected</span>
          <span>{collectedPct}%</span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-zinc-100 dark:bg-white/10">
          <div
            className="h-full rounded-full bg-brand transition-[width] duration-500"
            style={{ width: `${collectedPct}%` }}
          />
        </div>
      </div>
    </div>
  );

  const sidebar = (
    <>
      {expensesBlock}
      {tripsBlock}
    </>
  );

  return (
    <EventTabLayout sidebar={sidebar}>
      {/* 1. Totals / balance first (above pay link + package) */}
      {totalsCard}

      {afterTotals}

      {/* 2. Package + services / add-ons */}
      <div className="card p-5">
        {canEdit && feeFields && saveFees ? (
          <InlineEditCard fields={feeFields} save={saveFees} editLabel="Edit fees">
            {packageStrip}
          </InlineEditCard>
        ) : (
          packageStrip
        )}
      </div>

      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold uppercase tracking-wide text-zinc-500">Services</h2>
          {emptyBoxes.length > 0 && (
            <details className="relative">
              <summary className="cursor-pointer list-none rounded-lg border border-dashed border-zinc-300 px-3 py-1.5 text-xs font-semibold text-zinc-600 hover:border-brand hover:text-brand dark:border-white/20 dark:text-zinc-300 [&::-webkit-details-marker]:hidden">
                + Add service
              </summary>
              <div className="absolute right-0 z-20 mt-2 w-80 rounded-xl border border-zinc-200 bg-white p-3 shadow-lg dark:border-white/10 dark:bg-zinc-900">
                <p className="mb-2 text-[11px] text-zinc-500">Pick an empty box, then add an add-on into it.</p>
                <ul className="space-y-3">
                  {emptyBoxes.map((box) => {
                    const filtered = catalogAddons.filter(
                      (a) => !a.serviceCategoryId || a.serviceCategoryId === box.categoryId,
                    );
                    return (
                      <li key={box.categoryId}>
                        <p className="mb-1 text-xs font-semibold text-zinc-700 dark:text-zinc-200">{box.name}</p>
                        {filtered.length === 0 ? (
                          <p className="text-[11px] text-zinc-400">No matching add-ons in the catalog.</p>
                        ) : (
                          <AddonPicker catalog={filtered} action={addAddonAction} />
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            </details>
          )}
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          {visibleBoxes.map((box) => (
            <ServiceBoxCard
              key={box.categoryId}
              box={box}
              packageName={pkg.name}
              catalogAddons={catalogAddons.filter(
                (a) => !a.serviceCategoryId || a.serviceCategoryId === box.categoryId,
              )}
              addAddonAction={addAddonAction}
              canEdit={canEdit}
              addonControls={addonControls}
            />
          ))}
        </div>
        {visibleBoxes.length === 0 && (
          <p className="text-sm text-zinc-500">No services on this event yet. Use + Add service to start.</p>
        )}
      </div>

      {/* 3. Payments */}
      <div className="card p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="card-title mb-0">Payments</h2>
          {canRecordVenueCheck && recordVenueCheckForm}
        </div>
        {addPaymentForm}
        {pendingPaymentsNotice}
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[32rem] text-left text-sm">
            <thead>
              <tr className="border-b border-zinc-100 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:border-white/10">
                <th className="py-2 pr-3">Date</th>
                <th className="py-2 pr-3">Method</th>
                <th className="py-2 pr-3">From</th>
                <th className="py-2 pr-3">Reason</th>
                <th className="py-2 text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((p) => (
                <Fragment key={p.id}>
                <tr className={paymentControls?.[p.id] || p.notes ? "" : "border-b border-zinc-100 dark:border-white/[0.06]"}>
                  <td className="py-2 pr-3 text-zinc-700 dark:text-zinc-200">
                    {new Date(p.paidAt).toLocaleDateString()}
                  </td>
                  <td className="py-2 pr-3">{p.method}</td>
                  <td className="py-2 pr-3">
                    {p.payer === "venue" ? totals.venueLabel : p.payer === "client" ? "Client" : "-"}
                    {p.status === "pending" && (
                      <span className="ml-1 text-[10px] font-semibold uppercase text-amber-700">Pending</span>
                    )}
                  </td>
                  <td className="py-2 pr-3 text-zinc-500">{p.reason ?? "-"}</td>
                  <td
                    className={`py-2 text-right font-semibold ${
                      p.status === "pending" ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"
                    }`}
                  >
                    {money(p.amount)}
                  </td>
                </tr>
                {(paymentControls?.[p.id] || p.notes) && (
                  <tr className="border-b border-zinc-100 dark:border-white/[0.06]">
                    <td colSpan={5} className="pb-2 text-xs">
                      {p.notes && (
                        <div className="mb-1 whitespace-pre-line break-words text-zinc-500 dark:text-zinc-400">{p.notes}</div>
                      )}
                      {paymentControls?.[p.id]}
                    </td>
                  </tr>
                )}
                </Fragment>
              ))}
              {payments.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-3 text-zinc-500">
                    No payments yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {removedPaymentsBlock}

      {scheduleBlock}

      {profit && (
        <div className="card p-5">
          <h2 className="card-title">Profit by service</h2>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[28rem] text-left text-sm">
              <thead>
                <tr className="border-b border-zinc-100 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:border-white/10">
                  <th className="py-2 pr-3">Box</th>
                  <th className="py-2 pr-3 text-right">Revenue</th>
                  <th className="py-2 pr-3 text-right">Cost</th>
                  <th className="py-2 text-right">Profit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
                {profit.rows.map((r) => (
                  <tr key={r.categoryId}>
                    <td className="py-2 pr-3">{r.name}</td>
                    <td className="py-2 pr-3 text-right">{money(r.revenue)}</td>
                    <td className="py-2 pr-3 text-right text-red-700 dark:text-red-300">−{money(r.cost)}</td>
                    <td className={`py-2 text-right font-semibold ${r.profit >= 0 ? "text-emerald-600" : "text-red-600"}`}>
                      {money(r.profit)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-zinc-200 dark:border-white/10">
                  <td className="py-2 pr-3 font-bold">Total</td>
                  <td className="py-2 pr-3 text-right font-bold">{money(profit.totalRevenue)}</td>
                  <td className="py-2 pr-3 text-right font-bold">−{money(profit.totalCost)}</td>
                  <td className={`py-2 text-right text-lg font-black ${profit.totalProfit >= 0 ? "text-emerald-600" : "text-red-600"}`}>
                    {money(profit.totalProfit)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
          <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
            <div className="flex justify-between gap-3">
              <dt className="text-zinc-500">Margin</dt>
              <dd>{profit.marginPct != null ? `${profit.marginPct}%` : "-"}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-zinc-500">Fee per guest</dt>
              <dd>{profit.feePerGuest != null ? money(profit.feePerGuest) : "-"}</dd>
            </div>
          </dl>
        </div>
      )}
    </EventTabLayout>
  );
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "emerald" | "amber" | "brand";
}) {
  const toneCls =
    tone === "emerald"
      ? "bg-emerald-500/10"
      : tone === "amber"
        ? "bg-amber-400/10"
        : tone === "brand"
          ? "bg-brand/5 dark:bg-brand/10"
          : "bg-black/[0.03] dark:bg-white/[0.04]";
  return (
    <div className={`rounded-lg px-3 py-2.5 ${toneCls}`}>
      <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">{label}</div>
      <div className="mt-0.5 text-lg font-bold text-zinc-900 dark:text-white">{value}</div>
    </div>
  );
}

function ServiceBoxCard({
  box,
  packageName,
  catalogAddons,
  addAddonAction,
  canEdit,
  addonControls,
}: {
  box: MoneyServiceBox;
  packageName: string | null;
  catalogAddons: CatalogAddon[];
  addAddonAction: (formData: FormData) => Promise<void>;
  canEdit: boolean;
  addonControls?: Record<string, ReactNode>;
}) {
  // Staff assignment lives on Crew & Gear — do not render box.crew here.
  const showGear = box.gear.length > 0;

  return (
    <div className="card flex flex-col p-5">
      <h3 className="text-sm font-bold text-zinc-900 dark:text-white">{box.name}</h3>
      <ul className="mt-3 flex-1 space-y-2 text-sm">
        {box.lines.map((line) => (
          <li key={line.key} className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-zinc-800 dark:text-zinc-200">
                {line.label}
                {line.quantity > 1 && line.kind !== "fee" ? (
                  <span className="text-zinc-500"> ×{line.quantity}</span>
                ) : null}
                {line.payer && <PayerTag payer={line.payer} />}
              </div>
              {line.kind === "included" && (
                <div className="text-[11px] text-zinc-500">
                  Included in {packageName ?? "package"}
                  {line.neededRole && line.roleAssigned === false && (
                    <span className="ml-2 font-semibold text-amber-700 dark:text-amber-300">
                      {line.neededRole}: not assigned
                    </span>
                  )}
                </div>
              )}
              {line.kind === "addon" && addonControls?.[line.key.slice("addon:".length)] && (
                <div className="mt-1 text-xs">{addonControls[line.key.slice("addon:".length)]}</div>
              )}
            </div>
            <div className="shrink-0 font-semibold text-zinc-900 dark:text-white">
              {line.amount == null ? "-" : money(line.amount)}
            </div>
          </li>
        ))}
      </ul>

      {showGear && (
        <div className="mt-3 border-t border-zinc-100 pt-3 text-xs dark:border-white/10">
          <div className="mb-1 font-semibold uppercase tracking-wide text-zinc-500">Gear</div>
          <ul className="space-y-1 text-zinc-700 dark:text-zinc-300">
            {box.gear.map((g) => (
              <li key={g.id}>
                {g.name}
                {g.quantity > 1 ? ` ×${g.quantity}` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}

      {canEdit && catalogAddons.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-xs font-semibold text-brand hover:underline dark:text-brand-lighter">
            Add add-on to this box
          </summary>
          <div className="mt-2">
            <AddonPicker catalog={catalogAddons} action={addAddonAction} />
          </div>
        </details>
      )}
    </div>
  );
}

/** Small office-only form to record a venue check against this event. */
export function RecordVenueCheckButton({
  action,
  partnerId,
  defaultAmount,
}: {
  action: (formData: FormData) => Promise<void>;
  partnerId: string;
  defaultAmount?: number;
}) {
  return (
    <details className="text-xs">
      <summary className="cursor-pointer list-none rounded-lg bg-amber-400/15 px-3 py-1.5 font-semibold text-amber-900 hover:bg-amber-400/25 dark:text-amber-100 [&::-webkit-details-marker]:hidden">
        Record venue check
      </summary>
      <form action={action} className="mt-2 flex flex-wrap items-end gap-2 rounded-lg border border-amber-200/60 bg-amber-50/50 p-2 dark:border-amber-500/20 dark:bg-amber-500/5">
        <input type="hidden" name="billing_partner_id" value={partnerId} />
        <label>
          <span className="label-xs">Amount</span>
          <input
            type="number"
            step="0.01"
            name="amount"
            required
            defaultValue={defaultAmount != null ? defaultAmount.toFixed(2) : undefined}
            className="input w-28"
          />
        </label>
        <label>
          <span className="label-xs">Date</span>
          <input type="date" name="paid_at" className="input w-36" />
        </label>
        <label className="min-w-[10rem] flex-1">
          <span className="label-xs">Note</span>
          <input name="notes" placeholder="Check #" className="input w-full" />
        </label>
        <SaveButton className="btn-primary px-3 py-1.5 text-xs" savedLabel="Recorded">
          Save check
        </SaveButton>
      </form>
    </details>
  );
}
