import { expect, test } from "vitest";
import { autoDaysOf, autoZoneOf, dayState } from "../src/client/lib/auto.ts";
import type { Chan } from "../src/model.ts";

const ev = (id: string, start: number, tz: string): Chan => ({ id, kind: "event", title: id, ev: { start, tz } }) as Chan;

test("an event falls on the day it starts in its own zone, and a day lists its events in the order they start", () => {
  const late = ev("late", Date.UTC(2026, 11, 2, 15, 30), "Asia/Bangkok");
  const early = ev("early", Date.UTC(2026, 11, 2, 2, 0), "Asia/Bangkok");
  const after = ev("after", Date.UTC(2026, 11, 2, 17, 30), "Asia/Bangkok");
  const days = autoDaysOf([after, late, early]);
  expect([...days].map(([k, v]) => [k, v.map((c) => c.id)])).toEqual([
    ["2026-12-03", ["after"]],
    ["2026-12-02", ["early", "late"]],
  ]);
});

test("the calendar takes the first zone Intl knows, and none when no event has one", () => {
  expect(autoZoneOf([ev("a", 0, "Not/AZone"), ev("b", 0, "Asia/Bangkok")])).toBe("Asia/Bangkok");
  expect(autoZoneOf([ev("a", 0, "")])).toBeUndefined();
});

test("a day's box is unticked with none of its events chosen, mixed with some, ticked with all", () => {
  const day = [ev("a", 0, "UTC"), ev("b", 0, "UTC")];
  expect(dayState(day, new Set())).toBe("false");
  expect(dayState(day, new Set(["b"]))).toBe("mixed");
  expect(dayState(day, new Set(["a", "b", "x"]))).toBe("true");
});
