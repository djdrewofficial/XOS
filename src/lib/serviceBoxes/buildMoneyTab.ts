import {
  computeProfitByService,
  emptyServiceBoxes,
  groupServiceBoxes,
  resolvePackageItems,
  staffServiceCategoryId,
} from "./index";
import { DEFAULT_SERVICE_CATEGORY_ID, SERVICE_CATEGORY_IDS } from "./ids";
import type { PackageItemRow, ProfitByService, ServiceCategory, MoneyServiceBox } from "./types";
import type { Payer } from "@/lib/payer/types";

export type BuildMoneyTabInput = {
  categories: ServiceCategory[];
  packageName: string | null;
  packageAmount: number;
  packageSnapshot: unknown | null;
  livePackageItems: PackageItemRow[];
  addons: Array<{
    id: string;
    name: string;
    quantity: number;
    amount: number;
    payer: Payer | null;
    serviceCategoryId: string | null;
  }>;
  fees: Array<{ key: string; label: string; amount: number; payer: Payer | null }>;
  staff: Array<{
    id: string;
    name: string;
    role: string | null;
    status: string | null;
    flatWage: number;
    service_category_id?: string | null;
  }>;
  gear: Array<{ id: string; name: string; quantity: number; service_category_id?: string | null }>;
  expenses: Array<{ amount: number; service_category_id?: string | null }>;
  guestCount: number | null;
  includeProfit: boolean;
};

export type BuiltMoneyTab = {
  boxes: MoneyServiceBox[];
  emptyBoxes: MoneyServiceBox[];
  packageItems: PackageItemRow[];
  fillsBoxes: string[];
  profit: ProfitByService | null;
};

/** Pure assembly of Money-tab v2 boxes + optional profit (gated by caller). */
export function buildMoneyTabModel(input: BuildMoneyTabInput): BuiltMoneyTab {
  const packageItems = resolvePackageItems({
    snapshot: input.packageSnapshot,
    liveItems: input.livePackageItems,
  });

  const boxes = groupServiceBoxes({
    categories: input.categories,
    packageName: input.packageName,
    packageItems,
    addons: input.addons,
    fees: input.fees,
    feesCategoryId: SERVICE_CATEGORY_IDS.fees,
    staff: input.staff,
    gear: input.gear,
  });

  const fillsBoxes = boxes
    .filter((b) => b.lines.some((l) => l.kind === "included"))
    .map((b) => b.name);

  let profit: ProfitByService | null = null;
  if (input.includeProfit) {
    const extraRevenueByCategory = new Map<string, number>();
    for (const a of input.addons) {
      const cat = a.serviceCategoryId || DEFAULT_SERVICE_CATEGORY_ID;
      extraRevenueByCategory.set(cat, (extraRevenueByCategory.get(cat) ?? 0) + a.amount);
    }
    for (const f of input.fees) {
      if (!f.amount) continue;
      const cat = SERVICE_CATEGORY_IDS.fees;
      extraRevenueByCategory.set(cat, (extraRevenueByCategory.get(cat) ?? 0) + f.amount);
    }

    const costByCategory = new Map<string, number>();
    for (const st of input.staff) {
      const cat = staffServiceCategoryId(st);
      if (!cat) continue;
      costByCategory.set(cat, (costByCategory.get(cat) ?? 0) + (Number(st.flatWage) || 0));
    }
    let unassignedCost = 0;
    for (const ex of input.expenses) {
      const amt = Number(ex.amount) || 0;
      if (ex.service_category_id) {
        costByCategory.set(
          ex.service_category_id,
          (costByCategory.get(ex.service_category_id) ?? 0) + amt,
        );
      } else {
        unassignedCost += amt;
      }
    }
    // Untagged staff wages (non-DJ) also land in Unassigned.
    for (const st of input.staff) {
      if (staffServiceCategoryId(st)) continue;
      unassignedCost += Number(st.flatWage) || 0;
    }

    profit = computeProfitByService({
      categories: input.categories,
      packageAmount: input.packageAmount,
      packageItems,
      extraRevenueByCategory,
      costByCategory,
      unassignedCost,
      guestCount: input.guestCount,
    });
  }

  return {
    boxes,
    emptyBoxes: emptyServiceBoxes(boxes),
    packageItems,
    fillsBoxes,
    profit,
  };
}
