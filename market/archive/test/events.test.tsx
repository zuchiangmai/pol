// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { applyLanguages } from "@pol/locale/words";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { eventRows, pageOf, pagerOf, pickEvents, whenCounts } from "../src/client/lib/evlist.ts";
import { cityRows } from "../src/client/lib/shelf.ts";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel, Chan } from "../src/model.ts";
import { archiveOf } from "./screens/archive.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { click, page, settle, type, unmount } = await import("./screens/draw.tsx");

beforeEach(async () => {
  await applyLanguages(["zh-Hans"]);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
});
afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const DAY = 86_400_000;
const idAt = (i: number): string => `e${(i + 4).toString(16).padStart(3, "0")}`.repeat(16);

function many(n: number): Archive {
  const w = archiveOf({});
  const first = w.chans.get(data.EVENT) as Chan & { ev: NonNullable<Chan["ev"]> };
  const chans = new Map(w.chans);
  for (let i = 0; i < n; i++) {
    const id = idAt(i);
    const soon = i === n - 1;
    const at = soon ? data.NOW + 2 * DAY : first.ev.start - (i + 1) * 9 * DAY;
    chans.set(id, {
      ...first,
      id,
      ref: `${data.ADA}~x${i}`,
      title: soon ? "未来工作坊" : `往期分享 ${i}`,
      list: first.list.slice(0, (i % 3) + 1).map((x) => ({ ...x, chan: id, at: x.at - i * DAY })),
      ev: {
        ...first.ev,
        id,
        ref: `${data.ADA}~x${i}`,
        title: soon ? "未来工作坊" : `往期分享 ${i}`,
        start: at,
        end: at + 7_200_000,
        place: i === 2 ? "海边书店" : "广场",
        host: i === 1 ? data.ME : data.ADA,
        tags: i === 3 ? ["读书"] : [],
      },
    });
  }
  return { ...w, chans };
}
const over = (w: Archive) => ({ useArchive: hookOf(cell(w)) });
const lines = (box: HTMLElement) => [...box.querySelectorAll(".ar-evp-li .ar-evp-t")].map((x) => x.textContent);
const cards = (box: HTMLElement) => [...box.querySelectorAll(".ar-evp-card .ar-evp-t")].map((x) => x.textContent);
const chips = (box: HTMLElement) =>
  [...box.querySelectorAll(".ar-evp .ar-tb-kinds button")].map((b) => [b.textContent, b.getAttribute("aria-pressed")]);

test("event rows are filtered by time and a search on title, place, host and tag, sorted four ways, and cut into pages", () => {
  const w = many(5);
  const rows = eventRows(cityRows(w, { here: { id: data.CITY.id, member: true }, me: data.ME }));
  expect(rows).toHaveLength(6);
  expect(whenCounts(rows, data.NOW)).toEqual({ all: 6, open: 1, past: 5 });
  const pick = (over: Partial<Parameters<typeof pickEvents>[1]>) =>
    pickEvents(rows, { when: "all", q: "", sort: "start", now: data.NOW, hostName: data.nameOf, ...over }).map((r) => r.ev.title);
  expect(pick({})).toEqual(["未来工作坊", "城邦夜谈：身份怎么带走", "往期分享 0", "往期分享 1", "往期分享 2", "往期分享 3"]);
  expect(pick({ sort: "first" })[0]).toBe("往期分享 3");
  expect(pick({ sort: "most" })[0]).toBe("城邦夜谈：身份怎么带走");
  expect(pick({ when: "open" })).toEqual(["未来工作坊"]);
  expect(pick({ q: "海边" })).toEqual(["往期分享 2"]);
  expect(pick({ q: "小明" })).toEqual(["往期分享 1"]);
  expect(pick({ q: "读书" })).toEqual(["往期分享 3"]);
  expect(pageOf(41, 0)).toEqual({ page: 0, pages: 2, from: 0, to: 30 });
  expect(pageOf(41, 1)).toEqual({ page: 1, pages: 2, from: 30, to: 41 });
  expect(pageOf(41, 9)).toEqual({ page: 1, pages: 2, from: 30, to: 41 });
  expect(pageOf(0, 3)).toEqual({ page: 0, pages: 1, from: 0, to: 0 });
  expect(pagerOf(0, 1)).toEqual([0]);
  expect(pagerOf(0, 4)).toEqual([0, 1, "after", 3]);
  expect(pagerOf(4, 10)).toEqual([0, "before", 3, 4, 5, "after", 9]);
  expect(pagerOf(9, 10)).toEqual([0, "before", 8, 9]);
});

test("on a wide screen 全部活动 lists every event with material as cards, filters by time, finds by a word, and as a table of rows that lead to each event", async () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
  const box = await page("events", {}, undefined, [], over(many(5)));
  expect(box.querySelector(".ar-evp .ar-sp-head h2")?.textContent).toBe("全部活动");
  expect(box.querySelector('.ar-nav a[aria-current="page"]')?.getAttribute("href")).toBe("/archive/events");
  expect(box.querySelector(".ar-evp .ar-tb-n")?.textContent).toBe("6 场");
  expect(chips(box)).toEqual([
    ["全部6", "true"],
    ["未结束1", "false"],
    ["已结束5", "false"],
  ]);
  expect(cards(box)).toEqual(["未来工作坊", "城邦夜谈：身份怎么带走", "往期分享 0", "往期分享 1", "往期分享 2", "往期分享 3"]);
  const first = box.querySelector(".ar-evp-card") as HTMLElement;
  expect(first.querySelector(".ar-evp-badge")).toBeNull();
  const card = box.querySelector(`.ar-evp-card[data-chan="${data.EVENT}"]`) as HTMLElement;
  expect([...card.querySelectorAll(".ar-evp-f")].map((x) => x.textContent)).toEqual(["11月16日 周一 19:30 (GMT+08:00)", "广场", "阿达"]);
  expect(card.querySelector(".ar-evp-f svg")?.getAttribute("class")).toContain("lucide-calendar-days");
  expect(box.querySelector(`.ar-evp-card[data-chan="${data.EVENT}"] .ar-evp-cover`)?.className).toBe("ar-evp-cover n4");
  expect(box.querySelector(`.ar-evp-card[data-chan="${data.EVENT}"] .ar-evp-more`)?.textContent).toBe("+3");
  expect(box.querySelector(".ar-rest")?.textContent).toBe("另有 1 场活动暂无资料");

  await act(async () => click(box, ".ar-evp .ar-tb-kinds button:nth-child(3)"));
  expect(cards(box)).toHaveLength(5);
  expect(cards(box)).not.toContain("未来工作坊");
  await act(async () => click(box, ".ar-evp .ar-tb-kinds button:first-child"));
  const find = async (text: string): Promise<void> => {
    await act(async () => type(box.querySelector(".ar-evp .ar-tb-find input") as HTMLInputElement, text));
    await settle();
  };
  await find("海边");
  expect(box.querySelector(".ar-evp .ar-tb-n")?.textContent).toBe("找到 1 场");
  expect(cards(box)).toEqual(["往期分享 2"]);
  await find("没有这场");
  expect(box.querySelector(".ar-evp .ar-none")?.textContent).toBe("没有找到「没有这场」");
  await find("");

  await act(async () => click(box, ".ar-evp .ar-tb-lay button:last-child"));
  expect([...box.querySelectorAll(".ar-evp-lh > span")].map((x) => x.textContent)).toEqual([
    "活动",
    "时间",
    "地点",
    "主办",
    "资料",
    "最近更新",
  ]);
  expect(lines(box)).toEqual(["未来工作坊", "城邦夜谈：身份怎么带走", "往期分享 0", "往期分享 1", "往期分享 2", "往期分享 3"]);
  const row = box.querySelector(`.ar-evp-li[data-chan="${data.EVENT}"]`) as HTMLElement;
  expect(row.getAttribute("href")).toBe(`/archive/c/${data.EVENT.slice(0, 10)}`);
  expect(row.querySelector(".ar-evp-when b")?.textContent).toBe("11月16日 周一");
  expect(row.querySelector(".ar-evp-when small")?.textContent).toBe("19:30 (GMT+08:00)");
  const cells = [...row.querySelectorAll(".ar-evp-c")].map((x) => x.textContent);
  expect(cells.slice(0, 2)).toEqual(["广场", "阿达"]);
  expect(cells).toHaveLength(3);
  expect(row.querySelector(".ar-evp-th")).not.toBeNull();
  expect([...row.querySelectorAll(".ar-evp-kinds > span")].map((x) => x.getAttribute("class"))).not.toHaveLength(0);
  expect(row.querySelector(".ar-evp-kinds svg")?.getAttribute("class")).toContain("lucide");
  expect(box.querySelector(".ar-evp-st.on")).toBeNull();
  expect(box.querySelector(".ar-evp-pager")).toBeNull();
});

test("many events are cut into pages of 30, with a range and a pager; a new time filter goes back to the first page", async () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
  const box = await page("events", {}, undefined, [], over(many(40)));
  expect(cards(box)).toHaveLength(30);
  expect(box.querySelector(".ar-evp-range")?.textContent).toBe("第 1–30 场，共 41 场");
  expect([...box.querySelectorAll(".ar-evp-pager button")].map((b) => b.textContent)).toEqual(["", "1", "2", ""]);
  expect(box.querySelector(".ar-evp-pager button:first-child")?.hasAttribute("disabled")).toBe(true);
  await act(async () => click(box, ".ar-evp-pager button:last-child"));
  expect(cards(box)).toHaveLength(11);
  expect(box.querySelector(".ar-evp-range")?.textContent).toBe("第 31–41 场，共 41 场");
  expect(box.querySelector('.ar-evp-pager [aria-current="page"]')?.textContent).toBe("2");
  await act(async () => click(box, ".ar-evp .ar-tb-kinds button:nth-child(3)"));
  expect(cards(box)).toHaveLength(30);
  expect(box.querySelector(".ar-evp-range")?.textContent).toBe("第 1–30 场，共 40 场");
  await act(async () => click(box, ".ar-evp .ar-tb-lay button:last-child"));
  expect(lines(box)).toHaveLength(30);
});

test("the side list shows the six latest events and the one open, then 查看全部; 全部活动 leads to them all", async () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
  const w = many(9);
  const old = idAt(7);
  const box = await page(`c/${old}`, {}, undefined, [], over(w));
  const side = box.querySelector(".ar-nav") as HTMLElement;
  const evs = [...side.querySelectorAll("a.ev")].map((a) => a.getAttribute("href"));
  expect(evs).toHaveLength(7);
  expect(evs.at(-1)).toBe(`/archive/c/7-${old.slice(0, 10)}`);
  expect(side.querySelector(`a.ev[href="/archive/c/7-${old.slice(0, 10)}"]`)?.getAttribute("aria-current")).toBe("page");
  expect(side.querySelector(".ar-nav-all")?.textContent).toBe("查看全部 10 场");
  expect(side.querySelector(".ar-nav-all")?.getAttribute("href")).toBe("/archive/events");
  expect(side.querySelector('a[href="/archive/events"]:not(.ar-nav-all)')?.textContent).toBe("全部活动10");
});

test("on a phone 全部活动 is a way in beside 专题 / 素材, and its page lists one row an event with its date, time and place", async () => {
  const home = await page("", {}, undefined, [], over(many(2)));
  expect(home.querySelector(".ar-sp-tools .ar-sp-evs")?.getAttribute("href")).toBe("/archive/events");
  await unmount();
  const box = await page("events", {}, undefined, [], over(many(2)));
  expect(lines(box)).toHaveLength(3);
  expect(box.querySelector(".ar-evp-lh")).toBeNull();
  expect(box.querySelector(`.ar-evp-li[data-chan="${data.EVENT}"] .ar-evp-sub`)?.textContent).toBe(
    "11月16日 周一 19:30 (GMT+08:00) · 广场",
  );
  expect(box.querySelector(".ar-evp-st.on")?.textContent).toBeUndefined();
});

test("offline, an event whose material was just added on the device is listed and leads to it", async () => {
  const CITY = "did:zu:city";
  const HOST = "did:zu:host";
  const ADA = "did:zu:ada";
  const COORD = "did:zu:coord";
  const device = start(archive, { me: ADA, residents: [HOST, ADA, COORD], now: data.NOW });
  device.office("coordinator", [COORD]);
  device.seed(HOST, {
    type: "ev/event",
    key: "e1",
    to: CITY,
    at: data.NOW - 100_000_000,
    body: { title: "开幕夜", start: data.NOW - 3_600_000, end: data.NOW + 3_600_000, place: "广场", about: "" },
  });
  device.seed(COORD, { type: "ev/review", key: `${HOST}~e1`, to: CITY, at: data.NOW - 99_000_000, body: { ok: true } });
  device.seed(HOST, {
    type: "ev/capability",
    key: `${HOST}~e1~archive`,
    to: CITY,
    at: data.NOW - 98_500_000,
    body: { event: `${HOST}~e1`, capability: "archive", enabled: true },
  });
  const api = device.model<ArchiveModel>("archive");
  device.online(true);
  await device.settle();
  device.online(false);
  const event = idOf(`${HOST}~e1`);
  await api.addItem(event, { kind: "text", title: "现场笔记", body: "开场很热闹" });
  const world = api.sources.archive.getSnapshot();
  const box = await page("events", {}, undefined, [], { useArchive: hookOf(cell(world)) });
  expect(lines(box)).toEqual(["开幕夜"]);
  expect(box.querySelector(".ar-evp-li")?.getAttribute("href")).toBe(`/archive/c/${event.slice(0, 10)}`);
  expect(box.querySelector(".ar-evp-st.on")?.textContent).toBe("进行中");
  const kinds = [...box.querySelectorAll(".ar-evp-foot .ar-evp-kinds > span")];
  expect(kinds).toHaveLength(1);
  expect(kinds[0]?.textContent).toMatch(/1$/);
});
