// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { beforeAll, expect, test, vi } from "vitest";
import { when } from "../src/client/lib/when.ts";

vi.hoisted(() => {
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

beforeAll(async () => {
  await applyLanguages(["zh-Hans"]);
});

const now = new Date(2026, 11, 1, 15, 30).getTime();

test("within the hour an upload says how long ago; after that, the time it was made", () => {
  expect(when(now - 20_000, now)).not.toMatch(/\d{1,2}:\d{2}/);
  expect(when(now - 25 * 60_000, now)).toMatch(/25/);
  expect(when(new Date(2026, 11, 1, 14, 5).getTime(), now)).toBe("今天 14:05");
  expect(when(new Date(2026, 10, 30, 9, 41).getTime(), now)).toBe("昨天 9:41");
  expect(when(new Date(2026, 10, 19, 18, 2).getTime(), now)).toBe("11月19日 18:02");
});

test("an upload from another year shows its year", () => {
  expect(when(new Date(2025, 2, 7, 8, 0).getTime(), now)).toMatch(/^2025年3月7日 0?8:00$/);
});

test("a time ahead of the clock is said as now", () => {
  expect(when(now + 600_000, now)).toBe(when(now, now));
});
