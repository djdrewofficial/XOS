import type { PackageItemRow, PackageItemSnapshot } from "./types";

/** Read package_items from a pinned package_versions.snapshot, or null if absent. */
export function packageItemsFromSnapshot(snapshot: unknown): PackageItemSnapshot[] | null {
  if (!snapshot || typeof snapshot !== "object") return null;
  const items = (snapshot as { package_items?: unknown }).package_items;
  if (!Array.isArray(items)) return null;
  return items
    .filter((row): row is Record<string, unknown> => !!row && typeof row === "object")
    .map((row, i) => ({
      id: String(row.id ?? `snap-${i}`),
      package_id: row.package_id != null ? String(row.package_id) : undefined,
      service_category_id: String(row.service_category_id ?? ""),
      name: String(row.name ?? "Item"),
      client_facing_text: row.client_facing_text == null ? null : String(row.client_facing_text),
      quantity: Number(row.quantity ?? 1) || 1,
      addon_id: row.addon_id == null ? null : String(row.addon_id),
      internal_value: row.internal_value == null || row.internal_value === "" ? null : Number(row.internal_value),
      needed_role: row.needed_role == null || row.needed_role === "" ? null : String(row.needed_role),
      sort_order: Number(row.sort_order ?? i * 10) || 0,
    }))
    .filter((r) => r.service_category_id && r.name);
}

/** Prefer pinned snapshot items; fall back to live package_items. */
export function resolvePackageItems(input: {
  snapshot: unknown | null | undefined;
  liveItems: PackageItemRow[];
}): PackageItemRow[] {
  const fromSnap = packageItemsFromSnapshot(input.snapshot);
  if (fromSnap && fromSnap.length > 0) {
    return fromSnap.map((s, i) => ({
      id: s.id,
      package_id: s.package_id ?? input.liveItems[0]?.package_id ?? "",
      service_category_id: s.service_category_id,
      name: s.name,
      client_facing_text: s.client_facing_text,
      quantity: s.quantity,
      addon_id: s.addon_id,
      internal_value: s.internal_value == null || Number.isNaN(s.internal_value) ? null : s.internal_value,
      needed_role: s.needed_role,
      sort_order: s.sort_order ?? i * 10,
    }));
  }
  return [...input.liveItems].sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
}

/** Embed package_items into a packages-row snapshot object for package_versions. */
export function embedPackageItemsInSnapshot(
  packageRow: Record<string, unknown>,
  items: PackageItemRow[],
): Record<string, unknown> {
  return {
    ...packageRow,
    package_items: items.map((it) => ({
      id: it.id,
      package_id: it.package_id,
      service_category_id: it.service_category_id,
      name: it.name,
      client_facing_text: it.client_facing_text,
      quantity: it.quantity,
      addon_id: it.addon_id,
      internal_value: it.internal_value,
      needed_role: it.needed_role,
      sort_order: it.sort_order,
    })),
  };
}
