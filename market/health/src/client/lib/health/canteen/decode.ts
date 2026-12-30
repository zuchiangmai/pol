import { type MealIn, type MealItemIn, PERIODS, type Period, validMeal } from "../db/meals.ts";
import { DIET_CODES, type Nutrient } from "../metrics/diet.ts";

export const CONNECTOR = "healthyliving";
export const PARSER = "healthyliving/1";
const TZ_MIN = 420;

type Row = Record<string, unknown>;

export interface Decoded {
  account: string;
  asOf: number;
  meals: MealIn[];
  bad: number;
}

const KEYS: readonly (readonly [string, Nutrient])[] = [
  ["calories", "energy"],
  ["protein_g", "protein"],
  ["carbs_g", "carbs"],
  ["fat_g", "fat"],
  ["fiber_g", "fiber"],
  ["sugar_g", "sugar"],
  ["sodium_mg", "sodium"],
];
const KNOWN = new Set(Object.values(DIET_CODES));

const isRow = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);
const rowsOf = (v: unknown): Row[] => (Array.isArray(v) ? v.filter(isRow) : []);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown, max = 500): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const periodOf = (v: unknown): Period | null => PERIODS.find((p) => p === v) ?? null;
const kept = (o: Row): Row => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null));
const texts = (v: unknown): string[] | null => {
  const all = Array.isArray(v) ? v.flatMap((x) => str(x, 60) ?? []).slice(0, 30) : [];
  return all.length ? all : null;
};

function itemOf(i: Row): MealItemIn | null {
  const portions = (num(i.qty) ?? Number.NaN) - (num(i.returned_qty) ?? 0);
  const name = str(i.name);
  if (!name || !(portions > 0)) return null;
  const given = isRow(i.nutrition) ? i.nutrition : {};
  const nutrients: Record<string, number> = {};
  for (const [key, n] of KEYS) {
    const v = num(given[key]);
    if (v !== null && v >= 0 && v < 1e9) nutrients[DIET_CODES[n]] = v;
  }
  return {
    dish: str(i.dish_code),
    name,
    portions,
    detail: kept({
      zh: str(i.name_zh),
      th: str(i.name_th),
      portion: str(i.portion_label, 100),
      portion_zh: str(i.portion_label_zh, 100),
      portion_th: str(i.portion_label_th, 100),
      allergens: texts(i.allergens),
    }),
    nutrients,
  };
}

function orderOf(o: Row): MealIn | null {
  const lines = rowsOf(o.items);
  const items = lines.flatMap((i) => itemOf(i) ?? []);
  const unread = lines.some((i) => {
    const left = (num(i.qty) ?? Number.NaN) - (num(i.returned_qty) ?? 0);
    return !str(i.name) || !Number.isFinite(left);
  });
  if (unread || !Array.isArray(o.items)) return null;
  return {
    id: str(o.id) ?? "",
    revision: num(o.version) ?? -1,
    voided: items.length === 0,
    start_ms: num(o.paid_at) ?? -1,
    tz_min: TZ_MIN,
    day: str(o.day) ?? "",
    period: periodOf(o.period),
    detail: kept({ no: num(o.no) }),
    items,
  };
}

const goneOf = (g: Row): MealIn => ({
  id: str(g.order_id) ?? "",
  revision: num(g.version) ?? -1,
  voided: true,
  start_ms: num(g.paid_at) ?? -1,
  tz_min: TZ_MIN,
  day: str(g.day) ?? "",
  period: periodOf(g.period),
  items: [],
});

export function decodeOrders(pages: readonly unknown[]): Decoded | null {
  const all = pages.filter(isRow);
  const [first] = all;
  const account = str(first?.member_id);
  const asOf = num(first?.cursor);
  if (!first || all.length !== pages.length || !account || asOf === null) return null;
  if (all.some((p) => str(p.member_id) !== account || !Array.isArray(p.orders)) || (all.at(-1)?.next ?? null) !== null) return null;
  const meals = new Map<string, MealIn>();
  let bad = 0;
  for (const p of all)
    for (const m of [
      ...rowsOf(p.orders).map(orderOf),
      ...rowsOf(p.tombstones)
        .filter((g) => (g.item_id ?? null) === null)
        .map(goneOf),
    ]) {
      if (!m || !validMeal(m, KNOWN)) {
        bad++;
        continue;
      }
      const twin = meals.get(m.id);
      if (!twin || m.revision > twin.revision || (m.revision === twin.revision && m.voided && !twin.voided)) meals.set(m.id, m);
    }
  return { account, asOf, meals: [...meals.values()], bad };
}
