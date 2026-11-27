// @vitest-environment happy-dom
//
// Which language the interface is in: the browser's for a person who never picked one (zumind 0185); a language
// picked on this device (pol's key, V0.2's keys) is kept; following the browser can also be picked, kept as an
// empty list.
//
// The browser here reads Chinese, and nothing is kept, before the modules that read them are loaded.

import { afterEach, expect, test, vi } from "vitest";
import { applyPrefs, chain, chainOf, chosen, followsBrowser, lang, prefs, SOURCE } from "../src/locale/i18n.ts";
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
  // As the page started: the browser reads Chinese, the source words.
  expect(chain()[0]).toBe(SOURCE);
  expect(lang()).toBe(SOURCE);
  expect(document.documentElement.lang).toBe(SOURCE);
  // 设置's 语言 shows following the browser.
  expect(langChoices().cur).toBe("");
});

test("nothing kept, a browser in a language pol has: that language, then English", () => {
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
  expect(prefs()).toEqual(["fr-FR"]);
  expect(chainOf(prefs())).toEqual(["fr-FR", "fr", "en", SOURCE]);
  vi.restoreAllMocks();
});

test("Simplified Chinese kept is Chinese, under pol's key and under V0.2's", () => {
  localStorage.setItem("pol.langs", JSON.stringify(["zh-Hans"]));
  expect(chosen()).toBe(true);
  expect(prefs()).toEqual(["zh-Hans"]);
  expect(chainOf(prefs())[0]).toBe(SOURCE);
  expect(langChoices().cur).toBe(SOURCE);
  localStorage.clear();
  localStorage.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
  expect(prefs()).toEqual(["zh-Hans"]);
});

test("V0.2's older key: zh is Chinese, en is English", () => {
  localStorage.setItem("sibian-os:lang", "zh");
  expect(chosen()).toBe(true);
  expect(followsBrowser()).toBe(false);
  expect(prefs()).toEqual([SOURCE]);
  expect(chainOf(prefs())[0]).toBe(SOURCE);
  localStorage.setItem("sibian-os:lang", "en");
  expect(prefs()).toEqual(["en"]);
});

test("following the browser, once picked, is kept as an empty list and reads the browser's languages", async () => {
  await applyPrefs([]);
  expect(localStorage.getItem("pol.langs")).toBe("[]");
  expect(chosen()).toBe(true);
  expect(followsBrowser()).toBe(true);
  expect(prefs()).toEqual(["zh-CN", "zh"]);
  expect(chain()[0]).toBe(SOURCE);
  expect(langChoices().cur).toBe("");
  // Picking a language again keeps that one.
  await applyPrefs(["en"]);
  expect(localStorage.getItem("pol.langs")).toBe(JSON.stringify(["en"]));
  expect(followsBrowser()).toBe(false);
  expect(lang()).toBe("en");
});
