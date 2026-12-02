/** Pure helpers for changing an event's package (preview math, removal
    checklist, deposit rule, audit log text). No DB / server-only imports so
    unit tests can run under node:test. */

export type RemovableAddon = {
  eventAddonId: string;
  addonId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  reason: "old_package_default" | "new_package_default" | "both";
};

export type RemovableEquipment = {
  eventEquipmentId: string;
  itemId: string | null;
  systemId: string | null;
  name: string;
  quantity: number;
  reason: "old_package_default" | "new_package_default" | "both";
};

export function effectiveLinePrice(row: {
  price_override?: number | null;
  price_locked?: number | null;
  default_price?: number | null;
}): number {
  return Number(row.price_override ?? row.price_locked ?? row.default_price ?? 0);
}

/** Build the removable add-on checklist: old-package defaults and/or new-package defaults. */
export function buildRemovableAddons(opts: {
  eventAddons: {
    id: string;
    addon_id: string;
    quantity: number;
    price_override?: number | null;
    price_locked?: number | null;
    addon?: { id?: string; name?: string | null; default_price?: number | null } | null;
  }[];
  oldDefaultAddonIds: Set<string>;
  newDefaultAddonIds: Set<string>;
}): RemovableAddon[] {
  const out: RemovableAddon[] = [];
  for (const ea of opts.eventAddons) {
    const inOld = opts.oldDefaultAddonIds.has(ea.addon_id);
    const inNew = opts.newDefaultAddonIds.has(ea.addon_id);
    if (!inOld && !inNew) continue;
    out.push({
      eventAddonId: ea.id,
      addonId: ea.addon_id,
      name: ea.addon?.name ?? "Add-on",
      quantity: Number(ea.quantity) || 1,
      unitPrice: effectiveLinePrice({
        price_override: ea.price_override,
        price_locked: ea.price_locked,
        default_price: ea.addon?.default_price,
      }),
      reason: inOld && inNew ? "both" : inOld ? "old_package_default" : "new_package_default",
    });
  }
  return out;
}

export function buildRemovableEquipment(opts: {
  eventEquipment: {
    id: string;
    item_id?: string | null;
    system_id?: string | null;
    quantity?: number | null;
    item?: { name?: string | null } | null;
    system?: { name?: string | null } | null;
  }[];
  oldDefaults: { item_id?: string | null; system_id?: string | null }[];
  newDefaults: { item_id?: string | null; system_id?: string | null }[];
}): RemovableEquipment[] {
  const key = (itemId: string | null | undefined, systemId: string | null | undefined) =>
    itemId ? `i:${itemId}` : systemId ? `s:${systemId}` : "";
  const oldKeys = new Set(opts.oldDefaults.map((d) => key(d.item_id, d.system_id)).filter(Boolean));
  const newKeys = new Set(opts.newDefaults.map((d) => key(d.item_id, d.system_id)).filter(Boolean));
  const out: RemovableEquipment[] = [];
  for (const row of opts.eventEquipment) {
    const k = key(row.item_id, row.system_id);
    if (!k) continue;
    const inOld = oldKeys.has(k);
    const inNew = newKeys.has(k);
    if (!inOld && !inNew) continue;
    out.push({
      eventEquipmentId: row.id,
      itemId: row.item_id ?? null,
      systemId: row.system_id ?? null,
      name: row.item?.name ?? row.system?.name ?? "Equipment",
      quantity: Number(row.quantity) || 1,
      reason: inOld && inNew ? "both" : inOld ? "old_package_default" : "new_package_default",
    });
  }
  return out;
}

/** Deposit rule: keep as-is when any approved payment exists; otherwise allow package default when deposit is 0. */
export function shouldApplyDepositDefault(opts: {
  hasApprovedPayments: boolean;
  currentDeposit: number;
}): boolean {
  if (opts.hasApprovedPayments) return false;
  return Number(opts.currentDeposit) === 0;
}

export function computeProjectedTotal(opts: {
  newPackagePrice: number;
  overtimeFee: number;
  travelFee: number;
  discount1: number;
  discount2: number;
  venueSetupFee: number;
  remainingAddonLines: { quantity: number; unitPrice: number }[];
  newDefaultAddonLines: { quantity: number; unitPrice: number }[];
}): number {
  const addons =
    opts.remainingAddonLines.reduce((s, a) => s + a.quantity * a.unitPrice, 0) +
    opts.newDefaultAddonLines.reduce((s, a) => s + a.quantity * a.unitPrice, 0);
  return (
    Number(opts.newPackagePrice) +
    Number(opts.overtimeFee) +
    Number(opts.travelFee) +
    Number(opts.venueSetupFee) +
    addons -
    Number(opts.discount1) -
    Number(opts.discount2)
  );
}

export function formatPackageChangeLog(opts: {
  oldPackageName: string;
  oldPrice: number;
  newPackageName: string;
  newPrice: number;
  removedAddonNames: string[];
}): string {
  const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
  const base = `Package changed from ${opts.oldPackageName} (${money(opts.oldPrice)}) to ${opts.newPackageName} (${money(opts.newPrice)})`;
  if (!opts.removedAddonNames.length) return base;
  return `${base}. Removed: ${opts.removedAddonNames.join(", ")}`;
}

export function hasSignedOrSentAgreement(
  docs: { status?: string | null; signed_at?: string | null; title?: string | null; doc_type?: string | null }[],
): { has: boolean; labels: string[] } {
  const hits = docs.filter((d) => {
    if (d.status === "void") return false;
    return !!d.signed_at || d.status === "sent";
  });
  const labels = hits.map((d) => {
    const kind = d.doc_type === "contract" ? "Booking Agreement" : d.doc_type || "document";
    const title = d.title?.trim() || kind;
    const state = d.signed_at ? "signed" : "sent";
    return `${title} (${state})`;
  });
  return { has: hits.length > 0, labels };
}

/** Which override value to write when the package changes via Edit Fees / MCP. */
export function packageOverrideOnPackageChange(opts: {
  overrideSubmitted: boolean;
  packagePriceOverride: number | null;
}): number | null {
  if (!opts.overrideSubmitted) return null;
  const n = Number(opts.packagePriceOverride ?? 0);
  return Math.max(0, Number.isFinite(n) ? n : 0);
}

/**
 * Legacy /events/[id]/edit form: on package change, clear a stale pre-filled
 * override (empty or still equal to the previous override). Honor a newly typed
 * custom price in the same save.
 */
export function resolveEditFormPackageOverride(opts: {
  previousOverride: number | null | undefined;
  submittedOverride: number | null | undefined;
}): number | null {
  if (opts.submittedOverride == null || !Number.isFinite(Number(opts.submittedOverride))) {
    return null;
  }
  const submitted = Number(opts.submittedOverride);
  const previous =
    opts.previousOverride == null || !Number.isFinite(Number(opts.previousOverride))
      ? null
      : Number(opts.previousOverride);
  if (previous != null && submitted === previous) return null;
  return Math.max(0, submitted);
}

/** Catalog addon ids staff confirmed for removal — never re-add as new package defaults. */
export function confirmedRemovalAddonIds(opts: {
  removeEventAddonIds: Iterable<string>;
  removableAddons: { eventAddonId: string; addonId: string }[];
}): Set<string> {
  const remove = new Set(opts.removeEventAddonIds);
  return new Set(
    opts.removableAddons.filter((a) => remove.has(a.eventAddonId)).map((a) => a.addonId),
  );
}

/** New package default add-on lines that should actually be inserted after removals. */
export function filterNewDefaultAddonLines(opts: {
  newDefaults: { addon_id: string; quantity: number }[];
  remainingAddonIds: Set<string>;
  skipReaddAddonIds: Set<string>;
  priceById: Map<string, number>;
}): { quantity: number; unitPrice: number; addonId: string }[] {
  return opts.newDefaults
    .filter((a) => !opts.remainingAddonIds.has(a.addon_id) && !opts.skipReaddAddonIds.has(a.addon_id))
    .map((a) => ({
      addonId: a.addon_id,
      quantity: Number(a.quantity) || 1,
      unitPrice: opts.priceById.get(a.addon_id) ?? 0,
    }));
}

export function confirmedRemovalEquipmentKeys(opts: {
  removeEventEquipmentIds: Iterable<string>;
  removableEquipment: {
    eventEquipmentId: string;
    itemId: string | null;
    systemId: string | null;
  }[];
}): { itemIds: Set<string>; systemIds: Set<string> } {
  const remove = new Set(opts.removeEventEquipmentIds);
  const itemIds = new Set<string>();
  const systemIds = new Set<string>();
  for (const row of opts.removableEquipment) {
    if (!remove.has(row.eventEquipmentId)) continue;
    if (row.itemId) itemIds.add(row.itemId);
    if (row.systemId) systemIds.add(row.systemId);
  }
  return { itemIds, systemIds };
}
