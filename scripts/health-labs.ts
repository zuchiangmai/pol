import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const src = process.argv[2];
if (!src) {
  console.error("usage: node scripts/health-labs.ts <LOINC release folder, e.g. ~/Downloads/Loinc_2.83>");
  process.exit(2);
}
const TOP = 2000;
const out = join(root, "market/health/src/client/lib/health/metrics/lab-common.data.ts");
const m = "../market/health/src/client/lib/health/metrics";
const { CATALOG } = await import(`${m}/catalog.data.ts`);
const { BODY_METRICS } = await import(`${m}/body.ts`);
const { FD_METRICS } = await import(`${m}/fd.ts`);
const { BIKE_METRICS } = await import(`${m}/bike.ts`);
const { LAB_METRICS } = await import(`${m}/lab.ts`);
const { COMMON_LABS } = await import(`${m}/lab-common.data.ts`);

type Row = readonly [string, string, string, string];
const generated = new Set((COMMON_LABS as Row[]).map((r) => r[0]));
const listed = new Set(
  [...CATALOG, ...BODY_METRICS, ...FD_METRICS, ...BIKE_METRICS, ...LAB_METRICS]
    .map((r: Row) => r[0])
    .filter((c: string) => !generated.has(c)),
);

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

const unitOf = (example: string, property: string): string => {
  const units = example.split(";").map((u) => u.trim());
  const first = (/Cnc$/.test(property) ? units.find((u) => u.includes("/")) : undefined) ?? units[0] ?? "";
  const stripped = first.replace(/\{[^}]*\}/g, "").trim();
  const bare = stripped.endsWith("/") ? first : stripped;
  if (bare && bare !== "1") return bare;
  return /Rto|Fr$/.test(property) ? "{ratio}" : "";
};

const RESULTS = new Set([
  "CHEM",
  "HEM/BC",
  "MICRO",
  "UA",
  "DRUG/TOX",
  "SERO",
  "COAG",
  "CELLMARK",
  "CHAL",
  "CHAL.ROUTINE",
  "FERT",
  "ALLERGY",
  "HLA",
  "ABXBACT",
]);
const axes = (r: Record<string, string>): string => [r.COMPONENT, r.PROPERTY, r.SYSTEM, r.SCALE_TYP, r.METHOD_TYP].join("|");
const table = [...rows(join(src, "LoincTable/Loinc.csv"))];
const measured = new Set(table.filter((r) => listed.has(`loinc:${r.LOINC_NUM}`)).map(axes));
const picked: { rank: number; row: Row }[] = [];
const ranked = table
  .map((r) => ({ r, rank: Number(r.COMMON_TEST_RANK) || 0 }))
  .filter(({ r, rank }) => rank > 0 && rank <= TOP && r.CLASSTYPE === "1" && r.STATUS === "ACTIVE" && RESULTS.has(r.CLASS ?? ""))
  .sort((a, b) => a.rank - b.rank || (a.r.LOINC_NUM ?? "").localeCompare(b.r.LOINC_NUM ?? ""));
for (const { r, rank } of ranked) {
  const code = r.LOINC_NUM ?? "";
  if (listed.has(`loinc:${code}`) || measured.has(axes(r))) continue;
  const scale = r.SCALE_TYP ?? "";
  if (scale !== "Qn" && scale !== "Ord") continue;
  const name = (r.LONG_COMMON_NAME ?? "").replace(/\s+/g, " ").trim();
  const row: Row =
    scale === "Qn"
      ? [`loinc:${code}`, name, unitOf(r.EXAMPLE_UCUM_UNITS ?? "", r.PROPERTY ?? ""), "instant"]
      : [`loinc:${code}`, name, "", "none"];
  picked.push({ rank, row });
}
const CNC: Record<string, string> = { MCnc: "SCnc", SCnc: "MCnc" };
const twin = (r: Record<string, string>): string =>
  [r.COMPONENT, CNC[r.PROPERTY ?? ""] ?? "", r.SYSTEM, r.TIME_ASPCT, r.METHOD_TYP].join("|");
const kept = new Set([...listed, ...picked.map(({ row }) => row[0])]);
const wanted = new Set(table.filter((r) => kept.has(`loinc:${r.LOINC_NUM}`) && r.SCALE_TYP === "Qn" && CNC[r.PROPERTY ?? ""]).map(twin));
const self = (r: Record<string, string>): string => [r.COMPONENT, r.PROPERTY, r.SYSTEM, r.TIME_ASPCT, r.METHOD_TYP].join("|");
const have = new Set(table.filter((r) => kept.has(`loinc:${r.LOINC_NUM}`)).map(self));
for (const r of table) {
  const code = `loinc:${r.LOINC_NUM}`;
  if (kept.has(code) || r.SCALE_TYP !== "Qn" || r.STATUS !== "ACTIVE" || r.CLASSTYPE !== "1") continue;
  if (!wanted.has(self(r)) || have.has(self(r))) continue;
  have.add(self(r));
  const name = (r.LONG_COMMON_NAME ?? "").replace(/\s+/g, " ").trim();
  picked.push({
    rank: Number(r.COMMON_TEST_RANK) || 1e9,
    row: [code, name, unitOf(r.EXAMPLE_UCUM_UNITS ?? "", r.PROPERTY ?? ""), "instant"],
  });
}
const body = picked.map(({ row }) => `  ${JSON.stringify(row)},`).join("\n");
writeFileSync(
  out,
  `import type { CatalogRow } from "./catalog.data.ts";

/**
 * LOINC's commonly ordered lab results (COMMON_TEST_RANK up to ${TOP}) not listed elsewhere, and the mass or molar
 * concentration twin of every listed concentration: generated by scripts/health-labs.ts.
 */
export const COMMON_LABS: readonly CatalogRow[] = [
${body}
];
`,
);
console.log(`wrote ${picked.length} lab results to ${out}`);
