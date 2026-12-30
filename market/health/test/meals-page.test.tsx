// @vitest-environment happy-dom
import { applyLanguages } from "@pol/locale/words";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CONNECTOR, decodeOrders, PARSER } from "../src/client/lib/health/canteen/decode.ts";
import { sittingsOf } from "../src/client/lib/health/score/meals.ts";
import { lanesOf, niceMax, spansOf } from "../src/client/meals/meals-charts.tsx";
import { mealsData } from "../src/client/meals/meals-summary.ts";
import { sampleBook } from "./meals-sample.ts";
import { flush, openApp } from "./open-app.tsx";

vi.setConfig({ testTimeout: 60_000 });
vi.mock("../src/client/meals/home.ts", () => ({ HOME_MEALS: true }));

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await applyLanguages(["en"]);
  vi.setSystemTime(new Date("2026-12-29T14:00:00"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const open = async (sub: string, name: string) => {
  const app = await openApp(sub, (d) => {
    d.meals = sampleBook(name);
  });
  for (let i = 0; i < 20 && !app.box.querySelector(".h-meal"); i++) {
    await vi.dynamicImportSettled();
    await flush(50);
  }
  return app;
};
const press = async (box: Element, text: string) => {
  const hit = [...box.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent)?.includes(text));
  if (!hit) throw new Error(`no button ${text}`);
  hit.click();
  await flush(50);
};
const hero = (box: Element) => box.querySelector(".h-meal")?.textContent ?? "";

it("shows the latest meal, its dishes, and the comparison with earlier lunches", async () => {
  const { box } = await open("meals", "meals");
  expect(hero(box)).toContain("Beef & Veggie Bowl");
  expect(hero(box)).toContain("42");
  expect(box.textContent).toContain("Compared with your usual lunch");
  expect(box.textContent).toContain("Order times");
  expect(box.textContent).toContain("Contains soy, sesame");
  expect(box.querySelector(".h-side")?.textContent).toContain("Healthy Meals");
});

it("moves between meals and stays on a meal when it is left out", async () => {
  const { box } = await open("meals", "meals");
  const first = hero(box);
  await press(box, "Don’t count this meal");
  await flush(50);
  expect(hero(box)).toContain("Beef & Veggie Bowl, Mango Smoothie");
  expect(hero(box)).toContain("Left out of every average and range.");
  await press(box, "Count this meal again");
  await flush(50);
  expect(hero(box)).toBe(first);
  await press(box, "Previous meal");
  expect(hero(box)).not.toBe(first);
  await press(box, "Next meal");
  expect(hero(box)).toBe(first);
});

it("leaves the charts out until there are enough meals", async () => {
  const one = await open("meals", "meals-n-1");
  expect(one.box.textContent).not.toContain("Every meal");
  const two = await open("meals", "meals-n-2");
  expect(two.box.textContent).toContain("Every meal");
  expect(two.box.textContent).not.toContain("Amount in each meal");
});

it("says a figure is a minimum when a dish has none, and never shows it as zero", async () => {
  const part = await open("meals", "meals-part");
  expect(hero(part.box)).toContain("at least");
  const none = await open("meals", "meals-none");
  expect(hero(none.box)).toContain("The canteen has no nutrition data for this meal.");
  expect(hero(none.box)).not.toMatch(/\b0 g/);
});

it("says when a meal's address leads nowhere", async () => {
  const app = await openApp("meals/nope", (d) => {
    d.meals = sampleBook("meals-n-2");
  });
  await vi.dynamicImportSettled();
  await flush(50);
  expect(app.box.textContent).toContain("This meal can’t be found.");
});

it("offers another try when the meals can't be read", async () => {
  let fails = true;
  const app = await openApp("meals", (d) => {
    const held = sampleBook("meals-n-2");
    d.meals = { ...held, read: (from) => (fails ? Promise.reject(new Error("locked")) : held.read(from)) };
  });
  await flush(50);
  expect(app.box.textContent).toContain("Can’t read the data.");
  fails = false;
  await press(app.box, "Try Again");
  await vi.dynamicImportSettled();
  await flush(50);
  expect(hero(app.box)).toContain("Beef & Veggie Bowl");
});

it("keeps dots apart, rounds the axis, and leaves no week or month out", () => {
  expect(new Set(lanesOf([10, 10, 10, 10, 10])).size).toBe(5);
  expect([niceMax(0), niceMax(41), niceMax(985)]).toEqual([1, 50, 1000]);
  const day = (d: string) => ({ day: d, at: [{ key: d, period: "lunch" as const, minute: 720 }], gap: 0 });
  const days = [day("2026-12-29"), day("2026-10-02")];
  expect(spansOf(days, "month", (d) => d).map((r) => [r.key, r.at.length])).toEqual([
    ["2026-12-01", 1],
    ["2026-11-01", 0],
    ["2026-10-01", 1],
  ]);
  expect(spansOf(days, "week", (d) => d)).toHaveLength(14);
});

it("tells the assistant what is unknown and what is only a minimum", async () => {
  const list = sittingsOf(await sampleBook("meals-part").read());
  const text = mealsData(list.slice(0, 10), [], 30);
  expect(text).toContain(">=38");
  expect(text).toContain("not daily totals");
  expect(text).not.toContain("NaN");
});

it("shows meals kept in the real database, and keeps one left out", async () => {
  const order = (n: number, back: number) => {
    const day = `2026-12-${String(29 - back).padStart(2, "0")}`;
    return {
      id: `o-${n}`,
      no: n,
      period: "lunch",
      day,
      paid_at: Date.parse(`${day}T05:30:00Z`),
      version: 1,
      items: [{ dish_code: "RICE", name: "Rice Bowl", qty: 1, returned_qty: 0, nutrition: { protein_g: 20 + n, carbs_g: 50, fat_g: 10 } }],
    };
  };
  const got = decodeOrders([{ cursor: 1, days: 30, next: null, member_id: "m", orders: [order(1, 0), order(2, 1)], tombstones: [] }]);
  if (!got) throw new Error("not read");
  const { box, deps, show } = await openApp("", async (d) => {
    await d.db.rpc.importMeals({
      source: { connector: CONNECTOR, externalId: got.account },
      parser: PARSER,
      asOf: got.asOf,
      meals: got.meals,
    });
  });
  await flush(200);
  expect(hero(box)).toContain("Rice Bowl");
  expect(hero(box)).toContain("21");
  await show("meals");
  await flush(100);
  await press(box, "Don’t count this meal");
  await flush(100);
  expect((await deps.db.rpc.meals({})).map((m) => m.out)).toEqual([true, false]);
  await show("");
  await flush(200);
  expect(hero(box)).toContain("22");
});

it("says so when leaving a meal out can't be saved", async () => {
  const app = await openApp("meals", (d) => {
    d.meals = { ...sampleBook("meals-n-2"), leaveOut: () => Promise.reject(new Error("full")) };
  });
  await vi.dynamicImportSettled();
  await flush(50);
  await press(app.box, "Don’t count this meal");
  expect(app.toasts).toHaveLength(1);
  expect(hero(app.box)).not.toContain("Left out");
});
