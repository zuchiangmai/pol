// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import {
  DEFAULT_CONFIG,
  type Plaza,
  type PlazaEvent,
  type ShowcaseEvent,
  type ShowcaseMaterial,
  type ShowcasePhoto,
} from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { PlazaCard, PlazaFlash, cardItems, flashItems, momentSlides } = await import("../src/client/card.tsx");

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
  photos: [{ id: `p-${base.id}`, cid: `bafkrei${base.id.length}`, mime: "image/webp", url: "", w: 1200, h: 800, real: true }],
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

const MARK = { icon: "p-theatre", ground: "p-theatre" };

function draw(plaza: Plaza, size: "small" | "medium" | "large" = "large", widget: typeof PlazaCard = PlazaCard): HTMLElement {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  const kit = standardKit({ useFile: (cid: string) => (cid && cid !== "none" ? `blob:${cid}` : undefined) });
  const Widget = widget;
  const name = widget === PlazaFlash ? "活动的瞬间" : "时刻";
  act(() =>
    root?.render(
      <Widget {...kit} size={size} mark={MARK} name={name} usePlaza={hookOf(cell(plaza))} useNow={hookOf(cell(NOW))} t={domain("plaza")} />,
    ),
  );
  return box;
}

const text = (box: ParentNode, selector: string): string | undefined => box.querySelector(selector)?.textContent ?? undefined;
const texts = (box: ParentNode, selector: string): string[] => [...box.querySelectorAll(selector)].map((el) => el.textContent ?? "");

const photo = (id: string, over: Partial<ShowcasePhoto> = {}): ShowcasePhoto => ({
  id,
  cid: `bafkrei${id}`,
  mime: "image/webp",
  url: "",
  w: 1200,
  h: 800,
  real: true,
  ...over,
});

const note = (id: string, title: string, who?: string): ShowcaseMaterial => ({
  id,
  kind: "note",
  title,
  meta: "",
  href: "",
  ...(who ? { who } : {}),
});

const dinner = event("dinner", "周五社区晚餐", NOW - HOUR);
const night = event("night", "开源硬件夜", NOW + 34 * HOUR);
const walk = event("walk", "城市徒步", NOW + 70 * HOUR);
const talk = event("talk", "夜谈", NOW + 90 * HOUR);
const feast = event("feast", "丰收宴", NOW - 30 * HOUR);
const opening = event("opening", "开城", NOW - 72 * HOUR, { place: "" });

test("the card's fallback says the events the showcase leads with, the pinned one first, then the events coming; each once, three at most", () => {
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

test("时刻 slides the showcase's events that have a picture, those it leads with and the pinned one first; six at most", () => {
  const bare = shown(event("bare", "只有录音", NOW - 2 * HOUR), {
    photos: [],
    materials: [{ id: "a1", kind: "audio", title: "录音", meta: "12:00", href: "" }],
  });
  const slides = momentSlides([shown(feast), bare, shown(dinner, { pinned: true, pinOrder: 1 }), shown(opening)], DEFAULT_CONFIG, NOW);
  expect(slides.map((e) => e.title)).toEqual(["周五社区晚餐", "丰收宴", "开城"]);
  expect(momentSlides([shown(feast, { shown: false })], DEFAULT_CONFIG, NOW)).toEqual([]);
  const many = Array.from({ length: 9 }, (_, i) => shown(event(`e${i}`, `活动${i}`, NOW - (i + 1) * 24 * HOUR)));
  expect(momentSlides(many, DEFAULT_CONFIG, NOW)).toHaveLength(6);
});

test("时刻 draws one slide per event over its photo, with the date, the title, the place and what the plaza holds of it", () => {
  const box = draw(
    plazaOf({
      events: [
        shown(dinner, { pinned: true, pinOrder: 1, realPhotos: 42, recordings: 3 }),
        shown(feast, { realPhotos: 1 }),
        shown(opening, { organizer: "城市协调员", realPhotos: 0 }),
      ],
      coming: [night],
    }),
  );
  expect(box.querySelector(".pz-w-mo .dc-head[data-light] .dc-head-title")?.textContent).toBe("时刻");
  expect(box.querySelector(".pz-w-mo .dc-head-name")?.getAttribute("href")).toBe("/plaza");
  expect([...box.querySelectorAll(".pz-w-mo-slide")].map((a) => a.getAttribute("href"))).toEqual([dinner.href, feast.href, opening.href]);
  expect(box.querySelector(".pz-w-mo-slide .pz-w-mo-pic")?.getAttribute("src")).toMatch(/^blob:bafkrei/);
  expect(texts(box, ".pz-w-mo-title")).toEqual(["周五社区晚餐", "丰收宴", "开城"]);
  expect(texts(box, ".pz-w-mo-line")).toEqual(["公共厨房", "公共厨房", "城市协调员"]);
  expect(text(box, ".pz-w-mo-date")).toContain("2026");
  expect(texts(box, ".pz-w-mo-count")).toEqual(["42 张实拍 · 3 段录音", "1 张实拍"]);
  expect(box.querySelectorAll(".pz-w-mo-dot")).toHaveLength(3);
  expect(box.querySelectorAll(".pz-w-mo-dot[data-on]")).toHaveLength(1);
  expect(box.querySelector(".pz-w-mo-dot")?.hasAttribute("data-on")).toBe(true);
  expect(box.querySelector(".dc-lead")).toBeNull();
});

test("时刻's dots follow the slide scrolled to, and its next button scrolls to the slide after, back to the first after the last", () => {
  const box = draw(plazaOf({ events: [shown(dinner), shown(feast), shown(opening)] }));
  const track = box.querySelector<HTMLElement>(".pz-w-mo-track");
  if (!track) throw new Error("no track");
  Object.defineProperty(track, "clientWidth", { configurable: true, value: 500 });
  const went: number[] = [];
  track.scrollTo = ((to: ScrollToOptions) => went.push(to.left ?? -1)) as typeof track.scrollTo;
  const dots = (): boolean[] => [...box.querySelectorAll(".pz-w-mo-dot")].map((d) => d.hasAttribute("data-on"));

  act(() => box.querySelector<HTMLButtonElement>(".pz-w-mo-next")?.click());
  expect(went).toEqual([500]);

  act(() => {
    track.scrollLeft = 1000;
    track.dispatchEvent(new Event("scroll"));
  });
  expect(dots()).toEqual([false, false, true]);
  act(() => box.querySelector<HTMLButtonElement>(".pz-w-mo-next")?.click());
  expect(went).toEqual([500, 0]);
});

test("one slide has no dots or next button; with no picture 时刻 says the events coming under its head, else that nothing shows", () => {
  const one = draw(plazaOf({ events: [shown(dinner)] }));
  expect(one.querySelectorAll(".pz-w-mo-slide")).toHaveLength(1);
  expect(one.querySelector(".pz-w-mo-dots")).toBeNull();
  expect(one.querySelector(".pz-w-mo-next")).toBeNull();
  act(() => root?.unmount());

  const coming = draw(plazaOf({ coming: [night, walk] }));
  expect(coming.querySelector(".pz-w-mo")).toBeNull();
  expect(text(coming, ".dc-head-title")).toBe("时刻");
  expect(text(coming, ".dc-title")).toBe("开源硬件夜");
  expect(coming.querySelector(".dc-cover")).toBeNull();
  expect(texts(coming, ".dc-row-title")).toEqual(["城市徒步"]);
  expect(text(coming, ".dc-row .dc-meta")).toBeTruthy();
  act(() => root?.unmount());

  const small = draw(plazaOf({ coming: [night, walk] }), "small");
  expect(small.querySelector(".dc-rows")).toBeNull();
  act(() => root?.unmount());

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

test("活动的瞬间 takes the photos taken at the events that have begun, newest first, with a note left there between them", () => {
  const items = flashItems(
    [
      shown(feast, {
        photos: [photo("f1", { who: "小满" }), photo("fcover", { real: false }), photo("f2"), photo("f3")],
        materials: [note("n0", "  "), note("n1", "原来睡眠比补剂重要得多", "阿北"), note("n2", "第二条")],
      }),
      shown(dinner, { photos: [photo("d1", { who: "Jo" })] }),
      shown(night, { photos: [photo("future")] }),
      shown(opening, { shown: false, photos: [photo("hidden")] }),
    ],
    NOW,
  );
  expect(items.map((item) => (item.kind === "photo" ? item.photo.id : item.text))).toEqual(["d1", "f1", "原来睡眠比补剂重要得多", "f2"]);
  expect(items.map((item) => item.who)).toEqual(["Jo", "小满", "阿北", ""]);
  expect(items.map((item) => item.event.href)).toEqual([dinner.href, feast.href, feast.href, feast.href]);
  const many = Array.from({ length: 9 }, (_, i) =>
    shown(event(`e${i}`, `活动${i}`, NOW - (i + 1) * HOUR), { photos: [photo(`a${i}`), photo(`b${i}`)] }),
  );
  expect(flashItems(many, NOW)).toHaveLength(12);
  expect(flashItems([], NOW)).toEqual([]);
});

test("活动的瞬间 draws its head, then each photo or note with who shared it and at which event, each leading to the event", () => {
  const box = draw(
    plazaOf({
      events: [
        shown(feast, {
          photos: [photo("f1", { who: "小满" })],
          materials: [note("n1", "原来睡眠比补剂重要得多", "阿北")],
        }),
        shown(dinner, { title: "", photos: [photo("d1")] }),
      ],
    }),
    "medium",
    PlazaFlash,
  );
  expect(text(box, ".pz-w-fl .dc-head-title")).toBe("活动的瞬间");
  expect([...box.querySelectorAll(".pz-w-fl-item")].map((a) => a.getAttribute("href"))).toEqual([dinner.href, feast.href, feast.href]);
  expect([...box.querySelectorAll(".pz-w-fl-pic img")].map((img) => img.getAttribute("src"))).toEqual(["blob:bafkreid1", "blob:bafkreif1"]);
  expect(texts(box, ".pz-w-fl-note")).toEqual(["「原来睡眠比补剂重要得多」"]);
  expect(texts(box, ".pz-w-fl-who")).toEqual(["未命名活动", "小满 · 丰收宴", "阿北 · 丰收宴"]);
});

test("活动的瞬间 with nothing to show says so under its head; before the plaza is read it says nothing", () => {
  const none = draw(plazaOf({ events: [shown(night)] }), "medium", PlazaFlash);
  expect(text(none, ".dc-head-title")).toBe("活动的瞬间");
  expect(text(none, ".dc-title")).toBe("活动还没有照片");
  expect(none.querySelector(".dc-lead")?.getAttribute("href")).toBe("/plaza");
  act(() => root?.unmount());

  const unread = draw(plazaOf({ loaded: false }), "medium", PlazaFlash);
  expect(unread.querySelector(".dc-title")).toBeNull();
});
