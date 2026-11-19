import { expect, test } from "vitest";
import { ago } from "../src/ago.ts";

const NOW = Date.UTC(2026, 10, 19, 8, 0, 0);

test("says how long ago in the workshop's words", () => {
  expect(ago(NOW - 5_000, NOW)).toBe("刚刚");
  expect(ago(NOW - 5 * 60_000, NOW)).toBe("5 分钟前");
  expect(ago(NOW - 3 * 3_600_000, NOW)).toBe("3 小时前");
  expect(ago(NOW - 2 * 86_400_000, NOW)).toBe("2 天前");
  expect(ago(NOW - 14 * 86_400_000, NOW)).toBe("2 周前");
  expect(ago(NOW - 90 * 86_400_000, NOW)).toBe("3 个月前");
});

test("an app that came with pol has no time, so no words rather than a count from 1970", () => {
  expect(ago(0, NOW)).toBe("");
});

test("a time ahead of this device's clock reads as just now", () => {
  expect(ago(NOW + 60_000, NOW)).toBe("刚刚");
});
