import type { CatalogRow } from "./catalog.data.ts";

export const DIET_PREFIX = "infoods:";

export const NUTRIENTS = ["energy", "protein", "carbs", "fat", "fiber", "sugar", "sodium"] as const;
export type Nutrient = (typeof NUTRIENTS)[number];

export const DIET_CODES: Readonly<Record<Nutrient, string>> = {
  energy: "infoods:ENERC",
  protein: "infoods:PRO-",
  carbs: "infoods:CHO-",
  fat: "infoods:FAT-",
  fiber: "infoods:FIB-",
  sugar: "infoods:SUGAR",
  sodium: "infoods:NA",
};

export const DIET_METRICS: readonly CatalogRow[] = [
  [DIET_CODES.energy, "Energy in food", "kcal", "cumulative"],
  [DIET_CODES.protein, "Protein in food", "g", "cumulative"],
  [DIET_CODES.carbs, "Carbohydrate in food", "g", "cumulative"],
  [DIET_CODES.fat, "Fat in food", "g", "cumulative"],
  [DIET_CODES.fiber, "Dietary fibre in food", "g", "cumulative"],
  [DIET_CODES.sugar, "Sugar in food", "g", "cumulative"],
  [DIET_CODES.sodium, "Sodium in food", "mg", "cumulative"],
];
