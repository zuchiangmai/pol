// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { domain, hashId, type Layer, resolve, use } from "../src/locale/i18n.ts";

const layer = (locale: string, entries: Record<string, string>): Layer => ({
  domain: "os",
  locale,
  tier: 4,
  entries,
  safe: true,
  builtin: true,
});

test("a Chinese chain resolves down to Simplified Chinese and no further", () => {
  const dict = resolve(
    ["zh-Hant", "zh-Hans", "en"],
    [layer("zh-Hant", { a: "甲" }), layer("zh-Hans", { b: "乙" }), layer("en", { c: "C" })],
  );
  expect([...(dict.get("os")?.keys() ?? [])].sort()).toEqual(["a", "b"]);
});

test("an English chain still reads the English pack while code says sentences in Chinese", () => {
  const dict = resolve(["en"], [layer("en", { c: "C" })]);
  expect(dict.get("os")?.get("c")?.text).toBe("C");
});

test("another language falls back to English, then to the code's sentence", () => {
  const dict = resolve(["fr", "en"], [layer("fr", { a: "Un" }), layer("en", { a: "One", b: "Two" })]);
  expect(dict.get("os")?.get("a")?.text).toBe("Un");
  expect(dict.get("os")?.get("b")?.text).toBe("Two");
});

test("a sentence the code still says in Chinese is written out as Chinese, spaced around Latin and numbers", () => {
  use(new Map(), { save: false });
  expect(domain("os")("共{n}项", { n: 3 })).toBe("共 3 项");
  expect(domain("os")("已收入 {city} 的日历", { city: "Zuzalu" })).toBe("已收入 Zuzalu 的日历");
});

test("an English sentence found in the Simplified Chinese pack is said in Chinese, formatted as Chinese", () => {
  const id = hashId("{n} items");
  use(resolve(["zh-Hans", "en"], [{ ...layer("zh-Hans", { [id]: "共{n}项" }) }]), { save: false });
  expect(domain("os")("{n} items", { n: 3 })).toBe("共 3 项");
  expect(domain("os")("{n} things", { n: 3 })).toBe("3 things");
  use(new Map(), { save: false });
});

test("Simplified Chinese counts as whole: a sentence still written in Chinese in the code is its own Chinese", async () => {
  const { coverage } = await import("../src/locale/l10n/coverage.ts");
  const hans = (await coverage()).find((c) => c.locale === "zh-Hans");
  expect(hans?.total).toBeGreaterThan(1000);
  expect(hans?.missing).toBe(0);
});

test("putting the same words in place again writes nothing to the page's root", async () => {
  use(resolve(["zh-Hans"], []), { save: false });
  const changes: MutationRecord[] = [];
  const watch = new MutationObserver((records) => changes.push(...records));
  watch.observe(document.documentElement, { attributes: true });
  use(resolve(["zh-Hans"], []), { save: false });
  await Promise.resolve();
  watch.disconnect();
  expect(changes).toEqual([]);
});
