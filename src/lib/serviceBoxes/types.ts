import type { Payer } from "@/lib/payer/types";

export type ServiceCategory = {
  id: string;
  name: string;
  slug: string;
  sort_order: number;
  is_active?: boolean;
};

export type PackageItemRow = {
  id: string;
  package_id: string;
  service_category_id: string;
  name: string;
  client_facing_text: string | null;
  quantity: number;
  addon_id: string | null;
  internal_value: number | null;
  needed_role: string | null;
  sort_order: number;
};

/** Snapshot shape embedded in package_versions.snapshot.package_items. */
export type PackageItemSnapshot = Omit<PackageItemRow, "package_id"> & {
  package_id?: string;
};

export type MoneyBoxLineKind = "included" | "addon" | "fee";

export type MoneyBoxLine = {
  key: string;
  kind: MoneyBoxLineKind;
  label: string;
  quantity: number;
  /** Null for included package items (shown as "Included in [package]"). */
  amount: number | null;
  payer: Payer | null;
  neededRole: string | null;
  roleAssigned: boolean | null;
};

export type MoneyBoxCrew = {
  id: string;
  name: string;
  role: string | null;
  status: string | null;
};

export type MoneyBoxGear = {
  id: string;
  name: string;
  quantity: number;
};

export type MoneyServiceBox = {
  categoryId: string;
  name: string;
  slug: string;
  sortOrder: number;
  lines: MoneyBoxLine[];
  crew: MoneyBoxCrew[];
  gear: MoneyBoxGear[];
  /** True when the box has any line, crew, gear, or fee content. */
  hasContent: boolean;
};

export type ProfitBoxRow = {
  categoryId: string | "unassigned";
  name: string;
  revenue: number;
  cost: number;
  profit: number;
};

export type ProfitByService = {
  rows: ProfitBoxRow[];
  totalRevenue: number;
  totalCost: number;
  totalProfit: number;
  marginPct: number | null;
  feePerGuest: number | null;
};
