import { domain, fmt, lang } from "@pol/locale/words";
import type { MealItem, Period } from "../lib/health/db/meals.ts";
import type { Nutrient } from "../lib/health/metrics/diet.ts";
import { mainDish, type Sitting } from "../lib/health/score/meals.ts";
import { addDays } from "../lib/health/score/sleep/clock.ts";

const t = domain("health");

const FEW = 2;

export function nutrientName(n: Nutrient): string {
  switch (n) {
    case "energy":
      return t("Energy");
    case "protein":
      return t("Protein");
    case "carbs":
      return t("Carbs");
    case "fat":
      return t("Fat");
    case "fiber":
      return t("Fiber");
    case "sugar":
      return t("Sugar");
    default:
      return t("Sodium");
  }
}

export const nutrientUnit = (n: Nutrient): string => (n === "energy" ? "kcal" : n === "sodium" ? "mg" : "g");

export function periodName(p: Period | null): string {
  switch (p) {
    case "breakfast":
      return t("Breakfast");
    case "lunch":
      return t("Lunch");
    case "dinner":
      return t("Dinner");
    case "snack":
      return t("Snack");
    default:
      return t("Meal");
  }
}

export function dateName(day: string, today: string): string {
  const year = day.slice(0, 4) === today.slice(0, 4) ? {} : ({ year: "numeric" } as const);
  return fmt.dateTime(new Date(`${day}T12:00`), { ...year, month: "short", day: "numeric" });
}

export function dayName(day: string, today: string): string {
  if (day === today) return t("Today");
  return day === addDays(today, -1) ? t("Yesterday") : dateName(day, today);
}

export const mealName = (s: Sitting, today: string): string =>
  t("{meal}, {day}", { meal: periodName(s.period), day: dayName(s.day, today) });

export const minuteText = (minute: number): string => {
  const m = Math.round(minute) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

export const timeText = (s: Sitting): string => minuteText(Math.floor((s.start_ms + s.tz_min * 60_000) / 60_000) % 1440);

export function dishName(i: MealItem): string {
  const local = lang().startsWith("zh") ? i.detail.zh : lang().startsWith("th") ? i.detail.th : null;
  return typeof local === "string" ? local : i.name;
}

export function portionText(i: MealItem): string {
  const local = lang().startsWith("zh") ? i.detail.portion_zh : lang().startsWith("th") ? i.detail.portion_th : null;
  const size = typeof local === "string" ? local : typeof i.detail.portion === "string" ? i.detail.portion : null;
  const times = i.portions === 1 ? null : `× ${fmt.number(i.portions)}`;
  return [size, times].filter((x) => x !== null).join(" ");
}

export function dishNames(items: readonly MealItem[]): string {
  const join = /^(?:zh|ja)/.test(lang()) ? "、" : ", ";
  if (items.length <= FEW) return items.map(dishName).join(join);
  const main = mainDish(items);
  const rest = items.filter((i) => i !== main);
  const lead = [main, mainDish(rest)].filter((i): i is MealItem => i !== null);
  return t("{names} and {n} more", { names: lead.map(dishName).join(join), n: items.length - lead.length });
}

export const amount = (v: number): string => (v > 0 && v < 1 ? `<${fmt.number(1)}` : fmt.number(Math.round(v)));

export function percents(parts: readonly number[]): number[] {
  const raw = parts.map((p) => p * 100);
  const out = raw.map(Math.floor);
  const order = raw.map((v, i) => ({ i, rest: v - Math.floor(v) })).sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (const { i } of order.slice(0, 100 - out.reduce((a, b) => a + b, 0))) out[i] = (out[i] ?? 0) + 1;
  return out;
}

export function usualName(p: Period | null): string {
  switch (p) {
    case "breakfast":
      return t("Compared with your usual breakfast");
    case "lunch":
      return t("Compared with your usual lunch");
    case "dinner":
      return t("Compared with your usual dinner");
    default:
      return t("Compared with your usual snack");
  }
}

export function moreText(n: "protein" | "fiber", more: boolean, p: Period | null): string {
  if (n === "protein")
    switch (p) {
      case "breakfast":
        return more ? t("More protein than your usual breakfast") : t("Less protein than your usual breakfast");
      case "dinner":
        return more ? t("More protein than your usual dinner") : t("Less protein than your usual dinner");
      case "snack":
        return more ? t("More protein than your usual snack") : t("Less protein than your usual snack");
      default:
        return more ? t("More protein than your usual lunch") : t("Less protein than your usual lunch");
    }
  switch (p) {
    case "breakfast":
      return more ? t("More fiber than your usual breakfast") : t("Less fiber than your usual breakfast");
    case "dinner":
      return more ? t("More fiber than your usual dinner") : t("Less fiber than your usual dinner");
    case "snack":
      return more ? t("More fiber than your usual snack") : t("Less fiber than your usual snack");
    default:
      return more ? t("More fiber than your usual lunch") : t("Less fiber than your usual lunch");
  }
}

export function mostlyText(p: Period, from: string, to: string): string {
  switch (p) {
    case "breakfast":
      return t("Breakfast mostly {from}–{to}", { from, to });
    case "dinner":
      return t("Dinner mostly {from}–{to}", { from, to });
    case "snack":
      return t("Snacks mostly {from}–{to}", { from, to });
    default:
      return t("Lunch mostly {from}–{to}", { from, to });
  }
}

export function monthName(day: string, today: string): string {
  const year = day.slice(0, 4) === today.slice(0, 4) ? {} : ({ year: "numeric" } as const);
  return fmt.dateTime(new Date(`${day}T12:00`), { ...year, month: "short" });
}
