import type { Finding } from "../lib/health/db/findings.ts";

const safe = (s: string): string => s.replace(/[|"\n<>]/g, " ").trim();
const range = (s: string): string =>
  safe(s.replace(/<=|≤/g, "at most ").replace(/>=|≥/g, "at least ").replace(/</g, "under ").replace(/>/g, "over "));
const ymd = (ms: number, tz: number): string => new Date(ms + tz * 60_000).toISOString().slice(0, 10);
const amount = (x: { value: number; cmp?: Finding["cmp"] }, unit: string): string =>
  `${x.cmp ? `${range(x.cmp)} ` : ""}${x.value}${unit ? ` ${safe(unit)}` : ""}`;

export function findingsData(list: readonly Finding[]): string {
  return [
    "<findings>",
    "Newest lab results, each placed by the app against the range printed on its own report:",
    "| Metric | Date | Result | Printed range | Place | Result before |",
    "| --- | --- | --- | --- | --- | --- |",
    ...list.map((f) => {
      const place = f.kind === "back" ? "back inside" : f.side === "H" ? "above" : "below";
      const prev = f.prev ? `${amount(f.prev, f.unit)} on ${ymd(f.prev.at, f.prev.tz_min)}` : "";
      return `| ${safe(f.name)} | ${ymd(f.at, f.tz_min)} | ${amount(f, f.unit)} | ${range(f.ref)} | ${place}${f.kind === "still" ? ", as before" : ""} | ${prev} |`;
    }),
    "</findings>",
  ].join("\n");
}
