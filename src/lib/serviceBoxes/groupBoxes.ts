import type { Payer } from "@/lib/payer/types";
import { DEFAULT_SERVICE_CATEGORY_ID } from "./ids";
import type {
  MoneyBoxCrew,
  MoneyBoxGear,
  MoneyBoxLine,
  MoneyServiceBox,
  PackageItemRow,
  ServiceCategory,
} from "./types";

const DJ_ROLE_RE = /\b(dj|mc|emcee|disc\s*jockey)\b/i;

export function isDjRole(role: string | null | undefined): boolean {
  return !!role && DJ_ROLE_RE.test(role);
}

/** Map a staff row to a service category: explicit tag, else DJ roles → DJ & MC. */
export function staffServiceCategoryId(
  staff: { service_category_id?: string | null; role?: string | null },
  defaultDjCategoryId: string = DEFAULT_SERVICE_CATEGORY_ID,
): string | null {
  if (staff.service_category_id) return staff.service_category_id;
  if (isDjRole(staff.role)) return defaultDjCategoryId;
  return null;
}

export function roleLooksAssigned(
  neededRole: string | null | undefined,
  crewRoles: Array<string | null | undefined>,
): boolean {
  if (!neededRole?.trim()) return true;
  const want = neededRole.trim().toLowerCase();
  return crewRoles.some((r) => {
    if (!r) return false;
    const have = r.trim().toLowerCase();
    return have === want || have.includes(want) || want.includes(have);
  });
}

export type AddonForBox = {
  id: string;
  name: string;
  quantity: number;
  amount: number;
  payer: Payer | null;
  /** From addon_categories.service_category_id; null → default box. */
  serviceCategoryId: string | null;
};

export type FeeForBox = {
  key: string;
  label: string;
  amount: number;
  payer: Payer | null;
};

export type StaffForBox = {
  id: string;
  name: string;
  role: string | null;
  status: string | null;
  service_category_id?: string | null;
};

export type GearForBox = {
  id: string;
  name: string;
  quantity: number;
  service_category_id?: string | null;
};

export type GroupBoxesInput = {
  categories: ServiceCategory[];
  packageName: string | null;
  packageItems: PackageItemRow[];
  addons: AddonForBox[];
  /** Overtime / travel / discounts → Fees & adjustments box. */
  fees: FeeForBox[];
  feesCategoryId: string;
  staff: StaffForBox[];
  gear: GearForBox[];
  defaultCategoryId?: string;
};

/** Build Money-tab service boxes. A box is "has content" when it has lines, crew, or gear. */
export function groupServiceBoxes(input: GroupBoxesInput): MoneyServiceBox[] {
  const cats = [...input.categories]
    .filter((c) => c.is_active !== false)
    .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
  const preferred = input.defaultCategoryId || DEFAULT_SERVICE_CATEGORY_ID;
  const fallback = cats.some((c) => c.id === preferred) ? preferred : (cats[0]?.id ?? preferred);

  const byCat = new Map<string, MoneyServiceBox>();
  for (const c of cats) {
    byCat.set(c.id, {
      categoryId: c.id,
      name: c.name,
      slug: c.slug,
      sortOrder: c.sort_order,
      lines: [],
      crew: [],
      gear: [],
      hasContent: false,
    });
  }

  const ensure = (catId: string | null | undefined): MoneyServiceBox | null => {
    const id = catId && byCat.has(catId) ? catId : fallback;
    return byCat.get(id) ?? null;
  };

  for (const it of input.packageItems) {
    const box = ensure(it.service_category_id);
    if (!box) continue;
    const line: MoneyBoxLine = {
      key: `pkg:${it.id}`,
      kind: "included",
      label: it.client_facing_text?.trim() || it.name,
      quantity: it.quantity,
      amount: null,
      payer: null,
      neededRole: it.needed_role,
      roleAssigned: null,
    };
    box.lines.push(line);
  }

  for (const a of input.addons) {
    const box = ensure(a.serviceCategoryId);
    if (!box) continue;
    box.lines.push({
      key: `addon:${a.id}`,
      kind: "addon",
      label: a.name,
      quantity: a.quantity,
      amount: a.amount,
      payer: a.payer,
      neededRole: null,
      roleAssigned: null,
    });
  }

  for (const f of input.fees) {
    if (!f.amount) continue;
    const box = byCat.get(input.feesCategoryId) ?? ensure(input.feesCategoryId);
    if (!box) continue;
    box.lines.push({
      key: f.key,
      kind: "fee",
      label: f.label,
      quantity: 1,
      amount: f.amount,
      payer: f.payer,
      neededRole: null,
      roleAssigned: null,
    });
  }

  for (const st of input.staff) {
    const catId = staffServiceCategoryId(st, fallback);
    if (!catId) continue;
    const box = ensure(catId);
    if (!box) continue;
    const crew: MoneyBoxCrew = {
      id: st.id,
      name: st.name,
      role: st.role,
      status: st.status,
    };
    box.crew.push(crew);
  }

  for (const g of input.gear) {
    if (!g.service_category_id) continue;
    const box = ensure(g.service_category_id);
    if (!box) continue;
    const gear: MoneyBoxGear = { id: g.id, name: g.name, quantity: g.quantity };
    box.gear.push(gear);
  }

  // Fill roleAssigned on included lines that declare needed_role.
  for (const box of byCat.values()) {
    const roles = box.crew.map((c) => c.role);
    for (const line of box.lines) {
      if (line.kind === "included" && line.neededRole) {
        line.roleAssigned = roleLooksAssigned(line.neededRole, roles);
      }
    }
    box.hasContent = box.lines.length > 0 || box.crew.length > 0 || box.gear.length > 0;
  }

  return cats.map((c) => byCat.get(c.id)!).filter(Boolean);
}

/** Categories that currently have nothing (for "+ Add service"). */
export function emptyServiceBoxes(boxes: MoneyServiceBox[]): MoneyServiceBox[] {
  return boxes.filter((b) => !b.hasContent);
}
