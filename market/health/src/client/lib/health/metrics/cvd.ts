import type { CatalogRow } from "./catalog.data.ts";

export const CVD_METRICS: readonly CatalogRow[] = [
  ["x:cvd_smoking", "Smoking (self-reported)", "", "none"],
  ["x:cvd_diabetes", "Diabetes (self-reported)", "", "none"],
  ["x:cvd_bp_med", "Blood pressure medicine (self-reported)", "", "none"],
  ["x:cvd_lipid_med", "Cholesterol medicine (self-reported)", "", "none"],
  ["x:cvd_known", "Known heart or blood vessel disease (self-reported)", "", "none"],
  ["x:cvd_fh", "Familial hypercholesterolaemia (self-reported)", "", "none"],
  ["x:cvd_ckd", "Chronic kidney disease (self-reported)", "", "none"],
  ["x:cvd_family", "Family history of heart attack or stroke (self-reported)", "", "none"],
  ["x:cvd_pregnant", "Pregnancy (self-reported)", "", "none"],
];
