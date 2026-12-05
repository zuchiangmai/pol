import type { HomeLayout } from "@pol/apps";
import { expect, test } from "vitest";
import {
  drawnSize,
  fitsOn,
  homeOf,
  MY_PAGE,
  mineNumber,
  newPageId,
  pageOf,
  pageRowsFor,
  pagesFor,
  roomFor,
  screensOf,
  shapesOf,
  spotOf,
  withChoice,
  withHidden,
  withOrder,
  withoutPage,
  withoutWidget,
  withPage,
  withPageOrder,
  withSize,
  withWidget,
  withWidgetAt,
} from "../src/home.ts";
import type { WidgetOffer, WidgetShape } from "../src/model.ts";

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

const WIDE: Readonly<Record<WidgetShape, readonly [number, number]>> = {
  small: [1, 1],
  medium: [2, 1],
  large: [2, 2],
  wide: [3, 1],
  row: [4, 1],
};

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

test("a person sees the pages in the order they left them, 管理 only as a coordinator, and a page they added always", () => {
  const own = homeOf(undefined, OFFERS);
  const home = withPage(withPage(own, MY_PAGE), "mine-2");
  expect(ids(pagesFor(home, OFFERS, RESIDENT, false))).toEqual([
    "events:events/today,events/next",
    "share:plaza/moments",
    "mine:",
    "mine-2:",
  ]);
  expect(ids(pagesFor(home, OFFERS, COORDINATOR, false))).toEqual([
    "events:events/today,events/next",
    "share:plaza/moments",
    "admin:roles/queue",
    "mine:",
    "mine-2:",
  ]);
  expect(ids(pagesFor(home, OFFERS, undefined, true))).toEqual([
    "events:events/today,events/next",
    "share:plaza/moments",
    "city:",
    "mine:",
    "mine-2:",
  ]);
  const moved: HomeLayout = { pages: [own.pages[1], own.pages[0]].flatMap((page) => page ?? []) };
  expect(ids(pagesFor(moved, OFFERS, RESIDENT, false))).toEqual(["share:plaza/moments", "events:events/today,events/next"]);
});

test("a page hidden is not seen, edited or not, but keeps its place and its widgets through every change; 编辑页面 lists it with the others", () => {
  const home: HomeLayout = {
    pages: [
      { id: "events", widgets: ["events/next"] },
      { id: "share", widgets: ["plaza/moments"], sizes: { "plaza/moments": "wide" } },
      { id: "city", widgets: [] },
      { id: "admin", widgets: ["roles/queue"] },
    ],
  };
  const hid = withHidden(home, "share", true);
  expect(hid.pages[1]).toEqual({ id: "share", widgets: ["plaza/moments"], sizes: { "plaza/moments": "wide" }, hidden: true });
  expect(ids(pagesFor(hid, OFFERS, RESIDENT, false))).toEqual(["events:events/next"]);
  expect(ids(pagesFor(hid, OFFERS, RESIDENT, true))).toEqual(["events:events/next", "city:"]);
  expect(pageRowsFor(hid, OFFERS, RESIDENT)).toEqual([
    { id: "events", widgets: 1, hidden: false },
    { id: "share", widgets: 1, hidden: true },
    { id: "city", widgets: 0, hidden: false },
  ]);
  expect(pageRowsFor(hid, OFFERS, COORDINATOR).map((row) => row.id)).toEqual(["events", "share", "city", "admin"]);

  const changed = withSize(
    withOrder(withWidget(withoutWidget(hid, "events/next"), "share", "archive/new"), "share", ["archive/new"]),
    "plaza/moments",
    "large",
  );
  expect(changed.pages[1]?.hidden).toBe(true);
  expect(withHidden(hid, "share", false)).toEqual(home);
});

test("pages are put in the order 编辑页面 leaves them, and one this person does not see keeps its own place", () => {
  const home: HomeLayout = {
    pages: [
      { id: "events", widgets: [] },
      { id: "admin", widgets: [] },
      { id: "share", widgets: [], hidden: true },
      { id: "city", widgets: [] },
    ],
  };
  expect(withPageOrder(home, ["city", "events", "share"]).pages.map((page) => page.id)).toEqual(["city", "admin", "events", "share"]);
  expect(withPageOrder(home, ["city", "events", "share"]).pages[3]).toEqual({ id: "share", widgets: [], hidden: true });
  expect(withPageOrder(home, ["nowhere"])).toEqual(home);
});

test("a stored page this version does not know, one twice, a widget no app offers now, and one not for this person are left out; a page taken off stays off", () => {
  const home: HomeLayout = {
    pages: [
      { id: "later", widgets: ["archive/new"] },
      { id: "mine-0", widgets: ["archive/new"] },
      { id: "city", widgets: ["gone/widget", "roles/queue", "archive/new"] },
      { id: "city", widgets: ["plaza/moments"] },
    ],
  };
  expect(ids(pagesFor(home, OFFERS, RESIDENT, false))).toEqual(["city:archive/new"]);
  expect(ids(pagesFor(home, OFFERS, COORDINATOR, false))).toEqual(["city:roles/queue,archive/new"]);
  expect(ids(pagesFor(home, OFFERS, RESIDENT, true))).toEqual(["city:archive/new"]);
});

test("a widget stands at the size the person chose when it may take that shape, and at its own otherwise", () => {
  const offers = [offer("plaza/moments", { shape: "large", shapes: ["wide"] }), offer("events/today", { shape: "small" })];
  const home: HomeLayout = {
    pages: [{ id: "share", widgets: ["plaza/moments", "events/today"], sizes: { "plaza/moments": "wide", "events/today": "row" } }],
  };
  const [moments, today] = pagesFor(home, offers, RESIDENT, false)[0]?.widgets ?? [];
  expect(moments).toMatchObject({ shape: "wide", shapes: ["large", "wide"] });
  expect(today?.shape).toBe("small");
  const odd: HomeLayout = { pages: [{ id: "share", widgets: ["plaza/moments"], sizes: { "plaza/moments": "row" } }] };
  expect(pagesFor(odd, offers, RESIDENT, false)[0]?.widgets[0]?.shape).toBe("large");
  expect(shapesOf({ shape: "row", shapes: ["small", "row", "medium"], what: () => "" })).toEqual(["small", "medium", "row"]);
});

test("a widget added goes last on its page and off every other, at its size; taking one off takes its size off too", () => {
  const home = withSize(homeOf(undefined, OFFERS), "plaza/moments", "wide");
  const moved = withWidget(home, "city", "plaza/moments");
  expect(pageOf(moved, "plaza/moments")).toBe("city");
  expect(moved.pages.find((page) => page.id === "share")).toEqual({ id: "share", widgets: [] });
  expect(moved.pages.find((page) => page.id === "city")).toEqual({
    id: "city",
    widgets: ["plaza/moments"],
    sizes: { "plaza/moments": "wide" },
  });
  expect(withWidget(moved, "city", "events/today").pages.find((page) => page.id === "city")?.widgets).toEqual([
    "plaza/moments",
    "events/today",
  ]);
  expect(withWidget({ pages: [] }, MY_PAGE, "archive/new")).toEqual({ pages: [{ id: MY_PAGE, widgets: ["archive/new"] }] });
  const gone = withoutWidget(moved, "plaza/moments");
  expect(pageOf(gone, "plaza/moments")).toBeUndefined();
  expect(gone.pages.find((page) => page.id === "city")).toEqual({ id: "city", widgets: [] });
});

test("what the person chose a widget shows stands on its page, goes with it to another, off with it, and back with it", () => {
  const home: HomeLayout = {
    pages: [
      { id: "city", widgets: ["a/1", "a/2"], sizes: { "a/2": "wide" } },
      { id: "share", widgets: [] },
    ],
  };
  const chosen = withChoice(home, "a/2", "topic-1");
  expect(chosen.pages[0]).toEqual({ id: "city", widgets: ["a/1", "a/2"], sizes: { "a/2": "wide" }, choices: { "a/2": "topic-1" } });
  expect(withChoice(chosen, "a/2", "all").pages[0]?.choices).toEqual({ "a/2": "all" });
  expect(withChoice(home, "b/9", "all")).toEqual(home);
  expect(pagesFor(chosen, [offer("a/1"), offer("a/2", { shapes: ["wide"] })], RESIDENT, false)[0]?.widgets.map((w) => w.choice)).toEqual([
    undefined,
    "topic-1",
  ]);

  const moved = withWidget(chosen, "share", "a/2");
  expect(moved.pages).toEqual([
    { id: "city", widgets: ["a/1"] },
    { id: "share", widgets: ["a/2"], sizes: { "a/2": "wide" }, choices: { "a/2": "topic-1" } },
  ]);
  expect(withOrder(moved, "share", ["a/2"])).toEqual(moved);
  expect(withSize(moved, "a/2", "row").pages[1]?.choices).toEqual({ "a/2": "topic-1" });

  const spot = spotOf(chosen, "a/2");
  expect(spot).toEqual({ page: "city", at: 1, size: "wide", choice: "topic-1" });
  const gone = withoutWidget(chosen, "a/2");
  expect(gone.pages[0]).toEqual({ id: "city", widgets: ["a/1"] });
  if (spot) expect(withWidgetAt(gone, "a/2", spot)).toEqual(chosen);
});

test("a widget taken off goes back to where it stood at the size it had, last when its page has fewer now, and with its page when that was taken off too", () => {
  const home: HomeLayout = {
    pages: [
      { id: "city", widgets: ["a/1", "a/2", "a/3"], sizes: { "a/2": "wide" } },
      { id: "share", widgets: [] },
    ],
  };
  const spot = spotOf(home, "a/2");
  expect(spot).toEqual({ page: "city", at: 1, size: "wide" });
  expect(spotOf(home, "a/1")).toEqual({ page: "city", at: 0 });
  expect(spotOf(home, "b/9")).toBeUndefined();
  if (!spot) return;
  const gone = withoutWidget(home, "a/2");
  expect(withWidgetAt(gone, "a/2", spot)).toEqual(home);
  expect(withWidgetAt(withWidget(gone, "share", "a/2"), "a/2", spot)).toEqual(home);
  expect(withWidgetAt(withoutWidget(gone, "a/3"), "a/2", { ...spot, at: 5 }).pages[0]).toEqual({
    id: "city",
    widgets: ["a/1", "a/2"],
    sizes: { "a/2": "wide" },
  });
  expect(withWidgetAt(withoutPage(gone, "city"), "a/2", spot)).toEqual({
    pages: [
      { id: "share", widgets: [] },
      { id: "city", widgets: ["a/2"], sizes: { "a/2": "wide" } },
    ],
  });
});

test("dragged widgets take the places of those they passed, and one this person does not see keeps its own", () => {
  const home: HomeLayout = { pages: [{ id: "city", widgets: ["a/1", "hidden/2", "a/3", "a/4"], sizes: { "a/3": "wide" } }] };
  expect(withOrder(home, "city", ["a/4", "a/1", "a/3"])).toEqual({
    pages: [{ id: "city", widgets: ["a/4", "hidden/2", "a/1", "a/3"], sizes: { "a/3": "wide" } }],
  });
  expect(withOrder(home, "share", ["a/4"])).toEqual(home);
  expect(withOrder(home, "city", ["a/4", "elsewhere/9"]).pages[0]?.widgets).toEqual(["a/1", "hidden/2", "a/3", "a/4"]);
});

test("pages are added as 我的一页, then mine-2 and on, filling a gap; any page is taken off with its widgets", () => {
  const home = homeOf(undefined, OFFERS);
  expect(newPageId(home)).toBe(MY_PAGE);
  const one = withPage(home, newPageId(home));
  expect(withPage(one, MY_PAGE)).toBe(one);
  const two = withPage(one, newPageId(one));
  expect(two.pages.map((page) => page.id).slice(-2)).toEqual([MY_PAGE, "mine-2"]);
  expect(newPageId(withoutPage(two, MY_PAGE))).toBe(MY_PAGE);
  expect(withoutPage(two, "events").pages.map((page) => page.id)).toEqual(["share", "city", "admin", MY_PAGE, "mine-2"]);
  expect([MY_PAGE, "mine-2", "mine-10", "mine-0", "events", "mine-x"].map(mineNumber)).toEqual([1, 2, 10, undefined, undefined, undefined]);
});

test("a page is one screen: a widget added goes on the page shown when it has room, else on the first page that has, else on none", () => {
  const grid = { columns: 4, rows: 3, dense: true, spans: (shape: WidgetShape): readonly [number, number] => WIDE[shape] };
  const big = offer("a/big", { shape: "large" });
  const full = { id: "events", widgets: [big, offer("a/big2", { shape: "large" }), offer("a/row", { shape: "row" })] };
  const roomy = { id: "share", widgets: [offer("a/s1")] };
  const tight = {
    id: "city",
    widgets: [offer("a/w1", { shape: "wide" }), offer("a/w2", { shape: "wide" }), offer("a/w3", { shape: "wide" })],
  };
  expect(fitsOn(full.widgets, grid)).toBe(true);
  expect(fitsOn([...full.widgets, offer("a/s9")], grid)).toBe(false);
  expect(fitsOn([], grid)).toBe(true);

  const today = offer("a/today");
  expect(roomFor([full, roomy], "share", today, grid)).toBe("share");
  expect(roomFor([full, tight, roomy], "events", today, grid)).toBe("city");
  expect(roomFor([full, roomy], "events", offer("a/row2", { shape: "row" }), grid)).toBe("share");
  expect(roomFor([full], "events", today, grid)).toBeUndefined();
  expect(roomFor([full], "events", big, grid)).toBe("events");
  expect(roomFor([full], "mine", today, grid)).toBe("mine");
});

test("a page's widgets go on over as many screens as the grid needs to place them, and a page with none has one screen; wide and row are drawn at the medium size", () => {
  const keys = (screens: ReturnType<typeof screensOf>): string[] =>
    screens.map((screen) => `${screen.key}=${screen.widgets.map((w) => w.id).join(",")}`);
  const phone = {
    columns: 4,
    rows: 6,
    dense: false,
    spans: (shape: WidgetShape): readonly [number, number] => (shape === "large" ? [4, 4] : shape === "small" ? [2, 2] : [4, 2]),
  };
  const pages = [
    { id: "city", widgets: [offer("a", { shape: "large" }), offer("b", { shape: "large" }), offer("c")] },
    { id: MY_PAGE, widgets: [] },
  ];
  expect(keys(screensOf(pages, phone))).toEqual(["city:0=a", "city:1=b,c", "mine:0="]);
  const smalls = [{ id: "city", widgets: [offer("s1"), offer("m", { shape: "medium" }), offer("s2"), offer("s3"), offer("s4")] }];
  expect(keys(screensOf(smalls, phone))).toEqual(["city:0=s1,m,s2,s3", "city:1=s4"]);
  const computer = {
    columns: 4,
    rows: 3,
    dense: true,
    spans: (shape: WidgetShape): readonly [number, number] => WIDE[shape],
  };
  const shelf = [
    {
      id: "events",
      widgets: [
        offer("pass"),
        offer("hero", { shape: "large" }),
        offer("flash", { shape: "wide" }),
        offer("next", { shape: "large" }),
        offer("tail"),
      ],
    },
  ];
  expect(keys(screensOf(shelf, computer))).toEqual(["events:0=pass,hero,flash", "events:1=next,tail"]);
  expect(keys(screensOf([...shelf, { id: MY_PAGE, widgets: [] }], computer, true))).toEqual([
    "events:0=pass,hero,flash,next,tail",
    "mine:0=",
  ]);
  expect((["small", "medium", "large", "wide", "row"] as const).map(drawnSize)).toEqual(["small", "medium", "large", "medium", "medium"]);
});

test("the home's own 活动 and 分享 pages each fill one computer screen, as the canvas draws them", () => {
  const canvas = [
    offer("events/featured", { shape: "large", page: "events" }),
    offer("events/next", { shape: "large", page: "events", order: 1 }),
    offer("plaza/flash", { shape: "wide", page: "events", order: 1 }),
    offer("passport/pass", { page: "events", order: 30 }),
    offer("plaza/moments", { shape: "large", page: "share" }),
    offer("garden/pages", { shape: "large", page: "share", order: 10 }),
    offer("archive/latest", { shape: "row", page: "share", order: 20 }),
    offer("vault/records", { order: 30 }),
  ];
  const byId = new Map(canvas.map((o) => [o.id, o]));
  const pages = homeOf(undefined, canvas)
    .pages.filter((page) => page.id === "events" || page.id === "share")
    .map((page) => ({ id: page.id, widgets: page.widgets.flatMap((id) => byId.get(id) ?? []) }));
  const computer = { columns: 4, rows: 3, dense: true, spans: (shape: WidgetShape): readonly [number, number] => WIDE[shape] };
  expect(screensOf(pages, computer).map((screen) => `${screen.key}=${screen.widgets.map((w) => w.id).join(",")}`)).toEqual([
    "events:0=events/featured,events/next,plaza/flash,passport/pass",
    "share:0=plaza/moments,garden/pages,archive/latest",
  ]);
});
