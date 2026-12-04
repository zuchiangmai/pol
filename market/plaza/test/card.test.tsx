// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { DEFAULT_CONFIG, type Plaza, type PlazaEvent, type ShowcaseEvent } from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { PlazaCard, cardItems } = await import("../src/client/card.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOST = "did:zu:host";
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 4, 9);

const event = (key: string, title: string, start: number, over: Partial<PlazaEvent> = {}): PlazaEvent => ({
  id: `${HOST}~${key}`,
  title,
  start,
  end: start + 2 * HOUR,
  tz: "UTC",
  place: "公共厨房",
  state: "",
  seriesKey: `title:${title}`,
  href: `/events/${HOST}~${key}`,
  ...over,
});

const shown = (base: PlazaEvent, over: Partial<ShowcaseEvent> = {}): ShowcaseEvent => ({
  ...base,
  photos: [{ id: `p-${base.id}`, cid: `bafkrei${base.id.length}`, mime: "image/webp", url: "", w: 1200, h: 800 }],
  realPhotos: 1,
  count: 1,
  people: 8,
  pinned: false,
  pinOrder: 0,
  explicit: "auto",
  shown: true,
  ...over,
});

const plazaOf = (over: Partial<Plaza> = {}): Plaza => ({
  loaded: true,
  city: { id: "did:zu:city", name: "ZuChiangMai", count: 3, eventsTotal: 1, worksTotal: 1 },
  config: DEFAULT_CONFIG,
  coming: [],
  events: [],
  residents: [],
  mine: false,
  hidden: [],
  ...over,
});

let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

function draw(plaza: Plaza, size: "small" | "medium" | "large" = "medium"): HTMLElement {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  const kit = standardKit({ useFile: (cid: string) => (cid && cid !== "none" ? `blob:${cid}` : undefined) });
  act(() => root?.render(<PlazaCard {...kit} size={size} usePlaza={hookOf(cell(plaza))} useNow={hookOf(cell(NOW))} t={domain("plaza")} />));
  return box;
}

const text = (box: ParentNode, selector: string): string | undefined => box.querySelector(selector)?.textContent ?? undefined;

const dinner = event("dinner", "周五社区晚餐", NOW - HOUR);
const night = event("night", "开源硬件夜", NOW + 34 * HOUR);
const walk = event("walk", "城市徒步", NOW + 70 * HOUR);
const talk = event("talk", "夜谈", NOW + 90 * HOUR);
const feast = event("feast", "丰收宴", NOW - 30 * HOUR);

test("the card says the events the showcase leads with, the pinned one first, then the events coming; each once, three at most", () => {
  const events = [shown(night), shown(feast), shown(dinner, { pinned: true, pinOrder: 1 })];
  const items = cardItems(events, DEFAULT_CONFIG, [night, walk, talk], NOW);
  expect(items.map((item) => item.event.title)).toEqual(["周五社区晚餐", "丰收宴", "开源硬件夜"]);
  expect(items.map((item) => item.photo !== undefined)).toEqual([true, true, false]);
  expect(cardItems([shown(dinner)], DEFAULT_CONFIG, [dinner, walk], NOW).map((item) => item.event.title)).toEqual([
    "周五社区晚餐",
    "城市徒步",
  ]);
  expect(cardItems([], DEFAULT_CONFIG, [walk], NOW).map((item) => item.event.title)).toEqual(["城市徒步"]);
  expect(cardItems([], DEFAULT_CONFIG, [], NOW)).toEqual([]);
});

test("the medium card leads with the showcase's first event and its picture beside the events after it", () => {
  const box = draw(plazaOf({ events: [shown(dinner, { pinned: true, pinOrder: 1 })], coming: [night, walk] }));
  expect(box.querySelector(".dc")?.hasAttribute("data-split")).toBe(true);
  expect(box.querySelector(".dc")?.hasAttribute("data-tinted")).toBe(false);
  expect(box.querySelector(".dc-cover")?.getAttribute("src")).toMatch(/^blob:bafkrei/);
  expect(text(box, ".dc-kicker")).toBe("进行中");
  expect(text(box, ".dc-title")).toBe("周五社区晚餐");
  expect(text(box, ".dc-lead .dc-meta")).toContain("公共厨房");
  expect(box.querySelector(".dc-lead")?.getAttribute("href")).toBe(dinner.href);
  expect([...box.querySelectorAll(".dc-row-title")].map((row) => row.textContent)).toEqual(["开源硬件夜", "城市徒步"]);
  expect([...box.querySelectorAll(".dc-row")].map((row) => row.getAttribute("href"))).toEqual([night.href, walk.href]);
  expect(text(box, ".dc-row .dc-meta")).toContain("明天");
});

test("the small card says the first event alone; with nothing in the showcase it says the event coming, with no picture", () => {
  const small = draw(plazaOf({ events: [shown(dinner)], coming: [night] }), "small");
  expect(text(small, ".dc-title")).toBe("周五社区晚餐");
  expect(small.querySelector(".dc-rows")).toBeNull();
  expect(small.querySelector(".dc")?.hasAttribute("data-split")).toBe(false);
  act(() => root?.unmount());

  const coming = draw(plazaOf({ coming: [night] }), "small");
  expect(text(coming, ".dc-title")).toBe("开源硬件夜");
  expect(coming.querySelector(".dc-cover")).toBeNull();
  expect(coming.querySelector(".dc-kicker")).toBeNull();
});

test("an event with no title is called untitled; with nothing to say the card says so and leads to the plaza", () => {
  const untitled = draw(plazaOf({ coming: [event("x", "", NOW + HOUR)] }), "small");
  expect(text(untitled, ".dc-title")).toBe("未命名活动");
  act(() => root?.unmount());

  const none = draw(plazaOf());
  expect(text(none, ".dc-title")).toBe("暂无呈现的活动");
  expect(none.querySelector(".dc-lead")?.getAttribute("href")).toBe("/plaza");
  act(() => root?.unmount());

  const unread = draw(plazaOf({ loaded: false }));
  expect(unread.querySelector(".dc-title")).toBeNull();
});
