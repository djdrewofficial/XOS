/** Fixed gear type ids seeded by migration 00264. */

export const GEAR_TYPE_IDS = {
  uplights: "a1640001-0000-4000-8000-000000000001",
  djRack: "a1640001-0000-4000-8000-000000000002",
  wirelessMicKit: "a1640001-0000-4000-8000-000000000003",
  speaker: "a1640001-0000-4000-8000-000000000004",
  coldSpark: "a1640001-0000-4000-8000-000000000005",
  dancingClouds: "a1640001-0000-4000-8000-000000000006",
  movingHead: "a1640001-0000-4000-8000-000000000007",
  photoBoothKit: "a1640001-0000-4000-8000-000000000008",
} as const;

export type GearTypeSeedId = (typeof GEAR_TYPE_IDS)[keyof typeof GEAR_TYPE_IDS];

export const GEAR_TYPE_SEED = [
  { id: GEAR_TYPE_IDS.uplights, name: "Uplights", unit: "each", sort_order: 10 },
  { id: GEAR_TYPE_IDS.djRack, name: "DJ rack", unit: "case", sort_order: 20 },
  { id: GEAR_TYPE_IDS.wirelessMicKit, name: "Wireless mic kit", unit: "kit", sort_order: 30 },
  { id: GEAR_TYPE_IDS.speaker, name: "Speaker", unit: "each", sort_order: 40 },
  { id: GEAR_TYPE_IDS.coldSpark, name: "Cold spark machine", unit: "each", sort_order: 50 },
  { id: GEAR_TYPE_IDS.dancingClouds, name: "Dancing on the Clouds machine", unit: "each", sort_order: 60 },
  { id: GEAR_TYPE_IDS.movingHead, name: "Moving head", unit: "each", sort_order: 70 },
  { id: GEAR_TYPE_IDS.photoBoothKit, name: "Photo booth kit", unit: "kit", sort_order: 80 },
] as const;
