/* 化验单常见项目：mirobody 目录（catalog.data.ts，自动生成）里没有、医院的血常规、生化、乙肝抗体、尿常规报告要用的。手写，只增不改。
   码和名称取 LOINC 的 Long Common Name（2026-11-17 在 NLM 的 LOINC 公开库核对过）；数值型 instant、带 LOINC 示例单位，
   定性的（[Presence]、颜色、形态）none、没有单位。尿沉渣镜检的计数报告上印的是「0-1」这样的范围，用户 2026-11-17 定的按文字原样存，所以也是 none。
   目录里已有的（白细胞、红细胞、血小板计数、血红蛋白、胆固醇、甘油三酯、HDL、尿素氮、肌酐、尿酸、白蛋白、AST、ALT、ALP、B12、25-OH 维生素 D、乙肝表面抗体滴度）沿用，不重复建。 */
import type { CatalogRow } from "./catalog.data.ts";

export const LAB_METRICS: readonly CatalogRow[] = [
  /* 血常规 */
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
  /* 血糖、血脂、肾功能 */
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
  /* 乙肝表面抗体（定量的 16935-9 目录里已有） */
  ["loinc:22322-2", "Hepatitis B virus surface Ab [Presence] in Serum", "", "none"],
  /* 尿常规：理学、试纸 */
  ["loinc:5778-6", "Color of Urine", "", "none"],
  ["loinc:5767-9", "Appearance of Urine", "", "none"],
  ["loinc:5811-5", "Specific gravity of Urine by Test strip", "{#}", "instant"],
  ["loinc:5803-2", "pH of Urine by Test strip", "[pH]", "instant"],
  ["loinc:5799-2", "Leukocyte esterase [Presence] in Urine by Test strip", "", "none"],
  ["loinc:5794-3", "Hemoglobin [Presence] in Urine by Test strip", "", "none"],
  ["loinc:20454-5", "Protein [Presence] in Urine by Test strip", "", "none"],
  ["loinc:25428-4", "Glucose [Presence] in Urine by Test strip", "", "none"],
  /* 尿沉渣镜检 */
  ["loinc:5821-4", "Leukocytes [#/area] in Urine sediment by Microscopy high power field", "", "none"],
  ["loinc:13945-1", "Erythrocytes [#/area] in Urine sediment by Microscopy high power field", "", "none"],
  ["loinc:11277-1", "Epithelial cells.squamous [#/area] in Urine sediment by Microscopy high power field", "", "none"],
  ["loinc:25145-4", "Bacteria [Presence] in Urine sediment by Light microscopy", "", "none"],
  ["loinc:32356-8", "Yeast [Presence] in Urine sediment by Light microscopy", "", "none"],
  ["loinc:8247-9", "Mucus [Presence] in Urine sediment by Light microscopy", "", "none"],
  ["loinc:49755-2", "Crystals [Presence] in Urine sediment by Light microscopy", "", "none"],
  ["loinc:24124-0", "Casts [Presence] in Urine sediment by Light microscopy", "", "none"],
];

export const LAB_CODES: ReadonlySet<string> = new Set(LAB_METRICS.map((r) => r[0]));
