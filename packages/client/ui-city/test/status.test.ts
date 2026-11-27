// @vitest-environment happy-dom
//
// What the shell says about the way to the city (status.ts): a word beside the city's mark,
// the line under a page's bar, and the times in them. Most of the time it says nothing.
// The person here reads Simplified Chinese, the source words; the times follow the language (shell-words.test.ts).
// The language is kept on the device as a person picks it: with none kept, the interface is in English.

import { expect, test, vi } from "vitest";
import { clockOf, lineOf, noteOf, wordOf } from "../src/status.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("pol.langs", JSON.stringify(["zh-Hans"])));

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

test("a way that came back and is not believed yet is 正在连接…, whatever waits", () => {
  expect(wordOf({ link: "back", pending: 0 }, false)).toEqual({ text: "正在连接…", tone: "quiet" });
  expect(wordOf({ link: "back", pending: 3, held: "unregistered" }, true)).toEqual({ text: "正在连接…", tone: "quiet" });
});

test("records on their way get a word only once they have taken a moment", () => {
  expect(wordOf({ link: "up", pending: 2 }, false)).toBeUndefined();
  expect(wordOf({ link: "up", pending: 2 }, true)).toEqual({ text: "正在发送 2 项", tone: "busy" });
});

test("an identity the directory does not have is said instead of what waits; putting it back, only once it takes a moment", () => {
  // Nothing is on its way while the queue is held, however many records wait.
  expect(wordOf({ link: "up", pending: 3, held: "unregistered" }, false)).toEqual({ text: "身份未注册", tone: "bad" });
  expect(wordOf({ link: "up", pending: 0, held: "unregistered" }, true)).toEqual({ text: "身份未注册", tone: "bad" });
  expect(wordOf({ link: "up", pending: 3, held: "registering" }, false)).toBeUndefined();
  expect(wordOf({ link: "up", pending: 3, held: "registering" }, true)).toEqual({ text: "正在 PLC 注册", tone: "busy" });
  // With no way to the city, that is what is said: the directory cannot be asked either.
  expect(wordOf({ link: "down", pending: 3, held: "unregistered" }, true)).toEqual({ text: "离线", tone: "quiet" });

  expect(noteOf({ link: "up", syncedAt: NOW, pending: 3, held: "unregistered" }, NOW)).toBe("身份未注册 · 3 项未发送");
  expect(noteOf({ link: "up", syncedAt: NOW, pending: 0, held: "unregistered" }, NOW)).toBe("身份未注册");
  expect(noteOf({ link: "up", syncedAt: NOW, pending: 2, held: "registering" }, NOW)).toBe("2 项未发送");
  // The line does not move: what was written waits at this device's end.
  expect(lineOf({ link: "up", syncedAt: NOW, first: undefined, pending: 3, held: "unregistered" }, NOW, true)).toEqual({
    text: "",
    flow: "wait",
    parked: 3,
  });
  expect(lineOf({ link: "up", syncedAt: NOW, first: undefined, pending: 0, held: "unregistered" }, NOW, true)).toBeUndefined();
  expect(noteOf({ link: "down", syncedAt: undefined, pending: 2, held: "unregistered" }, NOW)).toBe("离线 · 2 项未发送");
});

test("a time is said as a person says it on that day", () => {
  expect(clockOf(at("2026-11-18T21:24:00"), NOW)).toBe("今天 21:24");
  expect(clockOf(at("2026-11-17T09:05:00"), NOW)).toBe("昨天 9:05");
  expect(clockOf(at("2026-11-16T21:10:00"), NOW)).toBe("11月16日 21:10");
  // Just after midnight, a time before midnight is yesterday's.
  expect(clockOf(at("2026-11-18T23:59:00"), at("2026-11-19T00:01:00"))).toBe("昨天 23:59");
});

test("the city's sheet says nothing about the link while all is as it should be", () => {
  expect(noteOf({ link: "up", syncedAt: NOW, pending: 0 }, NOW)).toBeUndefined();
  expect(noteOf({ link: "up", syncedAt: NOW, pending: 0, cut: [] }, NOW)).toBeUndefined();
  // The city holds more of a set than one reading takes: the device shows its newest records, and says so.
  expect(noteOf({ link: "up", syncedAt: NOW, pending: 0, cut: [{ to: "did:zu:city", type: "ev/*" }] }, NOW)).toBe("只显示最近的记录");
  expect(noteOf({ link: "down", syncedAt: undefined, pending: 2, cut: [{ to: "did:zu:city" }] }, NOW)).toBe(
    "离线 · 2 项未发送 · 只显示最近的记录",
  );
  expect(noteOf({ link: "up", syncedAt: undefined, pending: 0 }, NOW)).toBeUndefined();
});

test("otherwise one line: 离线 with how old what is here is, 正在连接…, and what has not been sent", () => {
  expect(noteOf({ link: "down", syncedAt: at("2026-11-18T21:24:00"), pending: 0 }, NOW)).toBe("离线 · 更新于 今天 21:24");
  expect(noteOf({ link: "down", syncedAt: undefined, pending: 2 }, NOW)).toBe("离线 · 2 项未发送");
  expect(noteOf({ link: "retrying", syncedAt: NOW, pending: 0 }, NOW)).toBe("正在连接…");
  expect(noteOf({ link: "up", syncedAt: NOW, pending: 1 }, NOW)).toBe("1 项未发送");
});

test("the line under a page's bar: nothing while the city is in reach and everything is here", () => {
  expect(lineOf({ link: "up", syncedAt: NOW, first: undefined }, NOW)).toBeUndefined();
  // Records on their way move the line towards the city only once they have taken a moment; the word says how many.
  expect(lineOf({ link: "up", syncedAt: NOW, first: undefined, pending: 2 }, NOW)).toBeUndefined();
  expect(lineOf({ link: "up", syncedAt: NOW, first: undefined, pending: 2 }, NOW, true)).toEqual({ text: "", flow: "send" });
});

test("with no way to the city the line says how old what the page shows is", () => {
  expect(lineOf({ link: "down", syncedAt: at("2026-11-18T21:24:00"), first: undefined }, NOW)).toEqual({
    text: "更新于 今天 21:24",
    flow: "off",
  });
  // A device that never agreed with the city has no time to give: the line stands dashed, with no words.
  expect(lineOf({ link: "down", syncedAt: undefined, first: undefined }, NOW)).toEqual({ text: "", flow: "off" });
});

test("while a way that came back is not believed yet the line still says how old it is, moving towards the city", () => {
  expect(lineOf({ link: "back", syncedAt: at("2026-11-18T21:24:00"), first: undefined }, NOW)).toEqual({
    text: "更新于 今天 21:24",
    flow: "seek",
  });
  expect(noteOf({ link: "back", syncedAt: at("2026-11-18T21:24:00"), pending: 2 }, NOW)).toBe("正在连接… · 2 项未发送");
});

test("while sets are read for the first time the line says 同步中 and moves both ways", () => {
  expect(lineOf({ link: "up", syncedAt: undefined, first: { done: 3, of: 7 } }, NOW)).toEqual({
    text: "同步中",
    flow: "both",
    progress: 3 / 7,
  });
});
