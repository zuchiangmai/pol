import fc from "fast-check";
import { expect, it } from "vitest";
import { CONNECTOR, decodeOrders, PARSER } from "../src/client/lib/health/canteen/decode.ts";
import { importMeals, mealsOf } from "../src/client/lib/health/db/meals.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { sittingsOf, totalOf } from "../src/client/lib/health/score/meals.ts";
import { freshDb } from "./sqlite.ts";

const AT = Date.parse("2026-12-20T05:30:00Z");
const nutrition = { calories: 320, protein_g: 38, carbs_g: 2, fat_g: 14, fiber_g: null, sugar_g: null, sodium_mg: null };
const item = (over: object = {}) => ({
  id: 1,
  dish_code: "PR1",
  name: "Chicken",
  name_zh: "\u9e21",
  name_th: null,
  qty: 2,
  returned_qty: 1,
  ver: 3,
  nutrition,
  ...over,
});
const order = (over: object = {}) => ({
  id: "o1",
  no: 12,
  period: "lunch",
  day: "2026-12-20",
  paid_at: AT,
  version: 5,
  items: [item()],
  ...over,
});
const page = (over: object = {}) => ({ cursor: 100, days: 30, next: null, member_id: "m1", orders: [order()], tombstones: [], ...over });
const save = (pages: unknown[]) => {
  const db = freshDb();
  seedMetrics(db);
  const d = decodeOrders(pages);
  if (!d) throw new Error("refused");
  const r = importMeals(
    db,
    { source: { connector: CONNECTOR, externalId: d.account }, parser: PARSER, asOf: d.asOf, meals: d.meals },
    { now: AT },
  );
  return { d, r, meals: mealsOf(db) };
};

it("counts what was kept, per portion, and leaves unknown nutrients unknown", () => {
  const { meals, d } = save([page()]);
  expect(d).toMatchObject({ account: "m1", asOf: 100, bad: 0 });
  expect(meals[0]?.items[0]).toMatchObject({ portions: 1, dish: "PR1", per: { protein: 38 } });
  expect(meals[0]?.items[0]?.per.fiber).toBeUndefined();
  expect(meals[0]?.detail).toEqual({ no: 12 });
});

it("drops returned lines and hides an order that was returned whole", () => {
  expect(
    save([page({ orders: [order({ items: [item({ returned_qty: 2 }), item({ name: "Rice", returned_qty: 0 })] })] })]).meals[0]?.items,
  ).toHaveLength(1);
  expect(save([page({ orders: [order({ items: [item({ returned_qty: 2 })] })] })]).meals).toEqual([]);
  expect(save([page({ orders: [order({ items: [] })] })]).meals).toEqual([]);
});

it("lets the cancellation win at the same version and the newer order win otherwise", () => {
  const gone = { order_id: "o1", item_id: null, version: 5, paid_at: AT, day: "2026-12-20", period: "lunch" };
  expect(save([page({ tombstones: [gone] })]).meals).toEqual([]);
  expect(save([page({ tombstones: [{ ...gone, version: 4 }] })]).meals).toHaveLength(1);
  expect(save([page({ tombstones: [{ ...gone, version: 9, item_id: 3 }] })]).meals).toHaveLength(1);
  expect(save([page({ next: "2" }), page({ orders: [order({ version: 6, period: "brunch" })] })]).meals[0]?.period).toBeNull();
});

it("reports a cancellation it cannot place instead of losing it silently", () => {
  expect(decodeOrders([page({ tombstones: [{ order_id: "o9", item_id: null, version: 5 }] })])?.bad).toBe(1);
});

it("refuses a response that is incomplete or belongs to two people", () => {
  for (const pages of [
    [],
    [page({ cursor: undefined })],
    [page({ member_id: null })],
    [page({ next: "2" })],
    [page({ next: "2" }), page({ member_id: "m2" })],
    [page({ orders: null })],
  ])
    expect(decodeOrders(pages)).toBeNull();
});

it("never hands the database a meal it would reject", () => {
  const odd = fc.oneof(fc.constantFrom(null, undefined, "", " ", -1, 0, 1.5, Number.NaN, 1e12, "x".repeat(900), [], {}), fc.jsonValue());
  const line = fc
    .record({
      dish_code: odd,
      name: odd,
      qty: odd,
      returned_qty: odd,
      nutrition: fc.record({ calories: odd, protein_g: odd, fiber_g: odd }),
      allergens: odd,
      category: odd,
    })
    .map((x) => item(x));
  const o = fc.record({
    id: odd,
    day: odd,
    paid_at: odd,
    version: odd,
    period: odd,
    no: odd,
    items: fc.oneof(odd, fc.array(line, { maxLength: 4 })),
  });
  fc.assert(
    fc.property(
      fc.array(o, { maxLength: 4 }),
      fc.array(fc.record({ order_id: odd, item_id: odd, version: odd, paid_at: odd, day: odd }), { maxLength: 3 }),
      (a, t) => {
        const some = a.map((x, i) => (i % 2 ? x : { ...order(), ...Object.fromEntries(Object.entries(x).slice(i % 5)), id: `k${i}` }));
        expect(save([page({ orders: some, tombstones: t })]).r.rejected).toBe(0);
      },
    ),
    { numRuns: 60 },
  );
}, 60_000);

it("reads two orders of one lunch as one meal", () => {
  const { meals } = save([
    page({
      orders: [
        order(),
        order({ id: "o2", paid_at: AT + 60_000, items: [item({ name: "Tea", nutrition: { ...nutrition, protein_g: 1 } })] }),
      ],
    }),
  ]);
  const [s, ...rest] = sittingsOf(meals);
  expect(rest).toEqual([]);
  expect(s?.start_ms).toBe(AT);
  expect(s && totalOf(s.items, "protein")).toEqual({ value: 39, partial: false });
});
