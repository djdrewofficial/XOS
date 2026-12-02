/* Change an event's package with explicit add-on/equipment removal choices,
   override clearing, deposit rules, and a rich Event Log entry.

   NOT a "use server" module — callers (server actions / MCP) pass a Supabase
   client and handle auth (requireModule events edit + officeOnly). */
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { assignAddonSections } from "@/lib/planning";
import { resolvePackagePrice, type PackageDatePriceRow, type PackagePriceInput } from "@/lib/packagePricing";
import {
  buildRemovableAddons,
  buildRemovableEquipment,
  computeProjectedTotal,
  confirmedRemovalAddonIds,
  effectiveLinePrice,
  filterNewDefaultAddonLines,
  formatPackageChangeLog,
  hasSignedOrSentAgreement,
  shouldApplyDepositDefault,
  type RemovableAddon,
  type RemovableEquipment,
} from "@/lib/changePackageLogic";

export type {
  RemovableAddon,
  RemovableEquipment,
} from "@/lib/changePackageLogic";

export {
  buildRemovableAddons,
  buildRemovableEquipment,
  computeProjectedTotal,
  confirmedRemovalAddonIds,
  confirmedRemovalEquipmentKeys,
  effectiveLinePrice,
  filterNewDefaultAddonLines,
  formatPackageChangeLog,
  hasSignedOrSentAgreement,
  packageOverrideOnPackageChange,
  resolveEditFormPackageOverride,
  shouldApplyDepositDefault,
} from "@/lib/changePackageLogic";

export type PackageChangePreview = {
  eventId: string;
  eventDate: string | null;
  oldPackage: { id: string | null; name: string; price: number };
  newPackage: { id: string; name: string; price: number };
  projectedTotal: number;
  approvedPaid: number;
  projectedBalance: number;
  removableAddons: RemovableAddon[];
  removableEquipment: RemovableEquipment[];
  hasSignedOrSentAgreement: boolean;
  agreementLabels: string[];
  hasApprovedPayments: boolean;
  currentDeposit: number;
};

export type ChangePackageInput = {
  eventId: string;
  newPackageId: string;
  /** When set, keep this as package_price_override; otherwise clear and let date/weekday pricing apply. */
  customPrice?: number | null;
  removeEventAddonIds?: string[];
  removeEventEquipmentIds?: string[];
  actor?: string;
};

export type ChangePackageResult = {
  ok: true;
  hasSignedOrSentAgreement: boolean;
  agreementLabels: string[];
  oldPackageName: string;
  oldPrice: number;
  newPackageName: string;
  newPrice: number;
  removedAddonNames: string[];
};

async function loadDateRanges(
  supabase: SupabaseClient,
  packageId: string,
  eventDate: string | null,
): Promise<PackageDatePriceRow[]> {
  if (!eventDate) return [];
  const { data } = await supabase
    .from("package_date_prices")
    .select("price, start_date, end_date, created_at")
    .eq("package_id", packageId)
    .lte("start_date", eventDate)
    .gte("end_date", eventDate)
    .order("created_at", { ascending: false });
  return (data ?? []) as PackageDatePriceRow[];
}

async function loadPackage(
  supabase: SupabaseClient,
  packageId: string,
): Promise<(PackagePriceInput & { id: string; name: string; deposit_value?: number; deposit_pct?: number | null }) | null> {
  const { data } = await supabase
    .from("packages")
    .select("id, name, default_price, weekday_prices, deposit_value, deposit_pct")
    .eq("id", packageId)
    .maybeSingle();
  return data as (PackagePriceInput & { id: string; name: string; deposit_value?: number; deposit_pct?: number | null }) | null;
}

/** Preview a package change for the confirmation dialog. */
export async function previewPackageChange(
  supabase: SupabaseClient,
  eventId: string,
  newPackageId: string,
  opts?: { removeEventAddonIds?: string[] },
): Promise<PackageChangePreview> {
  const { data: event } = await supabase
    .from("events")
    .select(
      "id, event_date, package_id, package_price_override, package_price_locked, deposit_value, overtime_fee, travel_fee, discount1_amount, discount2_amount, venue_id, package:packages(id, name, default_price, weekday_prices)",
    )
    .eq("id", eventId)
    .single();
  if (!event) throw new Error("Event not found.");

  const newPkg = await loadPackage(supabase, newPackageId);
  if (!newPkg) throw new Error("Package not found.");

  const eventDate = (event.event_date as string | null) ?? null;
  const oldPkgJoin = event.package as unknown as (PackagePriceInput & { id: string; name: string }) | null;
  const oldId = (event.package_id as string | null) ?? null;

  const [oldRanges, newRanges, addonRes, equipRes, oldAddonDefs, newAddonDefs, oldEquipDefs, newEquipDefs, payRes, docRes, venueRes] =
    await Promise.all([
      oldId ? loadDateRanges(supabase, oldId, eventDate) : Promise.resolve([] as PackageDatePriceRow[]),
      loadDateRanges(supabase, newPackageId, eventDate),
      supabase
        .from("event_addons")
        .select("id, addon_id, quantity, price_override, price_locked, addon:addons(id, name, default_price)")
        .eq("event_id", eventId),
      supabase
        .from("event_equipment")
        .select("id, item_id, system_id, quantity, item:equipment_items(name), system:equipment_systems(name)")
        .eq("event_id", eventId),
      oldId
        ? supabase.from("package_addon_defaults").select("addon_id, quantity").eq("package_id", oldId)
        : Promise.resolve({ data: [] as { addon_id: string; quantity: number }[] }),
      supabase.from("package_addon_defaults").select("addon_id, quantity").eq("package_id", newPackageId),
      oldId
        ? supabase.from("package_equipment_defaults").select("item_id, system_id, quantity").eq("package_id", oldId)
        : Promise.resolve({ data: [] as { item_id: string | null; system_id: string | null; quantity: number }[] }),
      supabase.from("package_equipment_defaults").select("item_id, system_id, quantity").eq("package_id", newPackageId),
      supabase.from("payments").select("amount, status").eq("event_id", eventId).is("deleted_at", null),
      supabase.from("documents").select("status, signed_at, title, doc_type").eq("event_id", eventId),
      event.venue_id
        ? supabase.from("venues").select("setup_fee").eq("id", event.venue_id).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

  const eventAddons = (addonRes.data ?? []) as {
    id: string;
    addon_id: string;
    quantity: number;
    price_override?: number | null;
    price_locked?: number | null;
    addon?: { id?: string; name?: string | null; default_price?: number | null } | null;
  }[];

  const oldDefaultAddonIds = new Set((oldAddonDefs.data ?? []).map((a) => a.addon_id));
  const newDefaultAddonIds = new Set((newAddonDefs.data ?? []).map((a) => a.addon_id));
  const removableAddons = buildRemovableAddons({ eventAddons, oldDefaultAddonIds, newDefaultAddonIds });
  const removableEquipment = buildRemovableEquipment({
    eventEquipment: (equipRes.data ?? []) as {
      id: string;
      item_id?: string | null;
      system_id?: string | null;
      quantity?: number | null;
      item?: { name?: string | null } | null;
      system?: { name?: string | null } | null;
    }[],
    oldDefaults: oldEquipDefs.data ?? [],
    newDefaults: newEquipDefs.data ?? [],
  });

  // Default preview assumes every removable line is removed (matches dialog pre-check).
  const removeSet = new Set(opts?.removeEventAddonIds ?? removableAddons.map((a) => a.eventAddonId));
  const remaining = eventAddons.filter((a) => !removeSet.has(a.id));
  const remainingIds = new Set(remaining.map((a) => a.addon_id));
  const skipReaddAddonIds = confirmedRemovalAddonIds({
    removeEventAddonIds: removeSet,
    removableAddons,
  });

  const newDefaultCandidates = newAddonDefs.data ?? [];
  let newDefaultLines: { quantity: number; unitPrice: number }[] = [];
  if (newDefaultCandidates.length) {
    const { data: catalog } = await supabase
      .from("addons")
      .select("id, default_price")
      .in(
        "id",
        newDefaultCandidates.map((a) => a.addon_id),
      );
    const priceById = new Map((catalog ?? []).map((a) => [a.id as string, Number(a.default_price)]));
    newDefaultLines = filterNewDefaultAddonLines({
      newDefaults: newDefaultCandidates,
      remainingAddonIds: remainingIds,
      skipReaddAddonIds,
      priceById,
    });
  }

  const oldPrice =
    event.package_price_override != null
      ? Number(event.package_price_override)
      : event.package_price_locked != null
        ? Number(event.package_price_locked)
        : oldPkgJoin
          ? resolvePackagePrice(oldPkgJoin, eventDate, oldRanges)
          : 0;
  const newPrice = resolvePackagePrice(newPkg, eventDate, newRanges);

  const approved = (payRes.data ?? []).filter((p) => p.status !== "pending");
  const approvedPaid = approved.reduce((s, p) => s + Number(p.amount), 0);
  const venueSetupFee = Number((venueRes.data as { setup_fee?: number } | null)?.setup_fee ?? 0);

  const projectedTotal = computeProjectedTotal({
    newPackagePrice: newPrice,
    overtimeFee: Number(event.overtime_fee ?? 0),
    travelFee: Number(event.travel_fee ?? 0),
    discount1: Number(event.discount1_amount ?? 0),
    discount2: Number(event.discount2_amount ?? 0),
    venueSetupFee,
    remainingAddonLines: remaining.map((a) => ({
      quantity: Number(a.quantity) || 1,
      unitPrice: effectiveLinePrice({
        price_override: a.price_override,
        price_locked: a.price_locked,
        default_price: a.addon?.default_price,
      }),
    })),
    newDefaultAddonLines: newDefaultLines,
  });

  const agreement = hasSignedOrSentAgreement(
    (docRes.data ?? []) as { status?: string | null; signed_at?: string | null; title?: string | null; doc_type?: string | null }[],
  );

  return {
    eventId,
    eventDate,
    oldPackage: {
      id: oldId,
      name: oldPkgJoin?.name ?? (oldId ? "Previous package" : "No package"),
      price: oldPrice,
    },
    newPackage: { id: newPackageId, name: newPkg.name, price: newPrice },
    projectedTotal,
    approvedPaid,
    projectedBalance: projectedTotal - approvedPaid,
    removableAddons,
    removableEquipment,
    hasSignedOrSentAgreement: agreement.has,
    agreementLabels: agreement.labels,
    hasApprovedPayments: approved.length > 0,
    currentDeposit: Number(event.deposit_value ?? 0),
  };
}

/** Apply a confirmed package change via the atomic change_event_package RPC.
    Never touches payment rows. Confirmed removals stay removed (not re-added
    as new package defaults). */
export async function changeEventPackage(
  supabase: SupabaseClient,
  input: ChangePackageInput,
): Promise<ChangePackageResult> {
  const { eventId, newPackageId } = input;
  if (!newPackageId) throw new Error("Choose a package.");

  const preview = await previewPackageChange(supabase, eventId, newPackageId, {
    removeEventAddonIds: input.removeEventAddonIds,
  });

  if (preview.oldPackage.id === newPackageId) {
    throw new Error("That package is already on this event.");
  }

  const removeAddonIds = [...(input.removeEventAddonIds ?? [])];
  const removeEquipIds = [...(input.removeEventEquipmentIds ?? [])];

  const allowedAddonIds = new Set(preview.removableAddons.map((a) => a.eventAddonId));
  const allowedEquipIds = new Set(preview.removableEquipment.map((e) => e.eventEquipmentId));
  for (const id of removeAddonIds) {
    if (!allowedAddonIds.has(id)) throw new Error("Invalid add-on removal.");
  }
  for (const id of removeEquipIds) {
    if (!allowedEquipIds.has(id)) throw new Error("Invalid equipment removal.");
  }

  const removedAddonNames = preview.removableAddons
    .filter((a) => removeAddonIds.includes(a.eventAddonId))
    .map((a) => a.name);

  const custom =
    input.customPrice != null && Number.isFinite(Number(input.customPrice))
      ? Math.max(0, Number(input.customPrice))
      : null;
  const newPrice = custom ?? preview.newPackage.price;

  const skipDeposit = !shouldApplyDepositDefault({
    hasApprovedPayments: preview.hasApprovedPayments,
    currentDeposit: preview.currentDeposit,
  });

  const log = formatPackageChangeLog({
    oldPackageName: preview.oldPackage.name,
    oldPrice: preview.oldPackage.price,
    newPackageName: preview.newPackage.name,
    newPrice,
    removedAddonNames,
  });

  const { data, error } = await supabase.rpc("change_event_package", {
    p_event_id: eventId,
    p_new_package_id: newPackageId,
    p_custom_price: custom,
    p_remove_event_addon_ids: removeAddonIds,
    p_remove_event_equipment_ids: removeEquipIds,
    p_skip_deposit: skipDeposit,
    p_actor: input.actor ?? null,
    p_log_action: log,
  });
  if (error) throw new Error(error.message || "Could not change the package.");

  const result = (data ?? {}) as {
    ok?: boolean;
    old_package_name?: string;
    old_price?: number;
    new_package_name?: string;
    new_price?: number;
    added_addon_ids?: string[];
  };
  if (!result.ok) throw new Error("Could not change the package.");

  // Planner sections stay app-side (template seeding); money/logistics already committed atomically.
  for (const addonId of result.added_addon_ids ?? []) {
    try {
      await assignAddonSections(eventId, addonId);
    } catch {
      // Non-fatal: package + fees already saved; planner can be reseeded later.
    }
  }

  return {
    ok: true,
    hasSignedOrSentAgreement: preview.hasSignedOrSentAgreement,
    agreementLabels: preview.agreementLabels,
    oldPackageName: result.old_package_name ?? preview.oldPackage.name,
    oldPrice: Number(result.old_price ?? preview.oldPackage.price),
    newPackageName: result.new_package_name ?? preview.newPackage.name,
    newPrice: Number(result.new_price ?? newPrice),
    removedAddonNames,
  };
}
