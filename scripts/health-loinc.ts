import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const src = process.argv[2];
if (!src) {
  console.error("usage: node scripts/health-loinc.ts <LOINC release folder, e.g. ~/Downloads/Loinc_2.83>");
  process.exit(2);
}
const out = join(root, "market/health/src/client/lib/health/ocr/loinc.json");
const { CATALOG } = await import("../market/health/src/client/lib/health/metrics/catalog.data.ts");
const { LAB_METRICS } = await import("../market/health/src/client/lib/health/metrics/lab.ts");
const { COMMON_LABS } = await import("../market/health/src/client/lib/health/metrics/lab-common.data.ts");

function* rows(file: string): Generator<Record<string, string>> {
  const text = readFileSync(file, "utf8");
  let head: string[] | null = null;
  let field = "";
  let row: string[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (!head) head = row;
      else if (row.length > 1) yield Object.fromEntries(head.map((h, j) => [h, row[j] ?? ""]));
      row = [];
    } else field += c;
  }
}

const base = (component: string): string => (component.split(/[\^./]/)[0] ?? "").trim().toLowerCase();
const clean = (s: string): string => s.normalize("NFKC").replace(/\s+/g, " ").trim();
const terms = (related: string, splitSpace: boolean): string[] => {
  const out = new Set<string>();
  for (const piece of related.split(";")) {
    const p = clean(piece);
    if (p) out.add(p);
    if (splitSpace) for (const w of p.split(" ")) if (w) out.add(w);
  }
  return [...out].filter((t) => t.length >= 2 && t.length <= 60);
};

const wanted = new Set(
  [...CATALOG, ...LAB_METRICS]
    .map((r) => r[0])
    .filter((c) => c.startsWith("loinc:"))
    .map((c) => c.slice(6)),
);
const version = /Loinc_(\d+\.\d+)/.exec(src)?.[1];
if (!version) {
  console.error("the folder name should carry the release, e.g. Loinc_2.83");
  process.exit(2);
}

interface Entry {
  name: string;
  analyte: string;
  component: string;
  property: string;
  scale: string;
  method: string;
  kind: string;
  time: string;
  system: string;
  rank: number;
  head: string[];
  en: string[];
  zh: string[];
}

const GENERIC = 8;
const zhTerms = (related: string): string[] => terms(related, true).filter((t) => !t.includes(" ") || t.length <= 12);

const codes = new Map<string, Entry>();
for (const r of rows(join(src, "LoincTable/Loinc.csv"))) {
  const code = r.LOINC_NUM ?? "";
  if (!wanted.has(code) || (r.STATUS !== "ACTIVE" && r.STATUS !== "TRIAL")) continue;
  const comp = clean(r.COMPONENT ?? "");
  codes.set(code, {
    name: clean(r.LONG_COMMON_NAME ?? ""),
    analyte: base(comp),
    component: comp,
    property: r.PROPERTY ?? "",
    scale: r.SCALE_TYP ?? "",
    method: r.METHOD_TYP ?? "",
    kind: r.CLASS ?? "",
    time: r.TIME_ASPCT ?? "",
    system: r.SYSTEM ?? "",
    rank: Number(r.COMMON_TEST_RANK) || 0,
    head: [
      ...new Set([clean((r.LONG_COMMON_NAME ?? "").split(/ \[| in | by | of /)[0] ?? ""), clean((r.SHORTNAME ?? "").split(" ")[0] ?? "")]),
    ].filter(Boolean),
    en: [
      ...new Set([
        comp,
        clean(r.SHORTNAME ?? ""),
        clean(r.DisplayName ?? ""),
        clean(r.CONSUMER_NAME ?? ""),
        ...terms(r.RELATEDNAMES2 ?? "", false),
      ]),
    ].filter(Boolean),
    zh: [],
  });
}
for (const r of rows(join(src, "AccessoryFiles/LinguisticVariants/zhCN5LinguisticVariant.csv"))) {
  const e = codes.get(r.LOINC_NUM ?? "");
  if (!e) continue;
  const comp = clean((r.COMPONENT ?? "").split("^")[0] ?? "");
  e.zh = [...new Set([comp, clean(comp.split(".")[0] ?? ""), ...zhTerms(r.RELATEDNAMES2 ?? "")])].filter(Boolean);
}
const common = new Set(COMMON_LABS.map((r: readonly string[]) => (r[0] as string).slice(6)));
const spreadOf = (entries: Entry[]): Map<string, Set<string>> => {
  const spread = new Map<string, Set<string>>();
  for (const e of entries)
    for (const t of [...e.en, ...e.zh]) {
      const k = t.toLowerCase();
      let set = spread.get(k);
      if (!set) {
        set = new Set();
        spread.set(k, set);
      }
      set.add(e.analyte);
    }
  return spread;
};
const core = spreadOf([...codes].filter(([c]) => !common.has(c)).map(([, e]) => e));
const all = spreadOf([...codes.values()]);
for (const e of codes.values()) {
  const keep = (t: string) => ((core.get(t.toLowerCase()) ?? all.get(t.toLowerCase()))?.size ?? 0) <= GENERIC;
  e.en = e.en.filter(keep);
  e.zh = e.zh.filter(keep);
}

const missing = [...wanted].filter((c) => !codes.has(c));
if (missing.length) {
  console.error(`not active in this release: ${missing.join(", ")}`);
  process.exit(1);
}
const sorted = Object.fromEntries([...codes].sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(out, `${JSON.stringify({ version, codes: sorted }, null, 0)}\n`);
console.log(`wrote ${codes.size} codes from LOINC ${version} to ${out}`);
