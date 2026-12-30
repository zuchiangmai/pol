import { localToday } from "../src/client/day.ts";
import { decodeOrders } from "../src/client/lib/health/canteen/decode.ts";
import { type Meal, newestFirst, shownMeal } from "../src/client/lib/health/db/meals.ts";
import { addDays, weekday } from "../src/client/lib/health/score/sleep/clock.ts";
import type { MealBook } from "../src/client/meals/book.ts";

type Dish = readonly [
  code: string,
  name: string,
  th: string,
  facts: readonly (number | null)[],
  allergens: readonly string[],
  portion: string,
];

const MAINS: readonly Dish[] = [
  ["PRBEEF", "Beef & Veggie Bowl", "ข้าวหน้าเนื้อและผัก", [612, 38, 46, 28, 7, 9, 610], ["soy", "sesame"], "420 g"],
  ["PRCHIX", "Grilled Chicken Salad", "สลัดไก่ย่าง", [420, 34, 18, 22, 6, 7, 540], ["mustard"], "350 g"],
  ["PRSALM", "Salmon Poke Bowl", "ข้าวหน้าแซลมอน", [560, 33, 62, 19, 5, 11, 890], ["fish", "soy"], "400 g"],
  ["PRTOFU", "Tofu Green Curry", "แกงเขียวหวานเต้าหู้", [450, 21, 40, 22, 5, 8, 950], ["soy"], "380 g"],
  ["PRSOUP", "Tom Yum Soup", "ต้มยำ", [260, 24, 13, 12, 2, 5, 1170], ["shellfish", "fish"], "350 ml"],
  ["PRBASS", "Steamed Sea Bass", "ปลากะพงนึ่ง", [300, 36, 8, 13, 1, 1, 520], ["fish"], "300 g"],
  ["PRPUMP", "Pumpkin & Quinoa Bowl", "ฟักทองและควินัว", [440, 17, 58, 14, 12, 12, 430], [], "380 g"],
];
const SIDES: readonly Dish[] = [
  ["SDRICE", "Brown Rice", "ข้าวกล้อง", [180, 4, 38, 2, 3, 1, 10], [], "150 g"],
  ["SDMANG", "Mango Smoothie", "สมูทตี้มะม่วง", [180, 4, 38, 1, 2, 28, 35], ["milk"], "300 ml"],
  ["SDBROC", "Broccoli", "บรอกโคลี", [75, 4, 7, 4, 4, 2, 60], [], "120 g"],
];
const BREAKFAST: readonly Dish[] = [
  ["BFYOGU", "Yogurt with Granola", "โยเกิร์ตกราโนลา", [360, 16, 45, 13, 5, 19, 120], ["milk", "nuts", "gluten"], "280 g"],
  ["BFEGGS", "Eggs & Avocado Toast", "ขนมปังไข่อะโวคาโด", [430, 20, 34, 24, 8, 4, 580], ["egg", "gluten"], "260 g"],
];
const SPECIAL: Dish = ["PRFORE", "Foreste Bowl", "ฟอเรสเต้โบวล์", [], [], "400 g"];
const HOURS = { breakfast: 8 * 60 + 5, lunch: 12 * 60 + 25, dinner: 18 * 60 + 35 } as const;
const FACTS = ["calories", "protein_g", "carbs_g", "fat_g", "fiber_g", "sugar_g", "sodium_mg"] as const;

const HANS: Readonly<Record<string, string>> = {
  PRBEEF: "\u725b\u8089\u852c\u83dc\u996d",
  PRCHIX: "\u70e4\u9e21\u6c99\u62c9",
  PRSALM: "\u4e09\u6587\u9c7c\u6ce2\u5947\u996d",
  PRTOFU: "\u8c46\u8150\u7eff\u5496\u55b1",
  PRSOUP: "\u51ac\u9634\u529f\u6c64",
  PRBASS: "\u6e05\u84b8\u6d77\u9c88\u9c7c\u914d\u59dc\u4e1d\u548c\u9999\u83dc",
  PRPUMP: "\u5357\u74dc\u85dc\u9ea6\u996d",
  SDRICE: "\u7cd9\u7c73\u996d",
  SDMANG: "\u8292\u679c\u5976\u6614",
  BFYOGU: "\u9178\u5976\u914d\u683c\u5170\u8bfa\u62c9\u9ea6\u7247",
  BFEGGS: "\u9e21\u86cb\u725b\u6cb9\u679c\u5410\u53f8",
};

function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const line = (d: Dish, id: number) => ({
  id,
  dish_code: d[0],
  name: d[1],
  name_zh: HANS[d[0]] ?? null,
  name_th: d[2],
  qty: 1,
  returned_qty: 0,
  portion_label: d[5],
  allergens: d[4],
  nutrition: Object.fromEntries(FACTS.map((k, i) => [k, d[3][i] ?? null])),
});

export function pages(name: string, today: string): unknown[] {
  const next = random(7);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)] as T;
  const [, kind = "", count = ""] = name.split("-");
  const shift = kind === "old" ? Number(count) : 0;
  const most = kind === "n" ? Number(count) : Number.POSITIVE_INFINITY;
  const orders: unknown[] = [];
  let id = 1;
  for (let back = 0; back < 420 && orders.length < most; back++) {
    const day = addDays(today, -back - shift);
    const away = back > 9 && back < 14;
    for (const [period, chance] of [
      ["dinner", 0.42],
      ["lunch", 0.74],
      ["breakfast", 0.16],
    ] as const) {
      const first = back === 0;
      if (orders.length >= most || (first && period !== "lunch") || (!first && (away || next() > chance * (weekday(day) < 5 ? 1 : 0.5))))
        continue;
      const plates: Dish[] = first
        ? [MAINS[0] as Dish, SIDES[1] as Dish]
        : period === "breakfast"
          ? [pick(BREAKFAST)]
          : [pick(MAINS), ...(next() < 0.62 ? [pick(SIDES)] : [])];
      if (first && kind === "six") plates.push(...MAINS.slice(1, 4), SIDES[0] as Dish);
      if (kind === "part" && first) plates.splice(1, 1, SPECIAL);
      if (kind === "none" && first) plates.splice(0, 2, SPECIAL);
      if (!first && next() < 0.04) plates.push(SPECIAL);
      const at = first ? 12 * 60 + 36 : HOURS[period] + Math.round((next() + next() - 1) * 34);
      orders.push({
        id: `sample-${id}`,
        no: id++,
        period,
        day,
        paid_at: Date.parse(`${day}T00:00:00Z`) + (at - 420) * 60_000,
        version: 1,
        items: plates.map((d, i) => line(d, i + 1)),
      });
    }
  }
  return [{ cursor: 1, days: 365, next: null, member_id: "sample", orders, tombstones: [] }];
}

export function sampleBook(name: string, today = localToday(Date.now())): MealBook {
  const out = new Set<string>();
  const all: Meal[] = (decodeOrders(pages(name, today))?.meals ?? []).map((m) => shownMeal(m, m.id, false)).sort(newestFirst);
  return {
    read: async (from) => all.filter((m) => !from || m.day >= from).map((m) => ({ ...m, out: out.has(m.key) })),
    last: async () => all[0]?.day ?? null,
    async leaveOut(keys, left) {
      for (const k of keys)
        if (left) out.add(k);
        else out.delete(k);
    },
  };
}
