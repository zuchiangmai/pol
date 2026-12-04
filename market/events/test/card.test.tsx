// @vitest-environment happy-dom

import { CAPABILITIES_OFF, cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Ev, EvCity, EventsSnap } from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { EventsCard, nextEvents } = await import("../src/client/card.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOST = "did:zu:host";
const CITY = "did:zu:city";
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 4, 9);

const city: EvCity = { id: CITY, name: "本城", loaded: true, members: new Set([HOST]), member: true, reviewer: false };

function ev(key: string, title: string, start: number, over: Partial<Ev> = {}): Ev {
  const id = `${HOST}~${key}`;
  return {
    id,
    host: HOST,
    by: HOST,
    at: NOW - HOUR,
    title,
    about: "",
    place: "公共厨房",
    start,
    end: start + 2 * HOUR,
    tz: "UTC",
    scope: "public",
    polis: CITY,
    state: "",
    stateAt: 0,
    stateFrom: "",
    sequence: 0,
    updated: NOW - HOUR,
    agenda: [],
    steps: [],
    cover: "",
    coverType: "",
    image: "",
    srcHosts: [],
    tint: "teal",
    motif: "rings",
    crew: [],
    mods: [],
    guests: [],
    medal: "",
    frame: "stamp",
    going: new Map(),
    here: new Map(),
    seen: new Map(),
    badges: new Map(),
    review: "ok",
    why: "",
    reviewRec: "",
    reviewBy: "",
    reviewAt: 0,
    leads: [],
    lead: "",
    src: null,
    hosts: [HOST],
    hostLog: [{ at: Number.NEGATIVE_INFINITY, id, by: HOST, hosts: [HOST] }],
    plan: null,
    approve: false,
    checkin: "off",
    checkinCode: "",
    tags: [],
    people: new Map(),
    checked: new Map(),
    atStart: new Set(),
    removed: false,
    removedBy: "",
    removedRec: "",
    everListed: true,
    key,
    cap: null,
    pending: false,
    capabilities: CAPABILITIES_OFF,
    ...over,
  };
}

const worldOf = (events: readonly Ev[]): ReadonlyMap<string, Ev> => new Map(events.map((e) => [e.id, e]));

const snapOf = (events: readonly Ev[], over: Partial<EventsSnap> = {}): EventsSnap => ({
  loaded: true,
  me: HOST,
  world: worldOf(events),
  gone: new Set(),
  city,
  pref: {},
  reviewSeen: { since: 0, ids: {} },
  joinSeen: { since: 0, ids: {} },
  ...over,
});

let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

function draw(snap: EventsSnap, size: "small" | "medium" | "large" = "small"): HTMLElement {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() =>
    root?.render(
      <EventsCard {...standardKit()} size={size} useEvents={hookOf(cell(snap))} useClock={hookOf(cell(NOW))} t={domain("events")} />,
    ),
  );
  return box;
}

const text = (box: ParentNode, selector: string): string | undefined => box.querySelector(selector)?.textContent ?? undefined;

test("the card's events are the city's that are not over, the one starting first before the others, three at most", () => {
  const dinner = ev("dinner", "周五社区晚餐", NOW + 10 * HOUR);
  const night = ev("night", "开源硬件夜", NOW + 34 * HOUR);
  const walk = ev("walk", "城市徒步", NOW + 70 * HOUR);
  const talk = ev("talk", "夜谈", NOW + 90 * HOUR);
  const world = worldOf([
    talk,
    walk,
    night,
    dinner,
    ev("past", "昨天的", NOW - 30 * HOUR),
    ev("off", "取消的", NOW + HOUR, { state: "cancelled" }),
    ev("link", "只凭链接", NOW + HOUR, { scope: "link" }),
    ev("wait", "待审核", NOW + HOUR, { review: "wait" }),
    ev("else", "别的城", NOW + HOUR, { polis: "did:zu:other" }),
  ]);
  expect(nextEvents(world, city, NOW).map((e) => e.title)).toEqual(["周五社区晚餐", "开源硬件夜", "城市徒步"]);
  expect(nextEvents(world, null, NOW)).toEqual([]);
});

test("the small card says the next event: its day, its time, what it is and where, and leads to its page", () => {
  const box = draw(snapOf([ev("night", "开源硬件夜", NOW + 34 * HOUR), ev("dinner", "周五社区晚餐", NOW + 10 * HOUR)]));
  expect(box.querySelector(".dc")?.hasAttribute("data-tinted")).toBe(true);
  expect(text(box, ".dc-kicker")).toBe("今天");
  expect(text(box, ".dc-figure")).toBe("19:00");
  expect(text(box, ".dc-title")).toBe("周五社区晚餐");
  expect(text(box, ".dc-lead .dc-meta")).toBe("公共厨房");
  expect(box.querySelector(".dc-lead")?.getAttribute("href")).toMatch(/^\/events\/.+/);
  expect(box.querySelector(".dc-rows")).toBeNull();
});

test("an event under way says so in place of its day; tomorrow's says tomorrow", () => {
  const live = draw(snapOf([ev("dinner", "周五社区晚餐", NOW - HOUR)]));
  expect(text(live, ".dc-kicker")).toBe("进行中");
  act(() => root?.unmount());
  const tomorrow = draw(snapOf([ev("night", "开源硬件夜", NOW + 34 * HOUR)]));
  expect(text(tomorrow, ".dc-kicker")).toBe("明天");
});

test("a wider card stands its parts side by side and lists the events after the first, each leading to its own page", () => {
  const box = draw(
    snapOf([ev("dinner", "周五社区晚餐", NOW + 10 * HOUR), ev("night", "开源硬件夜", NOW + 34 * HOUR), ev("walk", "城市徒步", NOW - HOUR)]),
    "medium",
  );
  expect(box.querySelector(".dc")?.hasAttribute("data-split")).toBe(true);
  expect(text(box, ".dc-title")).toBe("城市徒步");
  expect([...box.querySelectorAll(".dc-row-title")].map((row) => row.textContent)).toEqual(["周五社区晚餐", "开源硬件夜"]);
  expect([...box.querySelectorAll(".dc-row .dc-meta")].map((row) => row.textContent)).toEqual(["今天 19:00", "明天 19:00"]);
  const links = [...box.querySelectorAll("a")].map((a) => a.getAttribute("href"));
  expect(new Set(links).size).toBe(3);
});

test("with no event coming the card says so and leads to the calendar; before the records are read it says nothing", () => {
  const none = draw(snapOf([]));
  expect(text(none, ".dc-title")).toBe("暂无即将举行的活动");
  expect(none.querySelector(".dc-lead")?.getAttribute("href")).toBe("/events");
  act(() => root?.unmount());
  const unread = draw(snapOf([], { loaded: false }));
  expect(unread.querySelector(".dc-title")).toBeNull();
  expect(unread.querySelector(".dc")).not.toBeNull();
});
