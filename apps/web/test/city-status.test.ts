// What the shell says about the way to the city (city-status.ts): a word beside the city's mark,
// the line under a page's bar, and the times in them. Most of the time it says nothing.
// The person here reads Simplified Chinese, the source words; the times follow the language (shell-words.test.ts).


import { expect, test, vi } from "vitest";
import { agreedOf, clockOf, lineOf, wordOf } from "../src/city-status.ts";

vi.hoisted(() => {
  Object.defineProperty(globalThis.navigator, "languages", { value: ["zh-Hans"], configurable: true });
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});


const at = (text: string): number => new Date(text).getTime();
const NOW = at("2026-11-18T21:40:00");

test("with the city in reach and nothing on its way there is no word", () => {
  expect(wordOf({ link: "up", pending: 0 }, false)).toBeUndefined();
  expect(wordOf({ link: "retrying", pending: 0 }, false)).toBeUndefined();
});

test("with no way to the city the word is 离线, whatever waits", () => {
  expect(wordOf({ link: "down", pending: 0 }, false)).toEqual({ text: "离线", tone: "quiet" });
  expect(wordOf({ link: "down", pending: 3 }, true)).toEqual({ text: "离线", tone: "quiet" });
});

test("records on their way get a word only once they have taken a moment", () => {
  expect(wordOf({ link: "up", pending: 2 }, false)).toBeUndefined();
  expect(wordOf({ link: "up", pending: 2 }, true)).toEqual({ text: "送出 2", tone: "busy" });
});

test("a time is said as a person says it on that day", () => {
  expect(clockOf(at("2026-11-18T21:24:00"), NOW)).toBe("今天 21:24");
  expect(clockOf(at("2026-11-17T09:05:00"), NOW)).toBe("昨天 09:05");
  expect(clockOf(at("2026-11-16T21:10:00"), NOW)).toBe("11月16日 21:10");
  // Just after midnight, a time before midnight is yesterday's.
  expect(clockOf(at("2026-11-18T23:59:00"), at("2026-11-19T00:01:00"))).toBe("昨天 23:59");
});

test("when the device and the city last agreed: just now, a time, or not yet", () => {
  expect(agreedOf(NOW - 20_000, NOW)).toBe("刚刚");
  expect(agreedOf(at("2026-11-18T21:24:00"), NOW)).toBe("今天 21:24");
  expect(agreedOf(undefined, NOW)).toBe("还没有");
});

test("the line under a page's bar: nothing while the city is in reach and everything is here", () => {
  expect(lineOf({ link: "up", syncedAt: NOW, first: undefined }, NOW)).toBeUndefined();
});

test("with no way to the city the line says how old what the page shows is", () => {
  expect(lineOf({ link: "down", syncedAt: at("2026-11-18T21:24:00"), first: undefined }, NOW)).toEqual({ text: "截至 今天 21:24" });
  // A device that never agreed with the city has no time to give.
  expect(lineOf({ link: "down", syncedAt: undefined, first: undefined }, NOW)).toBeUndefined();
});

test("while sets are read for the first time the line says how far the device is", () => {
  expect(lineOf({ link: "up", syncedAt: undefined, first: { done: 3, of: 7 } }, NOW)).toEqual({ text: "正在取 · 3 / 7", share: 3 / 7 });
});
