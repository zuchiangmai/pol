import type { Nutrient } from "../lib/health/metrics/diet.ts";
import { dishesOf, keyFigures, type Sitting, totalOf } from "../lib/health/score/meals.ts";

const MAX_MEALS = 40;
const MAX_DISHES = 15;
const COLUMNS: readonly Nutrient[] = ["energy", "protein", "carbs", "fat", "fiber", "sugar", "sodium"];
const HEAD = ["kcal", "protein g", "carbs g", "fat g", "fibre g", "sugar g", "sodium mg"];

const safe = (s: string): string => s.replace(/[|"\n<>]/g, " ").trim();
const figure = (n: number): string => String(Math.round(n * 10) / 10);

export function mealsData(now: readonly Sitting[], before: readonly Sitting[], days: number): string {
  const used = now.filter((s) => !s.out);
  const key = keyFigures(now, before);
  const cell = (s: Sitting, n: Nutrient): string => {
    const total = totalOf(s.items, n);
    return total ? `${total.partial ? ">=" : ""}${figure(total.value)}` : "unknown";
  };
  return [
    `Canteen meals, last ${days} days: ${used.length} meals. Only food bought at the canteen is recorded, so these are not daily totals. "unknown" is not zero; ">=" means at least one dish had no figure.`,
    ...(key
      ? [
          `Median per ${key.period} (${key.n} meals): ${key.figures.map((f) => `${f.nutrient} ${figure(f.value)} ${f.nutrient === "sodium" ? "mg" : "g"} (n=${f.n}${f.change ? `, ${f.change.same ? "about the same as" : `${f.change.by > 0 ? "+" : ""}${figure(f.change.by)} against`} the previous ${days} days` : ""})`).join("; ")}`,
        ]
      : []),
    "",
    `| date | meal | dishes | ${HEAD.join(" | ")} |`,
    `|${"---|".repeat(HEAD.length + 3)}`,
    ...used
      .slice(0, MAX_MEALS)
      .map(
        (s) =>
          `| ${s.day} | ${s.period ?? "unknown"} | ${s.items.map((i) => `${safe(i.name)}${i.portions === 1 ? "" : ` x${figure(i.portions)}`}`).join("; ")} | ${COLUMNS.map((n) => cell(s, n)).join(" | ")} |`,
      ),
    ...(used.length > MAX_MEALS ? [`(${used.length - MAX_MEALS} earlier meals not listed)`] : []),
    "",
    `Dishes by number of meals: ${dishesOf(now)
      .slice(0, MAX_DISHES)
      .map((d) => `${safe(d.item.name)} ${d.n}`)
      .join("; ")}`,
  ].join("\n");
}
