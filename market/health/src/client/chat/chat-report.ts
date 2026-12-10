import type { Extracted } from "../lib/ai/extract.ts";

const cell = (s: string | number | undefined | null): string =>
  String(s ?? "")
    .replace(/[|\n]/g, " ")
    .replace(/<(?=\/?[A-Za-z])/g, "‹")
    .trim();

export function reportData(name: string, got: Extracted, scan: boolean): string {
  const day = got.day ? `${got.day.y}-${String(got.day.m).padStart(2, "0")}-${String(got.day.d).padStart(2, "0")}` : "unknown";
  const rows = got.items.map(
    (it) =>
      `| ${cell(it.name)} | ${cell(`${it.cmp ?? ""}${it.v}`)} | ${cell(it.unit)} | ${cell(it.ref)} | ${cell(it.flag)} |${it.unverified ? " not found in the report's text |" : " |"}`,
  );
  return [
    `<report name="${cell(name).replace(/"/g, "'")}" date="${day}" read_from="${scan ? "photo or scan" : "text layer"}">`,
    "| Test | Result | Unit | Reference range | Flag | Check |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
    "</report>",
  ].join("\n");
}

export function reportPrompt(name: string, got: Extracted, scan: boolean): string {
  return reportData(name, got, scan);
}

export function cardRows(got: Extracted): Extracted["items"] {
  const rank = (it: Extracted["items"][number]) => (it.unverified ? 2 : 0) + (it.flag ? 1 : 0);
  return [...got.items].sort((a, b) => rank(b) - rank(a));
}
