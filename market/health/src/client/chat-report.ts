import type { Extracted } from "./lib/ai/extract.ts";

const cell = (s: string | number | undefined | null): string =>
  String(s ?? "")
    .replace(/[|\n]/g, " ")
    .replace(/<(?=\/?[A-Za-z])/g, "‹")
    .trim();

/**
 * A report's rows as a data block for the assistant: a table inside <report>, marked as data by the base prompt.
 * Cells lose what could end a row or the block: bars, line breaks, and a "<" that starts a tag; comparators stay.
 */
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

/** The message of a report turn, written by the app for the person: the report as data; what to do is in the scene prompt. */
export function reportPrompt(name: string, got: Extracted, scan: boolean): string {
  return reportData(name, got, scan);
}

/** The rows worth showing on the report card: rows to check against the original first, then flagged results, then the rest in printed order. */
export function cardRows(got: Extracted): Extracted["items"] {
  const rank = (it: Extracted["items"][number]) => (it.unverified ? 2 : 0) + (it.flag ? 1 : 0);
  return [...got.items].sort((a, b) => rank(b) - rank(a));
}
