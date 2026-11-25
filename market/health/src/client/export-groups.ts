/* 给外部分析的导出：每个指标归到一组。普通组默认导出、用户可取消；敏感组默认不导出，用户主动勾选才导出
   （用户 2026-11-18 定）。纯函数，不放界面文字（组名在 share.tsx）。
   从严：认不出的化验、分不出类的指标都归敏感；名字里认得出传染病、肿瘤标志物、生殖相关的，不在清单里也归敏感。 */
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

/** 页面上的顺序：普通的在前，敏感的在后 */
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

/** 常规化验（用户 2026-11-18 定算普通）：血常规、血糖、血脂、肝肾功能、尿常规、维生素。只列代码，名字在 names.ts */
const ROUTINE_LAB: ReadonlySet<string> = new Set(
  [
    /* 血常规 */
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
    /* 血糖、血脂 */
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
    /* 肝肾功能 */
    "1742-6",
    "1920-8",
    "6768-6",
    "1751-7",
    "2160-0",
    "3094-0",
    "3084-1",
    "62238-1",
    "98979-8",
    /* 维生素 */
    "2132-9",
    "62292-8",
    /* 尿常规 */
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
/** 生殖、月经相关的可穿戴指标（HealthKit 来的）：名字不一定带上面的词，按代码前缀认 */
const REPRO_CODE = /^x:(reproductive|female)_/;
const BODY: ReadonlySet<string> = new Set(BODY_METRICS.map((r) => r[0]));

export function groupOf(m: { code: string; name: string; unit: string }): GroupKey {
  if (m.code.startsWith("x:ocr/")) return "custom";
  if (INFECTIOUS.has(m.code) || INFECTIOUS_NAME.test(m.name)) return "infectious";
  if (TUMOR.has(m.code) || TUMOR_NAME.test(m.name)) return "tumor";
  if (REPRO_CODE.test(m.code) || REPRO_NAME.test(m.name)) return "repro";
  if (BODY.has(m.code) || m.code.startsWith("x:seca/")) return "body";
  /* pol: ForceDecks jump tests are performance, with the activity and exercise data */
  if (m.code.startsWith("x:fd/")) return "activity";
  if (looksLab(m)) return ROUTINE_LAB.has(m.code) ? "lab" : "lab_other";
  const c = categoryOf(m);
  if (c === "lab") return ROUTINE_LAB.has(m.code) ? "lab" : "lab_other";
  /* the home page's strength card is exported with activity (only x:fd/ is there, handled above) */
  return c === "force" ? "activity" : c;
}
