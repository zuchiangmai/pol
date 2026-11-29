// @vitest-environment happy-dom

import { expect, test, vi } from "vitest";
import { fmt, format } from "../src/locale/i18n.ts";
import { applyLanguages } from "../src/words.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const AT = Date.UTC(2026, 10, 20, 1, 36);

test("a time of day has no zero before the hour in Chinese, and is written the same way everywhere", async () => {
  expect(fmt.clock(AT, "UTC")).toMatch(/^\D*1:36$/);
  expect(fmt.time(AT)).toBe(fmt.clock(AT));
  expect(fmt.stamp(AT)).toContain(fmt.clock(AT));
  expect(fmt.stamp(AT)).not.toMatch(/(^|\D)0\d:\d\d/);
  expect(fmt.dateTime(AT)).toContain(fmt.clock(AT));
  expect(format("{t, time}", { t: AT })).toBe(fmt.clock(AT));
  await applyLanguages(["zh-Hant"]);
  expect(fmt.clock(AT, "UTC")).toMatch(/^\D*1:36$/);
  await applyLanguages(["en"]);
  expect(fmt.clock(AT, "UTC")).toBe("1:36 AM");
  await applyLanguages(["de"]);
  expect(fmt.clock(AT, "UTC")).toBe("01:36");
  await applyLanguages(["zh-Hans"]);
});

test("in Chinese a value in Latin letters or digits is spaced from the Han around it; the sentence itself is left as written", () => {
  const off = "{city}尚未启用{what}";
  expect(format(off, { city: "Zuzalu ChiangMai", what: "观点归纳" }, "zh-Hans")).toBe("Zuzalu ChiangMai 尚未启用观点归纳");
  expect(format(off, { city: "清迈", what: "观点归纳" }, "zh-Hans")).toBe("清迈尚未启用观点归纳");
  expect(format("仅{city}居民可发布", { city: "4Seas" }, "zh-Hant")).toBe("仅 4Seas 居民可发布");
  expect(format("共{n}项", { n: 3 }, "zh-Hans")).toBe("共 3 项");
  expect(format("{n} 项", { n: 3 }, "zh-Hans")).toBe("3 项");
  expect(format("已收入 {city} 的日历", { city: "Zuzalu" }, "zh-Hans")).toBe("已收入 Zuzalu 的日历");
  expect(format("{city}を開く", { city: "Zuzalu" }, "ja")).toBe("Zuzaluを開く");
  expect(fmt.number(6, { style: "unit", unit: "millisecond", unitDisplay: "short" })).toBe("6 毫秒");
  expect(fmt.ago(AT - 5 * 60_000, AT)).toBe("5 分钟前");
  expect(fmt.date(AT, "long")).not.toContain(" ");
});

test("built-in languages use stable native autonyms and concise Hong Kong Traditional Chinese labels", () => {
  expect(fmt.language("my", "my")).toBe("မြန်မာ");
  expect(fmt.language("id", "id")).toBe("Bahasa Indonesia");
  expect(fmt.language("es", "es")).toBe("Español");
  expect(fmt.language("fr", "fr")).toBe("Français");
  expect(fmt.language("zh-Hant-HK", "zh-Hant-HK")).toBe("繁體中文（香港）");
  expect(fmt.language("zh-Hant-HK", "zh-Hans")).toBe("繁体中文（香港）");
  expect(fmt.language("zh-Hant-HK", "en")).toBe("Traditional Chinese (Hong Kong)");
});
