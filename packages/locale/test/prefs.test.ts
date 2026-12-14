// @vitest-environment happy-dom

import { afterEach, expect, test, vi } from "vitest";
import { applyPrefs, chain, chainOf, chosen, followsBrowser, lang, prefs, SOURCE } from "../src/locale/i18n.ts";
import { bootPacksFor } from "../src/locale/l10n/load.ts";
import { langChoices } from "../src/locale/l10n/pick.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  Object.defineProperty(globalThis.navigator, "languages", { value: ["zh-CN", "zh"], configurable: true });
  Object.defineProperty(globalThis.navigator, "language", { value: "zh-CN", configurable: true });
});

afterEach(() => localStorage.clear());

test("nothing kept: the interface follows the browser's languages", () => {
  expect(chosen()).toBe(false);
  expect(followsBrowser()).toBe(true);
  expect(prefs()).toEqual(["zh-CN", "zh"]);
  expect(chain()[0]).toBe("zh-Hans");
  expect(lang()).toBe("zh-Hans");
  expect(document.documentElement.lang).toBe("zh-Hans");
  expect(langChoices().cur).toBe("");
});

test("the code's sentences are English; Simplified Chinese is a language pol has, like any other", () => {
  expect(SOURCE).toBe("en");
  expect(langChoices().list.map(([tag]) => tag)).toEqual(expect.arrayContaining(["en", "zh-Hans", "zh-Hant"]));
});

test("nothing kept, a browser in a language pol has: that language, then English", () => {
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
  expect(prefs()).toEqual(["fr-FR"]);
  expect(chainOf(prefs())).toEqual(["fr-FR", "fr", "en"]);
  vi.restoreAllMocks();
});

test("Simplified Chinese kept is Chinese, under pol's key and under V0.2's", () => {
  localStorage.setItem("pol.langs", JSON.stringify(["zh-Hans"]));
  expect(chosen()).toBe(true);
  expect(prefs()).toEqual(["zh-Hans"]);
  expect(chainOf(prefs())).toEqual(["zh-Hans", "en"]);
  expect(langChoices().cur).toBe("zh-Hans");
  localStorage.clear();
  localStorage.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
  expect(prefs()).toEqual(["zh-Hans"]);
});

test("V0.2's older key: zh is Chinese, en is English", () => {
  localStorage.setItem("sibian-os:lang", "zh");
  expect(chosen()).toBe(true);
  expect(followsBrowser()).toBe(false);
  expect(prefs()).toEqual(["zh-Hans"]);
  expect(chainOf(prefs())[0]).toBe("zh-Hans");
  localStorage.setItem("sibian-os:lang", "en");
  expect(prefs()).toEqual(["en"]);
});

test("following the browser, once picked, is kept as an empty list and reads the browser's languages", async () => {
  await applyPrefs([]);
  expect(localStorage.getItem("pol.langs")).toBe("[]");
  expect(chosen()).toBe(true);
  expect(followsBrowser()).toBe(true);
  expect(prefs()).toEqual(["zh-CN", "zh"]);
  expect(chain()[0]).toBe("zh-Hans");
  expect(langChoices().cur).toBe("");
  await applyPrefs(["en"]);
  expect(localStorage.getItem("pol.langs")).toBe(JSON.stringify(["en"]));
  expect(followsBrowser()).toBe(false);
  expect(lang()).toBe("en");
});

test("Chinese chains end at Simplified Chinese: they never fetch English", () => {
  expect(chainOf(["zh-TW"])).toEqual(["zh-Hant", "zh-Hans", "en"]);
  expect(bootPacksFor(chainOf(["zh-CN"]))).toEqual(["zh-Hans"]);
  expect(bootPacksFor(chainOf(["zh-TW"]))).toEqual(["zh-Hant", "zh-Hans"]);
  expect(bootPacksFor(chainOf(["zh-HK"]))).toEqual(["zh-Hant-HK", "zh-Hant", "zh-Hans"]);
  expect(bootPacksFor(chainOf(["en-US"]))).toEqual(["en"]);
  expect(bootPacksFor(chainOf(["ja"]))).toEqual(["ja", "en"]);
});

test("langChoices Follow browser label resolves in English and Simplified Chinese", async () => {
  await applyPrefs(["en"]);
  expect(langChoices().auto).toMatch(/^Follow browser · /);
  await applyPrefs(["zh-Hans"]);
  expect(langChoices().auto).toMatch(/^跟随浏览器 · /);
});

test("locale service exposes English about metadata", async () => {
  const HAN = /[\u3400-\u9fff\uf900-\ufaff]/;
  const { about } = await import("../src/index.ts");
  expect(about.title).toBe("Language");
  expect(about.summary.length).toBeGreaterThan(0);
  expect(HAN.test(about.title)).toBe(false);
  expect(HAN.test(about.summary)).toBe(false);
});
