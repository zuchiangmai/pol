import type { SleepPage } from "../lib/health/db/sleep-night.ts";
import { circMean, localMinute } from "../lib/health/score/sleep/clock.ts";

const hm = (min: number): string => {
  const m = Math.round(min);
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
};
const clock = (min: number): string => {
  const m = Math.round(min) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
const safe = (s: string): string => s.replace(/[|"\n<>]/g, " ").trim();
const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

export function sleepData(page: SleepPage, days: number): string {
  const nights = page.nights;
  const name = (id: number) => {
    const s = page.sources.find((x) => x.id === id);
    return s ? safe(s.connector) : String(id);
  };
  const kinds = [...new Set(nights.map((n) => n.kind))].join(",") || "none";
  const src = [...new Set(nights.map((n) => name(n.sourceId)))].join(",") || "none";
  const sorted = nights.map((n) => n.day).sort();
  const range = sorted.length ? `${sorted[0]}..${sorted[sorted.length - 1]}` : `${days} days`;
  const rows: string[] = [];
  const row = (metric: string, value: string, n: number, note = "") => rows.push(`| ${metric} | ${value} | ${n} | ${note} |`);
  const ofMs = (pick: (x: (typeof nights)[number]) => number | null) =>
    nights
      .map(pick)
      .filter((v): v is number => v !== null)
      .map((v) => v / 60_000);
  const s = page.summary;
  const asleep = ofMs((n) => n.asleepMs);
  if (asleep.length)
    row(
      "Mean main sleep",
      hm(mean(asleep)),
      asleep.length,
      s.goal ? `goal ${s.goal.min / 60}–${s.goal.max / 60} h${s.goal.custom ? " (user set)" : " (NSF 2015)"}` : "",
    );
  const bed = ofMs((n) => n.bedMs);
  if (bed.length) row("Mean time in bed", hm(mean(bed)), bed.length);
  if (nights.length) {
    row("Mean bedtime", clock(circMean(nights.map((n) => localMinute(n.start, n.tz)))), nights.length, "circular mean");
    row("Mean wake time", clock(circMean(nights.map((n) => localMinute(n.end, n.tz)))), nights.length, "circular mean");
  }
  const naps = nights.filter((n) => n.napMs > 0);
  if (naps.length) row("Mean naps on nap days", hm(mean(naps.map((n) => n.napMs / 60_000))), naps.length);
  const staged = nights.filter((n) => n.stages);
  if (staged.length) {
    row("Mean deep sleep", hm(mean(staged.map((n) => (n.stages?.deep ?? 0) / 60_000))), staged.length);
    row("Mean REM sleep", hm(mean(staged.map((n) => (n.stages?.rem ?? 0) / 60_000))), staged.length);
  }
  const eff = nights.map((n) => n.efficiency).filter((v): v is number => v !== null);
  if (eff.length) row("Mean efficiency", `${Math.round(mean(eff))} %`, eff.length);
  if (s.regularity)
    if (s.regularity.kind === "sri")
      row(
        "Sleep Regularity Index, last 14 days",
        s.regularity.value.toFixed(1),
        Math.round(s.regularity.days),
        "days of pairs; Phillips 2017",
      );
    else row("Bedtime circular SD, last 14 days", `${Math.round(s.regularity.sd)} min`, s.regularity.n, "Fischer 2021");
  if (s.jetlag)
    row(
      "Social jetlag, last 28 days",
      `${Math.round(s.jetlag.sjlSc) > 0 ? "+" : ""}${Math.round(s.jetlag.sjlSc) || 0} min`,
      s.jetlag.work + s.jetlag.free,
      "sleep-corrected; Roenneberg 2019",
    );
  return [
    `<sleep range="${range}" source="${src}" kind="${kinds}">`,
    "| Metric | Value | Nights | Note |",
    "| --- | --- | --- | --- |",
    ...rows,
    "</sleep>",
  ].join("\n");
}
