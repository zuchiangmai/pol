import type { HomeLayout } from "@pol/apps";
import { expect, test } from "vitest";
import {
  drawnSize,
  homeOf,
  MY_PAGE,
  pageOf,
  pagesFor,
  screensOf,
  withMyPage,
  withoutMyPage,
  withoutWidget,
  withWidget,
} from "../src/home.ts";
import type { WidgetOffer } from "../src/model.ts";

const offer = (id: string, more: Partial<WidgetOffer> = {}): WidgetOffer => ({
  id,
  app: id.split("/")[0] ?? "",
  name: id,
  order: 0,
  shape: "small",
  what: () => "",
  ...more,
});

const OFFERS = [
  offer("plaza/moments", { shape: "large", page: "share" }),
  offer("events/next", { shape: "large", page: "events", order: 1 }),
  offer("events/today", { page: "events" }),
  offer("roles/queue", { shape: "wide", page: "admin", for: ["coordinator"] }),
  offer("archive/new"),
];

const ids = (pages: ReturnType<typeof pagesFor>): string[] => pages.map((page) => `${page.id}:${page.widgets.map((w) => w.id).join(",")}`);
const RESIDENT = { resident: true, roles: new Set<string>() };
const COORDINATOR = { resident: true, roles: new Set(["coordinator"]) };

test("until the person edits it the home is its own pages, each with the widgets offered for it in their order", () => {
  expect(homeOf(undefined, OFFERS)).toEqual({
    pages: [
      { id: "events", widgets: ["events/today", "events/next"] },
      { id: "share", widgets: ["plaza/moments"] },
      { id: "city", widgets: [] },
      { id: "admin", widgets: ["roles/queue"] },
    ],
  });
  const stored: HomeLayout = { pages: [{ id: "city", widgets: [] }] };
  expect(homeOf(stored, OFFERS)).toBe(stored);
});

test("a person sees the home's own pages in order with a widget on them, 管理 only as a coordinator, and 我的一页 always", () => {
  const home = withMyPage(homeOf(undefined, OFFERS));
  expect(ids(pagesFor(home, OFFERS, RESIDENT, false))).toEqual(["events:events/today,events/next", "share:plaza/moments", "mine:"]);
  expect(ids(pagesFor(home, OFFERS, COORDINATOR, false))).toEqual([
    "events:events/today,events/next",
    "share:plaza/moments",
    "admin:roles/queue",
    "mine:",
  ]);
  expect(ids(pagesFor(home, OFFERS, undefined, true))).toEqual([
    "events:events/today,events/next",
    "share:plaza/moments",
    "city:",
    "mine:",
  ]);
});

test("a stored page this version does not know, a widget no app offers now, and one not for this person are left out; a page of the home's own it lacks stands while editing", () => {
  const home: HomeLayout = {
    pages: [
      { id: "later", widgets: ["archive/new"] },
      { id: "city", widgets: ["gone/widget", "roles/queue", "archive/new"] },
    ],
  };
  expect(ids(pagesFor(home, OFFERS, RESIDENT, false))).toEqual(["city:archive/new"]);
  expect(ids(pagesFor(home, OFFERS, COORDINATOR, false))).toEqual(["city:roles/queue,archive/new"]);
  expect(ids(pagesFor(home, OFFERS, RESIDENT, true))).toEqual(["events:", "share:", "city:archive/new"]);
});

test("a widget added goes last on its page and off every other; taking one off, and adding and taking off 我的一页, keep the rest", () => {
  const home = homeOf(undefined, OFFERS);
  const moved = withWidget(home, "city", "plaza/moments");
  expect(pageOf(moved, "plaza/moments")).toBe("city");
  expect(moved.pages.find((page) => page.id === "share")?.widgets).toEqual([]);
  expect(withWidget(moved, "city", "events/today").pages.find((page) => page.id === "city")?.widgets).toEqual([
    "plaza/moments",
    "events/today",
  ]);
  expect(withWidget({ pages: [] }, MY_PAGE, "archive/new")).toEqual({ pages: [{ id: MY_PAGE, widgets: ["archive/new"] }] });
  expect(pageOf(withoutWidget(home, "events/next"), "events/next")).toBeUndefined();
  const mine = withMyPage(home);
  expect(withMyPage(mine)).toBe(mine);
  expect(mine.pages.at(-1)).toEqual({ id: MY_PAGE, widgets: [] });
  expect(withoutMyPage(withWidget(mine, MY_PAGE, "archive/new"))).toEqual({
    pages: home.pages.map((page) => ({ ...page, widgets: page.widgets.filter((id) => id !== "archive/new") })),
  });
});

test("a page's widgets go on over as many screens as their cells need, and a page with none has one screen; wide and row are drawn at the medium size", () => {
  const pages = [
    { id: "city", widgets: [offer("a", { shape: "large" }), offer("b", { shape: "large" }), offer("c")] },
    { id: MY_PAGE, widgets: [] },
  ];
  const cells = (widget: WidgetOffer): number => (widget.shape === "large" ? 16 : 4);
  expect(screensOf(pages, 24, cells).map((screen) => `${screen.key}=${screen.widgets.map((w) => w.id).join(",")}`)).toEqual([
    "city:0=a",
    "city:1=b,c",
    "mine:0=",
  ]);
  expect((["small", "medium", "large", "wide", "row"] as const).map(drawnSize)).toEqual(["small", "medium", "large", "medium", "medium"]);
});
