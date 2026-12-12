/**
 * Pure helpers for event gear requirements: merge package/addon defaults into
 * existing rows without deleting manuals, and compute needed vs assigned.
 */

export type GearRequirementSource = "package" | "addon" | "manual";

export type GearRequirementRow = {
  id?: string;
  gear_type_id: string;
  quantity: number;
  service_category_id?: string | null;
  source: GearRequirementSource;
  venue_provides?: boolean;
};

export type GearDefaultRow = {
  gear_type_id: string | null;
  quantity: number;
  service_category_id?: string | null;
  /** Multiplier for addon quantity on the event (default 1). */
  event_quantity?: number;
};

export type DesiredRequirement = {
  gear_type_id: string;
  quantity: number;
  service_category_id: string | null;
  source: "package" | "addon";
};

/** Collapse defaults that share a gear_type into one desired row. */
export function desiredFromDefaults(
  defaults: GearDefaultRow[],
  source: "package" | "addon",
): DesiredRequirement[] {
  const map = new Map<string, DesiredRequirement>();
  for (const d of defaults) {
    if (!d.gear_type_id) continue;
    const qty = Math.max(1, Math.round(Number(d.quantity) * Number(d.event_quantity ?? 1)));
    const prev = map.get(d.gear_type_id);
    if (prev) {
      prev.quantity += qty;
      if (!prev.service_category_id && d.service_category_id) {
        prev.service_category_id = d.service_category_id;
      }
    } else {
      map.set(d.gear_type_id, {
        gear_type_id: d.gear_type_id,
        quantity: qty,
        service_category_id: d.service_category_id ?? null,
        source,
      });
    }
  }
  return [...map.values()];
}

export type SyncPlan = {
  /** Insert or update auto rows. */
  upserts: DesiredRequirement[];
  /** Auto rows (package/addon) to delete because the type is no longer needed. */
  deleteIds: string[];
  /** Manual rows left untouched. */
  keptManual: GearRequirementRow[];
};

/**
 * Idempotent sync plan: upsert package/addon desired rows; never delete manuals;
 * remove stale auto rows whose type is gone from desired.
 */
export function planRequirementSync(args: {
  existing: GearRequirementRow[];
  packageDesired: DesiredRequirement[];
  addonDesired: DesiredRequirement[];
}): SyncPlan {
  const manuals = args.existing.filter((r) => r.source === "manual");
  const auto = args.existing.filter((r) => r.source === "package" || r.source === "addon");
  const desired = [...args.packageDesired, ...args.addonDesired];
  const desiredKeys = new Set(desired.map((d) => `${d.source}:${d.gear_type_id}`));

  const deleteIds: string[] = [];
  for (const row of auto) {
    const key = `${row.source}:${row.gear_type_id}`;
    if (!desiredKeys.has(key) && row.id) deleteIds.push(row.id);
  }

  return {
    upserts: desired,
    deleteIds,
    keptManual: manuals,
  };
}

export type NeedVsAssigned = {
  gear_type_id: string;
  name: string;
  needed: number;
  assigned: number;
  venue_provides: boolean;
  covered: boolean;
  short_by: number;
};

/** Sum assigned contents against needed quantity (venue_provides → needed 0). */
export function needVsAssigned(args: {
  requirements: Array<{
    gear_type_id: string;
    quantity: number;
    venue_provides?: boolean;
    name?: string;
  }>;
  /** Assigned quantity per gear_type (sum of case contents_qty). */
  assignedByType: Map<string, number>;
  namesByType?: Map<string, string>;
}): NeedVsAssigned[] {
  const byType = new Map<
    string,
    { needed: number; venue: boolean; name: string }
  >();
  for (const r of args.requirements) {
    const cur = byType.get(r.gear_type_id) ?? {
      needed: 0,
      venue: true,
      name: r.name ?? args.namesByType?.get(r.gear_type_id) ?? "Gear",
    };
    if (r.venue_provides) {
      // venue provides this row's qty; still track name
    } else {
      cur.needed += Number(r.quantity) || 0;
      cur.venue = false;
    }
    if (r.name) cur.name = r.name;
    // venue_provides only if EVERY row for the type is venue-provided
    if (!r.venue_provides) cur.venue = false;
    byType.set(r.gear_type_id, cur);
  }

  const out: NeedVsAssigned[] = [];
  for (const [gear_type_id, cur] of byType) {
    const assigned = args.assignedByType.get(gear_type_id) ?? 0;
    const needed = cur.venue ? 0 : cur.needed;
    const short_by = Math.max(needed - assigned, 0);
    out.push({
      gear_type_id,
      name: cur.name,
      needed,
      assigned,
      venue_provides: cur.venue,
      covered: needed === 0 || assigned >= needed,
      short_by,
    });
  }
  return out;
}

/** Company-wide shortage for a date: demand vs active case capacity. */
export function shortageMath(args: {
  neededByType: Map<string, number>;
  capacityByType: Map<string, number>;
  namesByType?: Map<string, string>;
}): Array<{ gear_type_id: string; name: string; needed: number; capacity: number; short_by: number }> {
  const out: Array<{
    gear_type_id: string;
    name: string;
    needed: number;
    capacity: number;
    short_by: number;
  }> = [];
  for (const [gear_type_id, needed] of args.neededByType) {
    const capacity = args.capacityByType.get(gear_type_id) ?? 0;
    const short_by = Math.max(needed - capacity, 0);
    if (short_by > 0) {
      out.push({
        gear_type_id,
        name: args.namesByType?.get(gear_type_id) ?? "Gear",
        needed,
        capacity,
        short_by,
      });
    }
  }
  return out;
}
