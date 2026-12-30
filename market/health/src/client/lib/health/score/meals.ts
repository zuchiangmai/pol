import type { Meal, MealItem, Period } from "../db/meals.ts";
import type { Nutrient } from "../metrics/diet.ts";
import { addDays, localDay, localMinute } from "./sleep/clock.ts";
import { quantile } from "./usual.ts";

export const USUAL_DAYS = 30;
const RANGE_MIN = 7;
const FAR_MIN = 10;
const FRESH_DAYS = 7;
const GAP_DAYS = 3;
const FAR_SHARE = 0.2;
const CHANGE_SHARE = 0.1;
const FIRST: readonly Period[] = ["lunch", "dinner", "breakfast", "snack"];

export interface Sitting {
  key: string;
  keys: string[];
  day: string;
  period: Period | null;
  start_ms: number;
  tz_min: number;
  out: boolean;
  timed: boolean;
  numbers: number[];
  items: MealItem[];
}

interface Total {
  value: number;
  partial: boolean;
}

export interface Shares {
  protein: number;
  carbs: number;
  fat: number;
}

export interface Usual {
  low: number;
  high: number;
  median: number;
  n: number;
  far: { low: number; high: number } | null;
}

export type Line = { kind: "nutrient"; nutrient: "protein" | "fiber"; more: boolean } | { kind: "dish"; item: MealItem; nth: number };

export function sittingsOf(orders: readonly Meal[]): Sitting[] {
  const groups = new Map<string, Meal[]>();
  for (const m of orders) {
    const id = m.period === null ? m.key : `${m.day}/${m.period}`;
    groups.set(id, [...(groups.get(id) ?? []), m]);
  }
  return [...groups.values()]
    .map((all): Sitting => {
      const by = [...all].sort((a, b) => a.start_ms - b.start_ms || (a.key < b.key ? -1 : 1));
      const some = by.filter((m) => !m.out);
      const used = some.length ? some : by;
      const [head, start] = [by[0] as Meal, used[0] as Meal];
      return {
        key: head.key,
        keys: by.map((m) => m.key),
        day: head.day,
        period: head.period,
        start_ms: start.start_ms,
        tz_min: start.tz_min,
        out: !some.length,
        timed: localDay(start.start_ms, start.tz_min) === head.day,
        numbers: by.flatMap((m) => (typeof m.detail.no === "number" ? [m.detail.no] : [])),
        items: used.flatMap((m) => m.items),
      };
    })
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : b.start_ms - a.start_ms || (a.key < b.key ? -1 : 1)));
}

const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);
const tidy = (n: number): number => Math.round(n * 1e6) / 1e6;

export function totalOf(items: readonly MealItem[], n: Nutrient): Total | null {
  const known = items.filter((i) => i.per[n] !== undefined);
  if (!known.length) return null;
  return { value: tidy(sum(known.map((i) => (i.per[n] as number) * i.portions))), partial: known.length < items.length };
}

const fullOf = (s: Sitting, n: Nutrient): number | null => {
  const t = totalOf(s.items, n);
  return t && !t.partial ? t.value : null;
};

const sharesFrom = (protein: number, carbs: number, fat: number): Shares | null => {
  const all = 4 * protein + 4 * carbs + 9 * fat;
  return all > 0 ? { protein: (4 * protein) / all, carbs: (4 * carbs) / all, fat: (9 * fat) / all } : null;
};

const gramsOf = (items: readonly MealItem[]): [number, number, number] | null => {
  const [p, c, f] = (["protein", "carbs", "fat"] as const).map((n) => totalOf(items, n));
  return p && c && f && !p.partial && !c.partial && !f.partial ? [p.value, c.value, f.value] : null;
};

export const sharesOf = (items: readonly MealItem[]): Shares | null => {
  const g = gramsOf(items);
  return g && sharesFrom(...g);
};

export function dishShares(items: readonly MealItem[]): { item: MealItem; part: number; mix: Shares }[] | null {
  const each = items.map((item) => {
    const g = gramsOf([item]);
    return { item, g, kcal: g ? 4 * g[0] + 4 * g[1] + 9 * g[2] : null };
  });
  if (each.some((e) => e.kcal === null)) return null;
  const all = sum(each.map((e) => e.kcal ?? 0));
  if (all <= 0) return null;
  return each.map((e) => ({
    item: e.item,
    part: (e.kcal ?? 0) / all,
    mix: (e.g && sharesFrom(...e.g)) ?? { protein: 0, carbs: 0, fat: 0 },
  }));
}

const priorOf = (all: readonly Sitting[], s: Sitting): Sitting[] => {
  const from = addDays(s.day, -USUAL_DAYS);
  return all.filter((x) => !x.out && x.day >= from && x.day < s.day);
};

const spread = (values: readonly number[]): Usual | null => {
  if (values.length < RANGE_MIN) return null;
  const by = [...values].sort((a, b) => a - b);
  return {
    low: quantile(by, 0.25),
    high: quantile(by, 0.75),
    median: quantile(by, 0.5),
    n: by.length,
    far: by.length >= FAR_MIN ? { low: quantile(by, 0.1), high: quantile(by, 0.9) } : null,
  };
};

const valuesOf = (all: readonly Sitting[], n: Nutrient): number[] => all.flatMap((s) => fullOf(s, n) ?? []);

export const usualOf = (all: readonly Sitting[], s: Sitting, n: Nutrient): Usual | null =>
  s.period === null
    ? null
    : spread(
        valuesOf(
          priorOf(all, s).filter((x) => x.period === s.period),
          n,
        ),
      );

const dishId = (i: MealItem): string => i.dish ?? `:${i.name}`;

export function mainDish(items: readonly MealItem[]): MealItem | null {
  const by = items
    .map((item) => ({ item, kcal: item.per.energy === undefined ? -1 : item.per.energy * item.portions }))
    .sort((a, b) => b.kcal - a.kcal);
  return by[0]?.item ?? null;
}

export function lineOf(all: readonly Sitting[], s: Sitting, today: string): Line | null {
  if (s.out || s.day < addDays(today, -FRESH_DAYS)) return null;
  for (const n of ["protein", "fiber"] as const) {
    const v = fullOf(s, n);
    const u = usualOf(all, s, n);
    if (v === null || !u?.far || Math.abs(v - u.median) < u.median * FAR_SHARE) continue;
    if (v > u.far.high) return { kind: "nutrient", nutrient: n, more: true };
    if (v < u.far.low) return { kind: "nutrient", nutrient: n, more: false };
  }
  const prior = priorOf(all, s);
  const item = mainDish(s.items);
  if (!item || !prior.length) return null;
  return { kind: "dish", item, nth: prior.filter((x) => x.items.some((i) => dishId(i) === dishId(item))).length + 1 };
}

export interface Figure {
  nutrient: Nutrient;
  value: number;
  n: number;
  change: { by: number; same: boolean } | null;
}

interface KeyFigures {
  period: Period;
  n: number;
  figures: Figure[];
  mix: { shares: Shares; n: number } | null;
}

function periodOf(list: readonly Sitting[]): Period | null {
  const n = (p: Period): number => list.filter((s) => s.period === p && !s.out).length;
  const best = [...FIRST].sort((a, b) => n(b) - n(a))[0] as Period;
  return n(best) ? best : null;
}

export function mixOf(list: readonly Sitting[]): { shares: Shares; n: number } | null {
  const g = list.filter((s) => !s.out).flatMap((s) => [gramsOf(s.items)].filter((x) => x !== null));
  if (g.length < RANGE_MIN) return null;
  const shares = sharesFrom(sum(g.map((x) => x[0])), sum(g.map((x) => x[1])), sum(g.map((x) => x[2])));
  return shares && { shares, n: g.length };
}

export function keyFigures(now: readonly Sitting[], before: readonly Sitting[]): KeyFigures | null {
  const period = periodOf(now);
  if (!period) return null;
  const of = (list: readonly Sitting[]) => list.filter((s) => s.period === period && !s.out);
  const [mine, past] = [of(now), of(before)];
  const figures = (["protein", "fiber", "sodium"] as const).flatMap((nutrient): Figure[] => {
    const u = spread(valuesOf(mine, nutrient));
    if (!u) return [];
    const old = spread(valuesOf(past, nutrient));
    const by = old && old.n >= FAR_MIN && u.n >= FAR_MIN ? u.median - old.median : null;
    return [
      {
        nutrient,
        value: u.median,
        n: u.n,
        change:
          by === null
            ? null
            : { by, same: Math.round(by) === 0 || Math.abs(by) <= Math.max((u.high - u.low) / 2, u.median * CHANGE_SHARE) },
      },
    ];
  });
  const mix = mixOf(mine);
  return figures.length || mix ? { period, n: mine.length, figures, mix } : null;
}

export interface Amounts {
  period: Period;
  points: { key: string; day: string; value: number }[];
  usual: Usual | null;
  missing: number;
}

export const amountsOf = (list: readonly Sitting[], n: Nutrient): Amounts[] =>
  (["breakfast", "lunch", "dinner", "snack"] as const).flatMap((period) => {
    const mine = list.filter((s) => s.period === period && !s.out);
    const points = mine.flatMap((s) => {
      const value = fullOf(s, n);
      return value === null ? [] : [{ key: s.key, day: s.day, value }];
    });
    return mine.length ? [{ period, points, usual: spread(points.map((p) => p.value)), missing: mine.length - points.length }] : [];
  });

export function dishesOf(list: readonly Sitting[]): { item: MealItem; n: number; last: string }[] {
  const by = new Map<string, { item: MealItem; n: number; last: string }>();
  for (const s of list) {
    if (s.out) continue;
    const seen = new Set<string>();
    for (const item of s.items) {
      const id = dishId(item);
      if (seen.has(id)) continue;
      seen.add(id);
      const had = by.get(id);
      if (!had) by.set(id, { item, n: 1, last: s.day });
      else {
        had.n++;
        if (s.day > had.last) {
          had.last = s.day;
          had.item = item;
        }
      }
    }
  }
  return [...by.entries()]
    .sort(([a, x], [b, y]) => y.n - x.n || (x.last < y.last ? 1 : x.last > y.last ? -1 : a < b ? -1 : 1))
    .map(([, d]) => d);
}

export interface Times {
  days: { day: string; at: { key: string; period: Period | null; minute: number }[]; gap: number }[];
  usual: { period: Period; low: number; high: number; n: number }[];
}

const DAY_MS = 86_400_000;

export function timesOf(list: readonly Sitting[]): Times {
  const timed = list.filter((s) => s.timed && !s.out);
  const eaten = [...new Set(list.filter((s) => !s.out).map((s) => s.day))].sort();
  const by = new Map<string, Times["days"][number]>();
  for (const s of timed) {
    const row = by.get(s.day) ?? { day: s.day, at: [], gap: 0 };
    row.at.push({ key: s.key, period: s.period, minute: localMinute(s.start_ms, s.tz_min) });
    by.set(s.day, row);
  }
  const days = [...by.values()].sort((a, b) => (a.day < b.day ? 1 : -1));
  for (const d of days) {
    const older = eaten[eaten.indexOf(d.day) - 1];
    const empty = older ? Math.round((Date.parse(d.day) - Date.parse(older)) / DAY_MS) - 1 : 0;
    d.gap = empty >= GAP_DAYS ? empty : 0;
    d.at.sort((a, b) => a.minute - b.minute);
  }
  const usual = FIRST.flatMap((period) => {
    const u = spread(timed.filter((s) => s.period === period).map((s) => localMinute(s.start_ms, s.tz_min)));
    return u ? [{ period, low: Math.round(u.low), high: Math.round(u.high), n: u.n }] : [];
  });
  return { days, usual };
}
