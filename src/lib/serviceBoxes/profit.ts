import { DEFAULT_SERVICE_CATEGORY_ID } from "./ids";
import type { PackageItemRow, ProfitByService, ProfitBoxRow, ServiceCategory } from "./types";

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Split package price across boxes by package_items.internal_value.
    If every weight is null/0, all package revenue goes to DJ & MC (first box). */
export function splitPackageRevenueByItems(input: {
  packageAmount: number;
  items: PackageItemRow[];
  defaultCategoryId?: string;
}): Map<string, number> {
  const out = new Map<string, number>();
  const amount = Number(input.packageAmount) || 0;
  if (amount === 0) return out;

  const weights = new Map<string, number>();
  let sum = 0;
  for (const it of input.items) {
    const w = Number(it.internal_value) || 0;
    if (w <= 0) continue;
    const cat = it.service_category_id || input.defaultCategoryId || DEFAULT_SERVICE_CATEGORY_ID;
    weights.set(cat, (weights.get(cat) ?? 0) + w);
    sum += w;
  }

  if (sum <= 0) {
    const fallback = input.defaultCategoryId || DEFAULT_SERVICE_CATEGORY_ID;
    out.set(fallback, round2(amount));
    return out;
  }

  let allocated = 0;
  const entries = [...weights.entries()];
  entries.forEach(([cat, w], i) => {
    const share = i === entries.length - 1 ? round2(amount - allocated) : round2((amount * w) / sum);
    allocated = round2(allocated + share);
    out.set(cat, round2((out.get(cat) ?? 0) + share));
  });
  return out;
}

export type ProfitInput = {
  categories: ServiceCategory[];
  packageAmount: number;
  packageItems: PackageItemRow[];
  /** Extra revenue per service category (paid add-ons, fees tagged to Fees box, etc.). */
  extraRevenueByCategory: Map<string, number>;
  /** Wage cost per category (staff tagged / DJ roles → DJ & MC). */
  costByCategory: Map<string, number>;
  /** Expense amounts with no service_category_id. */
  unassignedCost: number;
  guestCount: number | null;
};

/** Revenue / cost / profit per service box + totals. Pure math for unit tests. */
export function computeProfitByService(input: ProfitInput): ProfitByService {
  const cats = [...input.categories]
    .filter((c) => c.is_active !== false)
    .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
  const known = new Set(cats.map((c) => c.id));
  // Revenue tagged to a missing/inactive box lands in the first box and cost in
  // Unassigned, so total revenue always equals the event total.
  const firstBox = known.has(DEFAULT_SERVICE_CATEGORY_ID) ? DEFAULT_SERVICE_CATEGORY_ID : (cats[0]?.id ?? DEFAULT_SERVICE_CATEGORY_ID);

  const revenueByCat = new Map<string, number>();
  const addRevenue = (catId: string, amt: number) => {
    const id = known.has(catId) ? catId : firstBox;
    revenueByCat.set(id, (revenueByCat.get(id) ?? 0) + amt);
  };
  const packageSplit = splitPackageRevenueByItems({
    packageAmount: input.packageAmount,
    items: input.packageItems,
    defaultCategoryId: firstBox,
  });
  for (const [cat, amt] of packageSplit) addRevenue(cat, amt);
  for (const [cat, amt] of input.extraRevenueByCategory) addRevenue(cat, amt);

  let unassignedCost = Number(input.unassignedCost) || 0;
  const costByCat = new Map<string, number>();
  for (const [cat, amt] of input.costByCategory) {
    if (known.has(cat)) costByCat.set(cat, (costByCat.get(cat) ?? 0) + amt);
    else unassignedCost += amt;
  }

  const rows: ProfitBoxRow[] = [];
  for (const cat of cats) {
    const revenue = round2(revenueByCat.get(cat.id) ?? 0);
    const cost = round2(costByCat.get(cat.id) ?? 0);
    if (revenue === 0 && cost === 0) continue;
    rows.push({
      categoryId: cat.id,
      name: cat.name,
      revenue,
      cost,
      profit: round2(revenue - cost),
    });
  }

  const unassigned = round2(unassignedCost);
  if (unassigned !== 0) {
    rows.push({
      categoryId: "unassigned",
      name: "Unassigned",
      revenue: 0,
      cost: unassigned,
      profit: round2(0 - unassigned),
    });
  }

  const totalRevenue = round2(rows.reduce((s, r) => s + r.revenue, 0));
  const totalCost = round2(rows.reduce((s, r) => s + r.cost, 0));
  const totalProfit = round2(totalRevenue - totalCost);
  const marginPct = totalRevenue > 0 ? Math.round((totalProfit / totalRevenue) * 1000) / 10 : null;
  const guests = input.guestCount && input.guestCount > 0 ? input.guestCount : null;
  const feePerGuest = guests ? round2(totalRevenue / guests) : null;

  return { rows, totalRevenue, totalCost, totalProfit, marginPct, feePerGuest };
}
