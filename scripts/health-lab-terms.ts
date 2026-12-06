import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const out = join(root, "market/health/src/client/lib/health/metrics/lab-terms.data.ts");
const m = "../market/health/src/client/lib/health/metrics";
const { CATALOG } = await import(`${m}/catalog.data.ts`);
const { LAB_METRICS } = await import(`${m}/lab.ts`);

type Term = { component: string; property: string; system: string };
const lex: Record<string, Term> = JSON.parse(readFileSync(join(root, "market/health/src/client/lib/health/ocr/loinc.json"), "utf8")).codes;
const catalog = new Set([...CATALOG, ...LAB_METRICS].map((r: readonly string[]) => r[0] as string));

const SEEDS: readonly (readonly [code: string, abbr: string, en: string, twins?: false])[] = [
  ["718-7", "HGB", "Hemoglobin"],
  ["26464-8", "WBC", "White blood cell count"],
  ["789-8", "RBC", "Red blood cell count"],
  ["4544-3", "HCT", "Hematocrit"],
  ["20570-8", "HCT", "Hematocrit"],
  ["787-2", "MCV", "Mean corpuscular volume"],
  ["785-6", "MCH", "Mean corpuscular hemoglobin"],
  ["786-4", "MCHC", "Mean corpuscular hemoglobin concentration"],
  ["788-0", "RDW", "Red cell distribution width"],
  ["26515-7", "PLT", "Platelet count"],
  ["777-3", "PLT", "Platelet count"],
  ["32623-1", "MPV", "Mean platelet volume"],
  ["770-8", "NEUT%", "Neutrophils percentage"],
  ["736-9", "LYMPH%", "Lymphocytes percentage"],
  ["5905-5", "MONO%", "Monocytes percentage"],
  ["713-8", "EO%", "Eosinophils percentage"],
  ["706-2", "BASO%", "Basophils percentage"],
  ["751-8", "NEUT#", "Neutrophil count"],
  ["731-0", "LYMPH#", "Lymphocyte count"],
  ["742-7", "MONO#", "Monocyte count"],
  ["711-2", "EO#", "Eosinophil count"],
  ["704-7", "BASO#", "Basophil count"],
  ["2345-7", "GLU", "Glucose"],
  ["2339-0", "GLU", "Glucose"],
  ["1558-6", "FPG", "Fasting plasma glucose"],
  ["4548-4", "HbA1c", "Hemoglobin A1c"],
  ["2093-3", "TC", "Total cholesterol"],
  ["2085-9", "HDL-C", "HDL cholesterol"],
  ["18262-6", "LDL-C", "LDL cholesterol"],
  ["13457-7", "LDL-C", "LDL cholesterol"],
  ["2571-8", "TG", "Triglycerides"],
  ["1742-6", "ALT", "Alanine aminotransferase"],
  ["1920-8", "AST", "Aspartate aminotransferase"],
  ["6768-6", "ALP", "Alkaline phosphatase"],
  ["2324-2", "GGT", "Gamma-glutamyl transferase"],
  ["1975-2", "TBIL", "Total bilirubin"],
  ["1968-7", "DBIL", "Direct bilirubin"],
  ["1751-7", "ALB", "Albumin"],
  ["2885-2", "TP", "Total protein"],
  ["10834-0", "GLB", "Globulin"],
  ["1759-0", "A/G", "Albumin/globulin ratio"],
  ["2160-0", "CREA", "Creatinine"],
  ["3094-0", "BUN", "Blood urea nitrogen"],
  ["3091-6", "UREA", "Urea"],
  ["3084-1", "UA", "Uric acid"],
  ["62238-1", "eGFR", "Estimated glomerular filtration rate", false],
  ["98979-8", "eGFR", "Estimated glomerular filtration rate", false],
  ["33863-2", "CysC", "Cystatin C"],
  ["2951-2", "Na", "Sodium"],
  ["2947-0", "Na", "Sodium"],
  ["2823-3", "K", "Potassium"],
  ["6298-4", "K", "Potassium"],
  ["2075-0", "Cl", "Chloride"],
  ["17861-6", "Ca", "Calcium"],
  ["19123-9", "Mg", "Magnesium"],
  ["2777-1", "P", "Phosphorus"],
  ["2028-9", "CO2", "Carbon dioxide"],
  ["1963-8", "HCO3", "Bicarbonate"],
  ["10466-1", "AG", "Anion gap"],
  ["2498-4", "Fe", "Iron"],
  ["2276-4", "FER", "Ferritin"],
  ["3034-6", "TRF", "Transferrin"],
  ["3016-3", "TSH", "Thyroid-stimulating hormone"],
  ["3024-7", "FT4", "Free thyroxine"],
  ["3051-0", "FT3", "Free triiodothyronine"],
  ["3026-2", "T4", "Thyroxine"],
  ["3053-6", "T3", "Triiodothyronine"],
  ["1988-5", "CRP", "C-reactive protein", false],
  ["30522-7", "hs-CRP", "High-sensitivity C-reactive protein", false],
  ["13965-9", "HCY", "Homocysteine"],
  ["14804-9", "LDH", "Lactate dehydrogenase"],
  ["2157-6", "CK", "Creatine kinase"],
  ["1798-8", "AMY", "Amylase"],
  ["3040-3", "LPS", "Lipase"],
  ["2132-9", "B12", "Vitamin B12"],
  ["2284-8", "FOL", "Folate"],
  ["62292-8", "25(OH)D", "25-hydroxyvitamin D"],
  ["1989-3", "25(OH)D3", "25-hydroxyvitamin D3"],
  ["1834-1", "AFP", "Alpha-fetoprotein"],
  ["2039-6", "CEA", "Carcinoembryonic antigen"],
  ["2857-1", "PSA", "Prostate-specific antigen"],
  ["20448-7", "INS", "Insulin"],
  ["5902-2", "PT", "Prothrombin time", false],
  ["6301-6", "INR", "International normalized ratio", false],
  ["3173-2", "APTT", "Activated partial thromboplastin time", false],
  ["48065-7", "D-D", "D-dimer"],
  ["4537-7", "ESR", "Erythrocyte sedimentation rate", false],
  ["30341-2", "ESR", "Erythrocyte sedimentation rate", false],
  ["33762-6", "NT-proBNP", "N-terminal pro-B-type natriuretic peptide"],
  ["10839-9", "cTnI", "Cardiac troponin I"],
  ["3255-7", "FIB", "Fibrinogen"],
];

const CONCENTRATION = new Set(["MCnc", "SCnc", "CCnc", "ACnc"]);
const family = (p: string) => (CONCENTRATION.has(p) ? "Cnc" : p);
const terms = new Map<string, readonly [string, string]>();
const missing: string[] = [];
for (const [code, abbr, en, twins] of SEEDS) {
  const seed = lex[code];
  if (!catalog.has(`loinc:${code}`) || !seed) {
    missing.push(code);
    continue;
  }
  terms.set(`loinc:${code}`, [abbr, en]);
  if (twins === false) continue;
  for (const [other, t] of Object.entries(lex)) {
    const key = `loinc:${other}`;
    if (terms.has(key) || !catalog.has(key)) continue;
    if (t.component === seed.component && t.system === seed.system && family(t.property) === family(seed.property))
      terms.set(key, [abbr, en]);
  }
}
if (missing.length) console.error(`not in the catalog or lexicon, skipped: ${missing.join(" ")}`);

const body = [...terms]
  .sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))
  .map(([code, [abbr, en]]) => `  ${JSON.stringify(code)}: [${JSON.stringify(abbr)}, ${JSON.stringify(en)}],`)
  .join("\n");
writeFileSync(
  out,
  `/**
 * Conventional abbreviation and short English name of common lab results, by catalog code, with each code's
 * mass or molar twin: generated by scripts/health-lab-terms.ts from its hand-picked list and the LOINC lexicon.
 */
export const LAB_TERMS: Readonly<Record<string, readonly [abbr: string, en: string]>> = {
${body}
};
`,
);
console.log(`${terms.size} codes -> ${out}`);
