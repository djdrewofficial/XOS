/** Fixed service category ids seeded by migration 00263. */

export const SERVICE_CATEGORY_IDS = {
  djMc: "a1630001-0000-4000-8000-000000000001",
  photoBooth: "a1630001-0000-4000-8000-000000000002",
  specialEffects: "a1630001-0000-4000-8000-000000000003",
  lighting: "a1630001-0000-4000-8000-000000000004",
  fees: "a1630001-0000-4000-8000-000000000005",
} as const;

export type ServiceCategorySlug =
  | "dj_mc"
  | "photo_booth"
  | "special_effects"
  | "lighting"
  | "fees";

export const DEFAULT_SERVICE_CATEGORY_ID = SERVICE_CATEGORY_IDS.djMc;

export const SERVICE_CATEGORY_SEED = [
  { id: SERVICE_CATEGORY_IDS.djMc, name: "DJ & MC", slug: "dj_mc" as const, sort_order: 10 },
  { id: SERVICE_CATEGORY_IDS.photoBooth, name: "Photo Booth & Photos", slug: "photo_booth" as const, sort_order: 20 },
  { id: SERVICE_CATEGORY_IDS.specialEffects, name: "Special Effects", slug: "special_effects" as const, sort_order: 30 },
  { id: SERVICE_CATEGORY_IDS.lighting, name: "Lighting", slug: "lighting" as const, sort_order: 40 },
  { id: SERVICE_CATEGORY_IDS.fees, name: "Fees & adjustments", slug: "fees" as const, sort_order: 50 },
] as const;
