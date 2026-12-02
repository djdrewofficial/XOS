"use client";

import { useState, useTransition } from "react";
import {
  changeEventPackageAction,
  previewEventPackageChange,
} from "@/app/(app)/events/actions";
import { money } from "@/lib/types";

type PackageOption = { id: string; name: string; default_price?: number | null };

type Preview = Awaited<ReturnType<typeof previewEventPackageChange>>;

function reasonLabel(reason: "old_package_default" | "new_package_default" | "both") {
  if (reason === "both") return "Old package default · also included in new package";
  if (reason === "old_package_default") return "Old package default";
  return "Included in new package";
}

export default function ChangePackageDialog({
  eventId,
  currentPackageId,
  packages,
}: {
  eventId: string;
  currentPackageId: string | null;
  packages: PackageOption[];
}) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [packageId, setPackageId] = useState("");
  const [customPrice, setCustomPrice] = useState("");
  const [useCustomPrice, setUseCustomPrice] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [removeAddons, setRemoveAddons] = useState<Set<string>>(new Set());
  const [removeEquip, setRemoveEquip] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function loadPreview(nextPackageId: string) {
    setPackageId(nextPackageId);
    setPreview(null);
    setRemoveAddons(new Set());
    setRemoveEquip(new Set());
    setError(null);
    if (!nextPackageId || nextPackageId === currentPackageId) return;
    start(async () => {
      try {
        const p = await previewEventPackageChange(eventId, nextPackageId);
        setPreview(p);
        setRemoveAddons(new Set(p.removableAddons.map((a) => a.eventAddonId)));
        setRemoveEquip(new Set(p.removableEquipment.map((e) => e.eventEquipmentId)));
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not preview.");
      }
    });
  }

  function close() {
    setOpen(false);
    setPackageId("");
    setPreview(null);
    setCustomPrice("");
    setUseCustomPrice(false);
    setError(null);
    setRemoveAddons(new Set());
    setRemoveEquip(new Set());
  }

  function toggle(set: Set<string>, id: string, on: boolean) {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  }

  function save() {
    if (!packageId) return;
    start(async () => {
      setError(null);
      const result = await changeEventPackageAction(eventId, {
        newPackageId: packageId,
        customPrice: useCustomPrice && customPrice.trim() !== "" ? Number(customPrice) : null,
        removeEventAddonIds: [...removeAddons],
        removeEventEquipmentIds: [...removeEquip],
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setNotice(result.message);
      close();
    });
  }

  const effectiveNewPrice =
    useCustomPrice && customPrice.trim() !== "" ? Number(customPrice) || 0 : preview?.newPackage.price ?? 0;
  const keptAddonTotal =
    preview?.removableAddons
      .filter((a) => !removeAddons.has(a.eventAddonId))
      .reduce((s, a) => s + a.quantity * a.unitPrice, 0) ?? 0;
  const projectedTotal = preview
    ? preview.projectedTotal - preview.newPackage.price + effectiveNewPrice + keptAddonTotal
    : 0;
  const projectedBalance = projectedTotal - (preview?.approvedPaid ?? 0);

  return (
    <>
      <button type="button" className="btn-ghost mt-3 px-4 py-1.5 text-xs" onClick={() => setOpen(true)}>
        Change package
      </button>
      {notice && (
        <p
          className={`mt-2 text-sm ${
            /Agreement|addendum/i.test(notice)
              ? "rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
              : "text-emerald-700 dark:text-emerald-300"
          }`}
        >
          {notice}
        </p>
      )}

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={close}>
          <div
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-zinc-200 bg-white p-5 shadow-2xl dark:border-white/10 dark:bg-zinc-900"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-bold text-zinc-900 dark:text-white">Change package</h3>
            <p className="mt-1 text-sm text-zinc-500">
              Pick the new package, confirm what to remove, then save. Recorded payments are never changed.
            </p>

            <label className="mt-4 block">
              <span className="label-xs">New package</span>
              <select
                className="input mt-1 w-full"
                value={packageId}
                onChange={(e) => loadPreview(e.target.value)}
              >
                <option value="">Choose a package…</option>
                {packages
                  .filter((p) => p.id !== currentPackageId)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.default_price != null ? ` — ${money(Number(p.default_price))}` : ""}
                    </option>
                  ))}
              </select>
            </label>

            {preview && (
              <div className="mt-4 space-y-4">
                <div className="rounded-lg bg-black/[0.03] px-3 py-2.5 text-sm dark:bg-white/[0.04]">
                  <div className="flex justify-between gap-3">
                    <span className="text-zinc-500">Current</span>
                    <span className="text-right font-semibold text-zinc-900 dark:text-white">
                      {preview.oldPackage.name}
                      <span className="ml-2 font-normal text-zinc-500">{money(preview.oldPackage.price)}</span>
                    </span>
                  </div>
                  <div className="mt-1.5 flex justify-between gap-3">
                    <span className="text-zinc-500">New</span>
                    <span className="text-right font-semibold text-zinc-900 dark:text-white">
                      {preview.newPackage.name}
                      <span className="ml-2 font-normal text-zinc-500">{money(effectiveNewPrice)}</span>
                    </span>
                  </div>
                  <div className="mt-2 flex justify-between border-t border-zinc-200 pt-2 dark:border-white/10">
                    <span className="font-semibold">Projected investment</span>
                    <span className="font-bold">{money(projectedTotal)}</span>
                  </div>
                  <div className="mt-1 flex justify-between text-sm">
                    <span className="text-zinc-500">Approved payments</span>
                    <span className="text-emerald-600 dark:text-emerald-400">{money(preview.approvedPaid)}</span>
                  </div>
                  <div className="mt-1 flex justify-between">
                    <span className="font-semibold text-amber-800 dark:text-amber-200">Balance after change</span>
                    <span className="font-bold text-amber-900 dark:text-amber-100">{money(projectedBalance)}</span>
                  </div>
                </div>

                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={useCustomPrice}
                    onChange={(e) => setUseCustomPrice(e.target.checked)}
                  />
                  <span>
                    Set a custom package price
                    <span className="mt-1 block text-xs text-zinc-500">
                      Leave unchecked to use the new package&apos;s date / weekday / default price (clears any old override).
                    </span>
                  </span>
                </label>
                {useCustomPrice && (
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    className="input w-full"
                    placeholder="Custom package price ($)"
                    value={customPrice}
                    onChange={(e) => setCustomPrice(e.target.value)}
                  />
                )}

                {(preview.removableAddons.length > 0 || preview.removableEquipment.length > 0) && (
                  <div>
                    <h4 className="text-sm font-semibold text-zinc-900 dark:text-white">Remove with this change?</h4>
                    <p className="mt-0.5 text-xs text-zinc-500">
                      Pre-checked items are old-package defaults or included in the new package. Uncheck anything you want to keep. Nothing is removed unless you leave it checked.
                    </p>
                    <ul className="mt-2 space-y-1.5">
                      {preview.removableAddons.map((a) => (
                        <li key={a.eventAddonId}>
                          <label className="flex items-start gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-black/[0.03] dark:hover:bg-white/[0.04]">
                            <input
                              type="checkbox"
                              className="mt-0.5"
                              checked={removeAddons.has(a.eventAddonId)}
                              onChange={(e) => setRemoveAddons(toggle(removeAddons, a.eventAddonId, e.target.checked))}
                            />
                            <span>
                              <span className="font-medium text-zinc-900 dark:text-white">
                                {a.name}{" "}
                                <span className="font-normal text-zinc-500">
                                  ({a.quantity} @ {money(a.unitPrice)})
                                </span>
                              </span>
                              <span className="mt-0.5 block text-[11px] text-zinc-500">{reasonLabel(a.reason)}</span>
                            </span>
                          </label>
                        </li>
                      ))}
                      {preview.removableEquipment.map((eq) => (
                        <li key={eq.eventEquipmentId}>
                          <label className="flex items-start gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-black/[0.03] dark:hover:bg-white/[0.04]">
                            <input
                              type="checkbox"
                              className="mt-0.5"
                              checked={removeEquip.has(eq.eventEquipmentId)}
                              onChange={(e) => setRemoveEquip(toggle(removeEquip, eq.eventEquipmentId, e.target.checked))}
                            />
                            <span>
                              <span className="font-medium text-zinc-900 dark:text-white">
                                {eq.name} <span className="font-normal text-zinc-500">(equipment ×{eq.quantity})</span>
                              </span>
                              <span className="mt-0.5 block text-[11px] text-zinc-500">{reasonLabel(eq.reason)}</span>
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {preview.hasSignedOrSentAgreement && (
                  <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                    <p className="font-semibold">Booking Agreement notice</p>
                    <p className="mt-1">
                      This event has a signed or sent agreement. You can still change the package, but you must generate and send a new Booking Agreement or addendum afterward. Signed documents will not be modified.
                    </p>
                    {preview.agreementLabels.length > 0 && (
                      <ul className="mt-1 list-disc pl-4 text-xs">
                        {preview.agreementLabels.map((l) => (
                          <li key={l}>{l}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}

            {error && <p className="mt-3 text-sm text-red-600 dark:text-red-400">{error}</p>}

            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={close} disabled={pending}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary px-4 py-1.5 text-xs disabled:opacity-50"
                disabled={pending || !packageId || !preview || packageId === currentPackageId}
                onClick={save}
              >
                {pending ? "Saving…" : "Change package"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
