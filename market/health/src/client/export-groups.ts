import { BODY_METRICS } from "./lib/health/metrics/body.ts";
import { categoryOf, looksLab } from "./model.ts";

export type GroupKey =
  | "body"
  | "sleep"
  | "cardio"
  | "activity"
  | "lab"
  | "infectious"
  | "tumor"
  | "repro"
  | "custom"
  | "lab_other"
  | "other";

export const GROUPS: readonly { key: GroupKey; sensitive: boolean }[] = [
  { key: "body", sensitive: false },
  { key: "sleep", sensitive: false },
  { key: "cardio", sensitive: false },
  { key: "activity", sensitive: false },
  { key: "lab", sensitive: false },
  { key: "infectious", sensitive: true },
  { key: "tumor", sensitive: true },
  { key: "repro", sensitive: true },
  { key: "custom", sensitive: true },
  { key: "lab_other", sensitive: true },
  { key: "other", sensitive: true },
];
export const isSensitive = (g: GroupKey): boolean => GROUPS.find((x) => x.key === g)?.sensitive ?? true;

const ROUTINE_LAB: ReadonlySet<string> = new Set(
  [
    "26464-8",
    "789-8",
    "718-7",
    "4544-3",
    "20570-8",
    "787-2",
    "785-6",
    "786-4",
    "26515-7",
    "770-8",
    "736-9",
    "5905-5",
    "713-8",
    "706-2",
    "6742-1",
    "2345-7",
    "2339-0",
    "15074-8",
    "32016-8",
    "17856-6",
    "1558-6",
    "4548-4",
    "2093-3",
    "2085-9",
    "18262-6",
    "13457-7",
    "9830-1",
    "2571-8",
    "1742-6",
    "1920-8",
    "6768-6",
    "1751-7",
    "2160-0",
    "3094-0",
    "3084-1",
    "62238-1",
    "98979-8",
    "2132-9",
    "62292-8",
    "5778-6",
    "5767-9",
    "5811-5",
    "5803-2",
    "20454-5",
    "25428-4",
    "5794-3",
    "5799-2",
    "5821-4",
    "13945-1",
    "11277-1",
    "24124-0",
    "49755-2",
    "25145-4",
    "32356-8",
    "8247-9",
  ].map((c) => `loinc:${c}`),
);

const INFECTIOUS = new Set(["loinc:16935-9", "loinc:22322-2"]);
const TUMOR = new Set(["loinc:19171-8"]);
const INFECTIOUS_NAME =
  /hepatitis|\bHB[sec]A[gb]\b|\bHBV\b|\bHCV\b|HIV|syphilis|treponema|tubercul|herpes|chlamydia|gonorr|\bHPV\b|rubella|toxoplasm|epstein|\bEBV\b|helicobacter|haemophilus|cytomegalo|\bCMV\b|measles|mumps|varicella|zika|dengue|influenza|\bSARS\b|COVID/i;
const TUMOR_NAME =
  /fetoprotein|\bAFP\b|carcinoembryonic|\bCEA\b|prostate specific|\bPSA\b|\bCA ?1[59]-?9\b|\bCA ?125\b|\bCA ?72-?4\b|cancer antigen/i;
const REPRO_NAME =
  /chorionic|\bhCG\b|estradiol|testosterone|progesterone|prolactin|follitropin|lutropin|\bFSH\b|\bLH\b|\bsemen\b|\bsperm|pregnan|menstru|ovulat|sexual|contracep|lactation|cervical mucus|female hormone/i;
const REPRO_CODE = /^x:(reproductive|female)_/;
const BODY: ReadonlySet<string> = new Set(BODY_METRICS.map((r) => r[0]));

export function groupOf(m: { code: string; name: string; unit: string }): GroupKey {
  if (m.code.startsWith("x:ocr/")) return "custom";
  if (INFECTIOUS.has(m.code) || INFECTIOUS_NAME.test(m.name)) return "infectious";
  if (TUMOR.has(m.code) || TUMOR_NAME.test(m.name)) return "tumor";
  if (REPRO_CODE.test(m.code) || REPRO_NAME.test(m.name)) return "repro";
  if (BODY.has(m.code) || m.code.startsWith("x:seca/")) return "body";
  if (m.code.startsWith("x:fd/") || m.code.startsWith("x:bike/") || m.code.startsWith("x:dynamo/")) return "activity";
  if (looksLab(m)) return ROUTINE_LAB.has(m.code) ? "lab" : "lab_other";
  const c = categoryOf(m);
  if (c === "lab") return ROUTINE_LAB.has(m.code) ? "lab" : "lab_other";
  return c === "force" || c === "bike" ? "activity" : c;
}
