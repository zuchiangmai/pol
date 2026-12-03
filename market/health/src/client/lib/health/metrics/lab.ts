import type { CatalogRow } from "./catalog.data.ts";
import { COMMON_LABS } from "./lab-common.data.ts";

const NAMED: readonly CatalogRow[] = [
  ["loinc:770-8", "Neutrophils/Leukocytes in Blood by Automated count", "%", "instant"],
  ["loinc:736-9", "Lymphocytes/Leukocytes in Blood by Automated count", "%", "instant"],
  ["loinc:5905-5", "Monocytes/Leukocytes in Blood by Automated count", "%", "instant"],
  ["loinc:713-8", "Eosinophils/Leukocytes in Blood by Automated count", "%", "instant"],
  ["loinc:706-2", "Basophils/Leukocytes in Blood by Automated count", "%", "instant"],
  ["loinc:4544-3", "Hematocrit [Volume Fraction] of Blood by Automated count", "%", "instant"],
  ["loinc:787-2", "MCV [Entitic mean volume] in Red Blood Cells by Automated count", "fL", "instant"],
  ["loinc:785-6", "MCH [Entitic mass] by Automated count", "pg", "instant"],
  ["loinc:786-4", "MCHC [Entitic Mass/volume] in Red Blood Cells by Automated count", "g/dL", "instant"],
  ["loinc:6742-1", "Erythrocyte [Morphology] in Blood", "", "none"],
  ["loinc:1558-6", "Fasting glucose [Mass/volume] in Serum or Plasma", "mg/dL", "instant"],
  ["loinc:4548-4", "Hemoglobin A1c/Hemoglobin.total in Blood", "%", "instant"],
  ["loinc:13457-7", "Cholesterol in LDL [Mass/volume] in Serum or Plasma by calculation", "mg/dL", "instant"],
  ["loinc:9830-1", "Cholesterol.total/Cholesterol in HDL [Mass Ratio] in Serum or Plasma", "{ratio}", "instant"],
  [
    "loinc:62238-1",
    "Glomerular filtration rate [Volume Rate/Area] in Serum, Plasma or Blood by Creatinine-based formula (CKD-EPI)/1.73 sq M",
    "mL/min/{1.73_m2}",
    "instant",
  ],
  [
    "loinc:98979-8",
    "Glomerular filtration rate [Volume Rate/Area] in Serum, Plasma or Blood by Creatinine-based formula (CKD-EPI 2021)/1.73 sq M",
    "mL/min/{1.73_m2}",
    "instant",
  ],
  ["loinc:22322-2", "Hepatitis B virus surface Ab [Presence] in Serum", "", "none"],
  ["loinc:5778-6", "Color of Urine", "", "none"],
  ["loinc:5767-9", "Appearance of Urine", "", "none"],
  ["loinc:5811-5", "Specific gravity of Urine by Test strip", "{#}", "instant"],
  ["loinc:5803-2", "pH of Urine by Test strip", "[pH]", "instant"],
  ["loinc:5799-2", "Leukocyte esterase [Presence] in Urine by Test strip", "", "none"],
  ["loinc:5794-3", "Hemoglobin [Presence] in Urine by Test strip", "", "none"],
  ["loinc:20454-5", "Protein [Presence] in Urine by Test strip", "", "none"],
  ["loinc:25428-4", "Glucose [Presence] in Urine by Test strip", "", "none"],
  ["loinc:5821-4", "Leukocytes [#/area] in Urine sediment by Microscopy high power field", "", "none"],
  ["loinc:13945-1", "Erythrocytes [#/area] in Urine sediment by Microscopy high power field", "", "none"],
  ["loinc:11277-1", "Epithelial cells.squamous [#/area] in Urine sediment by Microscopy high power field", "", "none"],
  ["loinc:25145-4", "Bacteria [Presence] in Urine sediment by Light microscopy", "", "none"],
  ["loinc:32356-8", "Yeast [Presence] in Urine sediment by Light microscopy", "", "none"],
  ["loinc:8247-9", "Mucus [Presence] in Urine sediment by Light microscopy", "", "none"],
  ["loinc:49755-2", "Crystals [Presence] in Urine sediment by Light microscopy", "", "none"],
  ["loinc:24124-0", "Casts [Presence] in Urine sediment by Light microscopy", "", "none"],
];

export const LAB_METRICS: readonly CatalogRow[] = [...NAMED, ...COMMON_LABS];

/** Codes generated from LOINC's common lab results rather than chosen by hand: a report row takes one only when no chosen code fits. */
export const COMMON_CODES: ReadonlySet<string> = new Set(COMMON_LABS.map((r) => r[0]));

export const LAB_CODES: ReadonlySet<string> = new Set(LAB_METRICS.map((r) => r[0]));
