// @vitest-environment happy-dom
//
// The React layer as the device runs it: dsh's registry and renderer on
// pol's Cordis, an app's board drawn by the view that came with pol, the
// view following the app, and all of it gone when the app unloads.

import type { BoardDay, BoardNotice, BulletinBoard } from "@pol/app-kit/views/bulletin";
import { guarded } from "@pol/boot/sandbox";
import { ViewService } from "@pol/device";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Place, UiService } from "../src/index.ts";
import * as locale from "../src/locale.ts";
import * as renderer from "../src/renderer.ts";

// The words are V0.2's language packs, picked by the person's languages (v02/lib/i18n.js). These tests read the
// source words, so the person here writes Simplified Chinese; set before the modules that read it are loaded.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let root: Context;

beforeEach(async () => {
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  await root.plugin(UiService);
});

afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
};
/** A view's code is loaded when its app shows it: waits until the view has drawn into the box. */
const drawn = (box: HTMLElement, selector: string): Promise<void> =>
  vi.waitFor(() => expect(box.querySelector(selector)).not.toBeNull(), { timeout: 5000 });

/** A board as 布告栏 would hand it over, kept in memory. */
function board(
  coordinator: boolean,
  first: BoardNotice[] = [
    { id: "a~1", by: "did:zu:abcdefghijklmnop", at: Date.UTC(2026, 10, 18, 4), body: { text: "周五停水" }, pending: false },
  ],
  day: Partial<BoardDay> = {},
) {
  const listeners = new Set<() => void>();
  let notices: BoardNotice[] = first;
  const say = (): void => {
    for (const listener of listeners) listener();
  };
  const api: BulletinBoard = {
    me: "did:zu:me",
    city: () => ({ id: "did:zu:city", name: "测试城" }),
    can: () => coordinator,
    programs: () => [],
    load: () => {},
    count: () => 12,
    notices: () => notices,
    today: () => ({ from: Date.UTC(2026, 10, 18), to: Date.UTC(2026, 10, 19), events: [], joined: 1, posted: notices.length, ...day }),
    watch(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async post(text) {
      notices = [
        { id: `a~${notices.length + 1}`, by: "did:zu:me", at: Date.UTC(2026, 10, 18, 5), body: { text }, pending: true },
        ...notices,
      ];
      say();
      return true;
    },
    async takeDown(notice) {
      notices = notices.filter((n) => n.id !== notice.id);
      say();
      return true;
    },
  };
  return api;
}

function place(): Place & { readonly went: string[] } {
  const went: string[] = [];
  return { path: "", went, go: (path) => went.push(`go:${path}`), to: (path) => went.push(`to:${path}`), home: () => went.push("home") };
}

const show = (api: BulletinBoard, name = "bulletin") =>
  root.plugin(guarded({ inject: ["views"], apply: (ctx: Context) => void ctx.views.show("bulletin", api) }, name));

test("an app's board is drawn by the view that came with pol, and goes when the app unloads", async () => {
  const app = show(board(false));
  await app;
  expect(root.ui.has("bulletin")).toBe(true);
  const at = place();
  const box = root.ui.surface("bulletin", at) as HTMLElement;
  document.body.append(box);
  await drawn(box, ".bb-top h1");
  // V0.2's board: the app's name, the city, the three counts, the notice on its sheet, its signer by the end of their DID.
  expect(box.querySelector(".bb-top h1")?.textContent).toBe("bulletin");
  expect(box.querySelector(".bb-city")?.textContent).toBe("测试城");
  expect([...box.querySelectorAll(".bb-stat b")].map((b) => b.textContent)).toEqual(["12", "1", "1"]);
  expect(box.querySelector(".bb-note p")?.textContent).toBe("周五停水");
  expect(box.querySelector(".bb-note footer span")?.textContent).toContain("…klmnop");
  // Someone who holds no office gets no box to write in and no 撤回.
  expect(box.querySelector(".bb-compose")).toBeNull();
  expect(box.querySelector(".bb-off")).toBeNull();

  (box.querySelector("[data-home]") as HTMLElement).click();
  expect(at.went).toEqual(["home"]);

  await app.dispose();
  await settle();
  expect(root.ui.has("bulletin")).toBe(false);
  expect(box.querySelector(".bb")).toBeNull();
});

test("a coordinator posts and takes down through the view; the view follows the app", async () => {
  const api = board(true);
  await show(api);
  const box = root.ui.surface("bulletin", place()) as HTMLElement;
  document.body.append(box);
  await drawn(box, ".bb-compose");

  // The app's records change behind the view: the view draws again without being asked.
  await api.post("明天集市照常");
  await settle();
  expect([...box.querySelectorAll(".bb-note p")].map((p) => p.textContent)).toEqual(["明天集市照常", "周五停水"]);
  // Written here and not yet kept by the city: the sheet says so, in pol's words; the one the city has says nothing.
  expect([...box.querySelectorAll(".bb-note")].map((note) => note.querySelector(".unsent")?.textContent ?? "")).toEqual([
    "未发送正在发送",
    "",
  ]);

  // 撤回 asks once more on the sheet before it is done.
  (box.querySelector(".bb-note .bb-off") as HTMLElement).click();
  await settle();
  expect(box.querySelector(".bb-ask")?.textContent).toContain("撤回这条告示？");
  (box.querySelector(".bb-ask [data-yes]") as HTMLElement).click();
  await settle();
  expect([...box.querySelectorAll(".bb-note p")].map((p) => p.textContent)).toEqual(["周五停水"]);
});

test("a day with no notice yet has no 今日告示 count over 暂无告示: the board says it once", async () => {
  const api = board(false, []);
  await show(api);
  const box = root.ui.surface("bulletin", place()) as HTMLElement;
  document.body.append(box);
  await drawn(box, ".bb-stats");
  expect([...box.querySelectorAll(".bb-stat span")].map((s) => s.textContent)).toEqual(["居民", "今日入城"]);
  expect(box.querySelector(".bb-notes")?.textContent).toBe("暂无告示");
  expect(box.textContent).not.toContain("今日告示");
});

test("a day nobody joined on has no 今日入城 count: a 0 there says nothing", async () => {
  await show(board(false, [], { joined: 0 }));
  const box = root.ui.surface("bulletin", place()) as HTMLElement;
  document.body.append(box);
  await drawn(box, ".bb-stats");
  expect([...box.querySelectorAll(".bb-stat span")].map((s) => s.textContent)).toEqual(["居民"]);
});

test("今日活动 writes each event's time in its own zone, as 活动 does, with the zone only when the device's differs", async () => {
  const from = Date.UTC(2026, 10, 18);
  // 04:00 UTC is 18:00 in Kiritimati, 14 hours ahead of UTC.
  const start = from + 4 * 3_600_000;
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const events = [
    { id: "a~far", start, title: "远方", tz: "Pacific/Kiritimati" },
    { id: "a~home", start, title: "本地", tz: here },
    { id: "a~none", start, title: "无时区" },
    { id: "a~odd", start, title: "怪时区", tz: "Mars/Olympus" },
    { id: "a~on", start: from - 3_600_000, title: "通宵", tz: "Pacific/Kiritimati" },
  ];
  await show(board(false, [], { from, to: from + 86_400_000, events }));
  const box = root.ui.surface("bulletin", place()) as HTMLElement;
  document.body.append(box);
  await drawn(box, ".bb-evs");
  const times = [...box.querySelectorAll(".bb-evs time")].map((x) => x.textContent ?? "");
  expect(times[0]).toBe("18:00 (GMT+14:00)");
  // The device's own zone, no zone, a zone no one knows: the device's time, with no zone written.
  const local = new Date(start);
  const hm = `${String(local.getHours()).padStart(2, "0")}:${String(local.getMinutes()).padStart(2, "0")}`;
  expect(times.slice(1, 4)).toEqual([hm, hm, hm]);
  expect(times[4]).toBe("进行中");
});

test("a view that came with pol is drawn only for an app pol published: another publisher's app showing 「clock」 gets no built-in page", async () => {
  const SOMEONE = "did:zu:someone";
  // What the roster says of the apps installed here (packages/device apps.ts): a resident's 水钟 under its own short
  // name, a resident's app that took pol's short name, and pol's own.
  const installed = [
    { id: "a1", name: "water", publisher: SOMEONE, title: "水钟", enabled: true },
    { id: "a2", name: "clock", publisher: SOMEONE, title: "水钟", enabled: true },
  ];
  root.provide("apps", { list: () => installed });
  const showClock = (name: string) =>
    root.plugin(guarded({ inject: ["views"], apply: (ctx: Context) => void ctx.views.show("clock", {}) }, name));

  const water = showClock("water");
  await water;
  expect(root.ui.has("water")).toBe(false);
  expect(root.ui.surface("water", place())).toBeUndefined();
  await water.dispose();

  const borrowed = showClock("clock");
  await borrowed;
  expect(root.ui.has("clock")).toBe(false);
  await borrowed.dispose();

  // pol's 水钟, and a row of pol's own tree (no installed app goes by its name), are drawn with the view.
  installed.splice(0, installed.length, { id: "a3", name: "clock", publisher: "pol", title: "水钟", enabled: true });
  const own = showClock("clock");
  await own;
  expect(root.ui.has("clock")).toBe(true);
  await own.dispose();
  await show(board(false), "app-bulletin");
  expect(root.ui.has("app-bulletin")).toBe(true);
});

test("an app whose view did not come with pol has no place here, and the box is one", async () => {
  await root.plugin(guarded({ inject: ["views"], apply: (ctx: Context) => void ctx.views.show("unknown-view", {}) }, "other"));
  expect(root.ui.has("other")).toBe(false);
  expect(root.ui.surface("other", place())).toBeUndefined();
  await show(board(false));
  expect(root.ui.surface("bulletin", place())).toBe(root.ui.surface("bulletin", place()));
});
