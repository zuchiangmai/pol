import fc from "fast-check";
import { expect, it } from "vitest";
import type { Meal, MealItem, Period } from "../src/client/lib/health/db/meals.ts";
import {
  amountsOf,
  dishesOf,
  dishShares,
  keyFigures,
  lineOf,
  mixOf,
  sharesOf,
  sittingsOf,
  timesOf,
  totalOf,
  usualOf,
} from "../src/client/lib/health/score/meals.ts";
import { addDays } from "../src/client/lib/health/score/sleep/clock.ts";

const TODAY = "2026-12-29";
const dish = (name: string, per: MealItem["per"] = {}, portions = 1): MealItem => ({ dish: name, name, portions, detail: {}, per });
const food = (protein: number, name = "Bowl") => dish(name, { energy: 500, protein, carbs: 50, fat: 10, fiber: 5, sodium: 600 });
const meal = (back: number, items: MealItem[], over: Partial<Meal> = {}): Meal => {
  const day = addDays(TODAY, -back);
  const period: Period = "lunch";
  return {
    key: `${day}-${over.period ?? period}`,
    day,
    start_ms: Date.parse(`${day}T05:30:00Z`),
    tz_min: 420,
    period,
    out: false,
    detail: {},
    items,
    ...over,
  };
};
const many = (n: number, f: (i: number) => number) => Array.from({ length: n }, (_, i) => meal(i + 1, [food(f(i))]));
const first = <T>(xs: T[]): T => xs[0] as T;

it("adds portions and says when a dish is missing a figure", () => {
  expect(totalOf([dish("a", { protein: 10 }, 1.5), dish("b", { protein: 2 })], "protein")).toEqual({ value: 17, partial: false });
  expect(totalOf([dish("a", { protein: 10 }), dish("b")], "protein")).toEqual({ value: 10, partial: true });
  expect(totalOf([dish("b")], "protein")).toBeNull();
});

it("splits energy only when all three figures are known and not all zero", () => {
  expect(sharesOf([dish("a", { protein: 25, carbs: 50, fat: 0 })])).toEqual({ protein: 1 / 3, carbs: 2 / 3, fat: 0 });
  expect(sharesOf([dish("water", { protein: 0, carbs: 0, fat: 0 })])).toBeNull();
  expect(sharesOf([dish("a", { protein: 25, carbs: 50, fat: 0 }), dish("b")])).toBeNull();
  expect(
    dishShares([dish("a", { protein: 10, carbs: 5, fat: 0 }), dish("b", { protein: 0, carbs: 5, fat: 0 })])?.map((d) => d.part),
  ).toEqual([0.75, 0.25]);
});

it("needs seven earlier meals of the same kind for a range", () => {
  const all = (n: number) => sittingsOf([meal(0, [food(40)]), ...many(n, (i) => 20 + i)]);
  expect(usualOf(all(6), first(all(6)), "protein")).toBeNull();
  expect(usualOf(all(7), first(all(7)), "protein")).toMatchObject({ low: 21.5, median: 23, high: 24.5, n: 7, far: null });
  const dinner = sittingsOf([meal(0, [food(40)], { period: "dinner" }), ...many(9, () => 20)]);
  expect(usualOf(dinner, first(dinner), "protein")).toBeNull();
});

it("speaks of more protein only when it is far outside ten earlier meals", () => {
  const of = (p: number, n: number) => {
    const all = sittingsOf([meal(0, [food(p)]), ...many(n, (i) => 28 + (i % 5))]);
    return lineOf(all, first(all), TODAY);
  };
  expect(of(45, 10)).toEqual({ kind: "nutrient", nutrient: "protein", more: true });
  expect(of(12, 10)).toEqual({ kind: "nutrient", nutrient: "protein", more: false });
  expect(of(33, 10)).toMatchObject({ kind: "dish", nth: 11 });
  expect(of(45, 9)).toMatchObject({ kind: "dish", nth: 10 });
  const one = sittingsOf([meal(0, [food(45)])]);
  expect(lineOf(one, first(one), TODAY)).toBeNull();
  const old = sittingsOf([meal(8, [food(45)]), meal(9, [food(20)])]);
  expect(lineOf(old, first(old), TODAY)).toBeNull();
});

it("reports a change only past the noise and with ten meals on both sides", () => {
  const now = (p: number, n = 10) => sittingsOf(many(n, (i) => p + (i % 3)));
  const change = (a: number, b: number, n = 10) => keyFigures(now(a), now(b, n))?.figures.find((f) => f.nutrient === "protein")?.change;
  expect(change(40, 30)).toMatchObject({ by: 10, same: false });
  expect(change(31, 30)?.same).toBe(true);
  expect(change(40, 30, 9)).toBeNull();
});

it("counts the meals a dish was in and marks long gaps", () => {
  const list = sittingsOf([meal(0, [food(1, "A"), food(1, "A")]), meal(1, [food(1, "A"), food(1, "B")]), meal(6, [food(1, "B")])]);
  expect(dishesOf(list).map((d) => [d.item.name, d.n])).toEqual([
    ["A", 2],
    ["B", 2],
  ]);
  expect(timesOf(list).days.map((d) => d.gap)).toEqual([0, 4, 0]);
  expect(timesOf(sittingsOf([meal(0, [food(1)], { start_ms: Date.parse("2026-12-20T05:00:00Z") })])).days).toEqual([]);
});

const some = fc.array(
  fc.record({
    back: fc.integer({ min: 0, max: 45 }),
    period: fc.constantFrom<Period | null>("breakfast", "lunch", "dinner", null),
    protein: fc.option(fc.integer({ min: 0, max: 80 }), { nil: undefined }),
    name: fc.constantFrom("A", "B", "C"),
  }),
  { minLength: 1, maxLength: 60 },
);
const build = (rows: { back: number; period: Period | null; protein: number | undefined; name: string }[]) =>
  rows.map((r, i) => {
    const { protein: _, ...rest } = food(0).per;
    const per = r.protein === undefined ? rest : { ...rest, protein: r.protein };
    return meal(r.back, [dish(r.name, per), dish("Side", { energy: 10, protein: 1, carbs: 1, fat: 0, fiber: 1, sodium: 1 })], {
      period: r.period,
      key: `k${String(i).padStart(3, "0")}`,
      start_ms: Date.parse(`${addDays(TODAY, -r.back)}T05:30:00Z`) + i,
    });
  });
const all = (orders: Meal[]) => {
  const list = sittingsOf(orders);
  return {
    key: keyFigures(list, []),
    mix: mixOf(list),
    amounts: amountsOf(list, "protein"),
    dishes: dishesOf(list).map((d) => [d.item.name, d.n, d.last]),
    line: list[0] && lineOf(list, list[0], TODAY)?.kind,
    times: timesOf(list),
  };
};

it("gives the same answer in any order, with a meal paid in two orders, and beside meals left out", () => {
  fc.assert(
    fc.property(some, fc.infiniteStream(fc.nat()), (rows, seeds) => {
      const orders = build(rows);
      const want = all(orders);
      const mixed = orders
        .map((o) => ({ o, r: seeds.next().value as number }))
        .sort((a, b) => a.r - b.r)
        .map((x) => x.o);
      expect(all(mixed)).toEqual(want);
      const split = orders.flatMap((o) =>
        o.period === null
          ? [o]
          : [
              { ...o, items: o.items.slice(0, 1) },
              { ...o, key: `${o.key}+`, items: o.items.slice(1) },
            ],
      );
      expect(all(split)).toEqual(want);
      const out = build([{ back: 50, period: "lunch", protein: 500, name: "Z" }]).map((o) => ({ ...o, key: "zzz", out: true }));
      expect(all([...orders, ...out])).toEqual(want);
    }),
    { numRuns: 100 },
  );
});

it("never lets an incomplete meal into a range", () => {
  const list = sittingsOf([...many(7, () => 30), meal(9, [food(30), dish("?")])]);
  expect(amountsOf(list, "protein")[0]).toMatchObject({ missing: 1, usual: { n: 7 } });
});
