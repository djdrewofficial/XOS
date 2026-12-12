import { staffServiceCategoryId, roleLooksAssigned } from "@/lib/serviceBoxes/groupBoxes";
import { DEFAULT_SERVICE_CATEGORY_ID } from "@/lib/serviceBoxes/ids";
import type { ServiceCategory } from "@/lib/serviceBoxes/types";
import { displayStaffName } from "./freeStaff";
import type { NeedVsAssigned } from "./requirements";

export type CrewStaffRow = {
  id: string;
  role: string | null;
  service_category_id?: string | null;
  employee?: {
    first_name?: string | null;
    last_name?: string | null;
    stage_name?: string | null;
  } | null;
  notified_at?: string | null;
  confirmed_at?: string | null;
  checked_in_at?: string | null;
  checked_out_at?: string | null;
  created_at?: string | null;
  // pay fields optional (may be stripped)
  flat_wage?: number | null;
  pay_type?: string | null;
  hourly_rate_override?: number | null;
  start_time?: string | null;
  end_time?: string | null;
  notes?: string | null;
  portal_visible?: boolean;
  timesheet_status?: string | null;
  timesheet_hours?: number | null;
  timesheet_amount?: number | null;
  employee_id?: string | null;
};

export type PackageItemNeed = {
  id: string;
  name: string;
  needed_role: string | null;
  service_category_id: string;
};

export type CrewBox = {
  categoryId: string;
  name: string;
  slug: string;
  sortOrder: number;
  staff: CrewStaffRow[];
  roleWarnings: Array<{ itemName: string; neededRole: string }>;
  gearNeeds: NeedVsAssigned[];
};

/**
 * Group staff + gear needs into service boxes for the Crew & Gear tab.
 * DJ roles without an explicit tag land in DJ & MC.
 */
export function groupCrewByServiceBox(args: {
  categories: ServiceCategory[];
  staff: CrewStaffRow[];
  packageItems?: PackageItemNeed[];
  gearNeeds?: NeedVsAssigned[];
  gearServiceCategoryByType?: Map<string, string | null>;
  defaultCategoryId?: string;
}): CrewBox[] {
  const preferred = args.defaultCategoryId || DEFAULT_SERVICE_CATEGORY_ID;
  const cats = [...args.categories]
    .filter((c) => c.is_active !== false)
    .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));

  const boxes = new Map<string, CrewBox>();
  for (const c of cats) {
    boxes.set(c.id, {
      categoryId: c.id,
      name: c.name,
      slug: c.slug,
      sortOrder: c.sort_order,
      staff: [],
      roleWarnings: [],
      gearNeeds: [],
    });
  }

  const ensure = (id: string | null): string => {
    if (id && boxes.has(id)) return id;
    if (boxes.has(preferred)) return preferred;
    return cats[0]?.id ?? preferred;
  };

  for (const s of args.staff) {
    const catId = ensure(staffServiceCategoryId(s, preferred));
    boxes.get(catId)!.staff.push(s);
  }

  const roles = args.staff.map((s) => s.role);
  for (const item of args.packageItems ?? []) {
    if (!item.needed_role?.trim()) continue;
    if (roleLooksAssigned(item.needed_role, roles)) continue;
    const catId = ensure(item.service_category_id);
    boxes.get(catId)!.roleWarnings.push({
      itemName: item.name,
      neededRole: item.needed_role.trim(),
    });
  }

  for (const need of args.gearNeeds ?? []) {
    const fromMap = args.gearServiceCategoryByType?.get(need.gear_type_id) ?? null;
    const catId = ensure(fromMap);
    boxes.get(catId)!.gearNeeds.push(need);
  }

  return [...boxes.values()]
    .filter((b) => b.staff.length > 0 || b.roleWarnings.length > 0 || b.gearNeeds.length > 0)
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

export { displayStaffName };
