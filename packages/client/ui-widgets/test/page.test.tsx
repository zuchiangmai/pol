// @vitest-environment happy-dom

import { type Cell, cell, type Source } from "@pol/app-kit";
import type { HomeLayout } from "@pol/apps";
import { v } from "@pol/contract/view";
import { domain } from "@pol/locale/words";
import type { AppEntry, CityNow, Me, TileNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import type { AppTree } from "@pol/ui-desk/model";
import type { Looks } from "@pol/ui-kit/app-look";
import { act, type ReactNode, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Turn } from "../src/client/page.tsx";
import type { WidgetOffer } from "../src/model.ts";
import type { WidgetChoices } from "../src/offers.ts";
import { navigation } from "./navigation.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { DeskPage } = await import("../src/client/page.tsx");
const { WideDeskPage } = await import("../src/client/wide.tsx");
const { WidgetSheet } = await import("../src/client/edit.tsx");
type Props = Parameters<typeof DeskPage>[0];

let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

const entry = (name: string, title: string, enabled = true): AppEntry => ({ id: `id-${name}`, name, title, publisher: "pol", enabled });

const LOOKS: Looks = {
  "id-events": { icon: "p-theatre", color: "rose", error: undefined, for: [], desk: true },
  "id-archive": { icon: "p-shelves", color: "clay", error: undefined, for: [], desk: true },
  "id-curate": { icon: "p-pinakotheke", color: "violet", error: undefined, for: ["coordinator", "curator"], desk: true },
  "id-plaza": { icon: "p-orchestra", color: "blue", error: undefined, for: [], desk: true },
  "id-live": { icon: "p-theatre", color: "ink", error: undefined, for: [], desk: false },
};

function keyedOf<T>(sources: ReadonlyMap<string, Source<T | undefined>>, drawn: Map<string, number>): Props["useTile"] {
  const none: Source<undefined> = { getSnapshot: () => undefined, subscribe: () => () => {} };
  return ((key: string, pick?: (value: T | undefined) => unknown) => {
    drawn.set(key, (drawn.get(key) ?? 0) + 1);
    const source = sources.get(key) ?? none;
    const value = useSyncExternalStore(source.subscribe, source.getSnapshot);
    return pick ? pick(value) : value;
  }) as Props["useTile"];
}

interface Setup {
  readonly me?: string | undefined;
  readonly apps?: readonly AppEntry[];
  readonly city?: Cell<CityNow>;
  readonly tiles?: ReadonlyMap<string, Source<TileNow | undefined>>;
  readonly widgets?: readonly AppTree[];
  readonly looks?: Looks;
  readonly drawn?: Map<string, number>;
  readonly go?: (address: string) => void;
  readonly openApp?: (id: string) => void;
  readonly openMe?: () => void;
  readonly login?: () => void;
  readonly canLogin?: boolean;
  readonly avatar?: { readonly file: { readonly hash: string; readonly mime: string; readonly size: number } };
  readonly ui?: Cell<Ui>;
  readonly wide?: boolean;
  readonly turns?: Cell<Turn>;
  readonly offers?: readonly WidgetOffer[];
  readonly quicks?: ReadonlySet<string>;
  readonly choices?: WidgetChoices;
  readonly stored?: Cell<HomeLayout | undefined>;
  readonly appOrder?: Cell<readonly string[]>;
  readonly arrangeHome?: (home: HomeLayout, animate?: boolean) => void;
  readonly arrangeApps?: (order: readonly string[], animate?: boolean) => void;
  readonly drawCard?: (id: string) => ReactNode;
}

interface Ui {
  readonly page: number;
  readonly query: string;
  readonly editing: boolean;
  readonly adding: boolean;
}

const UI: Ui = { page: 0, query: "", editing: false, adding: false };

const offer = (id: string, name: string, shape: WidgetOffer["shape"], page?: WidgetOffer["page"]): WidgetOffer => ({
  id,
  app: id.split("/")[0] ?? "",
  name,
  order: 0,
  shape,
  what: () => `${name}的内容`,
  ...(page ? { page } : {}),
});

const OFFERS: readonly WidgetOffer[] = [
  offer("plaza/moments", "时刻", "large", "share"),
  offer("events/next", "接下来", "large", "events"),
  offer("events/today", "今天", "small"),
  offer("bulletin/latest", "最新公告", "medium", "city"),
];

const sizeIn = (owner: object): string | undefined => ("size" in owner && typeof owner.size === "string" ? owner.size : undefined);

async function draw(setup: Setup = {}): Promise<HTMLElement> {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  const kit = standardKit({
    useMe: hookOf<Me>({ did: "me" in setup ? setup.me : "did:zu:ada" }),
    useAvatar: ((_did: string, pick?: unknown) =>
      typeof pick === "function" ? (pick as (v: Setup["avatar"]) => unknown)(setup.avatar) : setup.avatar) as Props["useAvatar"],
    useFile: (cid: string) => (cid ? `blob:${cid}` : undefined),
    useApps: hookOf(setup.apps ?? [entry("events", "活动"), entry("archive", "档案馆")]),
    useCity: hookOf(setup.city ?? cell<CityNow>({ did: "did:zu:city", name: "测试城", loaded: true, resident: true, roles: [] })),
    useTile: keyedOf(setup.tiles ?? new Map(), setup.drawn ?? new Map()),
    go: setup.go ?? (() => {}),
  });
  const ui = setup.ui ?? cell<Ui>(UI);
  const looks = hookOf(setup.looks ?? LOOKS);
  const renderFactorySlot = ((name: string): ReactNode => <i data-factory={name} />) as unknown as Props["renderFactorySlot"];
  const renderSlot = ((name: string, owner: object, opts?: { readonly only?: string }): ReactNode =>
    name === "desk.edit" ? (
      <WidgetSheet
        {...(owner as Parameters<typeof WidgetSheet>[0])}
        renderSlot={() => null}
        useLooks={looks}
        words={{ os: domain("os") }}
        t={domain("pol-shell")}
      />
    ) : name === "desk.widget" && setup.drawCard && opts?.only ? (
      setup.drawCard(opts.only)
    ) : (
      <i data-place={name} data-card={opts?.only} data-size={sizeIn(owner)} data-owner={JSON.stringify(owner)} />
    )) as unknown as Props["renderSlot"];
  const Home = setup.wide ? WideDeskPage : DeskPage;
  await act(async () =>
    root?.render(
      <Home
        {...kit}
        renderSlot={renderSlot}
        renderFactorySlot={renderFactorySlot}
        sub=""
        useLooks={looks}
        useOffers={hookOf(setup.offers ?? OFFERS)}
        useQuicks={hookOf(setup.quicks ?? new Set<string>())}
        useChoices={hookOf(setup.choices ?? {})}
        useHome={hookOf(setup.stored ?? cell<HomeLayout | undefined>(undefined))}
        useAppOrder={hookOf(setup.appOrder ?? cell<readonly string[]>([]))}
        arrangeHome={setup.arrangeHome ?? (() => {})}
        {...(setup.arrangeApps ? { arrangeApps: setup.arrangeApps } : {})}
        useWidgets={hookOf(setup.widgets ?? [])}
        useNavigation={hookOf(navigation())}
        useCanLogin={hookOf(setup.canLogin ?? true)}
        useTurns={hookOf(setup.turns ?? cell<Turn>({ n: 0, by: 0 }))}
        useStore={hookOf(ui)}
        actions={{
          setPage: (page) => ui.set({ ...ui.getSnapshot(), page }),
          setQuery: (query) => ui.set({ ...ui.getSnapshot(), query }),
          setEditing: (editing) => ui.set({ ...ui.getSnapshot(), editing, adding: editing && ui.getSnapshot().adding }),
          setAdding: (adding) => ui.set({ ...ui.getSnapshot(), adding }),
        }}
        words={{ os: domain("os"), passport: domain("passport"), hall: domain("hall"), kernel: domain("kernel") }}
        openApp={setup.openApp ?? (() => {})}
        openMe={setup.openMe ?? (() => {})}
        login={setup.login ?? (() => {})}
        report={() => {}}
        after={() => {}}
        t={domain("pol-shell")}
      />,
    ),
  );
  return box;
}

const names = (box: HTMLElement): string[] => [...box.querySelectorAll(".pages .tile-name")].map((span) => span.textContent ?? "");
const listed = (box: HTMLElement): string[] => [...box.querySelectorAll(".library .row-name")].map((span) => span.textContent ?? "");

test("each tile reads what its own app says: one app's count changing draws that tile alone", async () => {
  const events = cell<TileNow | undefined>({ waiting: 2, label: "2 人待审批", unread: false });
  const archive = cell<TileNow | undefined>(undefined);
  const drawn = new Map<string, number>();
  const box = await draw({
    tiles: new Map([
      ["events", events],
      ["archive", archive],
    ]),
    drawn,
  });
  expect(box.querySelector('[aria-label="活动：2 人待审批"] .tile-count')?.textContent).toBe("2");
  const before = new Map(drawn);

  await act(async () => events.set({ waiting: 3, label: "3 人待审批", unread: true }));
  expect(box.querySelector('[aria-label="活动：3 人待审批：有新消息"] .tile-count')?.textContent).toBe("3");
  expect(drawn.get("events")).toBeGreaterThan(before.get("events") ?? 0);
  expect(drawn.get("archive")).toBe(before.get("archive"));

  await act(async () => archive.set({ waiting: 0, label: "", unread: true }));
  expect(box.querySelector('[aria-label="档案馆：有新消息"] .tile-dot')).not.toBeNull();
});

test("the tile of an app for the people who run the city waits for the city to be read and for the office, after the others", async () => {
  const city = cell<CityNow>({ did: "did:zu:city", name: "测试城", loaded: false, resident: true, roles: ["coordinator"] });
  const box = await draw({ apps: [entry("curate", "策展"), entry("events", "活动"), entry("archive", "档案馆")], city });
  expect(names(box)).toEqual(["护照", "活动", "档案馆", "添加应用"]);
  await act(async () => city.set({ ...city.getSnapshot(), loaded: true }));
  expect(names(box)).toEqual(["护照", "活动", "档案馆", "策展", "添加应用"]);
  await act(async () => city.set({ ...city.getSnapshot(), roles: [] }));
  expect(names(box)).toEqual(["护照", "活动", "档案馆", "添加应用"]);
});

test("an app turned off, or whose listing says it has no tile, has none; one not known yet has none until it is", async () => {
  const box = await draw({ apps: [entry("plaza", "广场", false), entry("live", "现场"), entry("nobody", "无名")] });
  expect(names(box)).toEqual(["护照", "添加应用"]);
});

test("the tiles open the passport, the app's page and the workshop", async () => {
  const go = vi.fn();
  const openApp = vi.fn();
  const box = await draw({ go, openApp });
  const tiles = [...box.querySelectorAll<HTMLButtonElement>(".pages .tile")];
  for (const tile of tiles) await act(async () => tile.click());
  expect(go.mock.calls).toEqual([["/passport"], ["/workshop"]]);
  expect(openApp.mock.calls).toEqual([["id-events"], ["id-archive"]]);
  expect(box.querySelector(".tile.add")?.getAttribute("title")).toBe("在工坊里装应用");
});

test("an app's mark carries its picture's ground, and what the app says in a line is the tile's title", async () => {
  const events = cell<TileNow | undefined>({ waiting: 2, label: "2 人待审批", unread: false });
  const box = await draw({ tiles: new Map([["events", events]]) });
  const tile = box.querySelector<HTMLButtonElement>('[aria-label="活动：2 人待审批"]') as HTMLButtonElement;
  expect(tile.title).toBe("2 人待审批");
  expect(tile.querySelector(".tile-mark")?.className).toBe("tile-mark p-theatre");
  expect(tile.querySelector(".tile-mark > .tile-count")?.textContent).toBe("2");
  expect(box.querySelector(".tile-mark.p-passport + .tile-name")?.textContent).toBe("护照");
});

test("the tiles stand on pages, each with a dot; the last dot is the library's, and the dot of the page shown is marked", async () => {
  const ui = cell<Ui>(UI);
  const many = Array.from({ length: 24 }, (_, i) => entry(`app${i}`, `应用 ${i}`));
  const looks = Object.fromEntries(many.map((app) => [app.id, { icon: "a-check", color: "blue", error: undefined, for: [], desk: true }]));
  const box = await draw({ apps: many, looks, ui });
  const pages = [...box.querySelectorAll(".pages > .page:not(.library)")];
  expect(pages.map((page) => page.getAttribute("aria-label"))).toEqual(["第 1 页", "第 2 页"]);
  expect(pages.reduce((sum, page) => sum + page.querySelectorAll(".tile").length, 0)).toBe(26);
  expect(names(box).slice(0, 2)).toEqual(["护照", "应用 0"]);
  expect(names(box).at(-1)).toBe("添加应用");
  const dots = [...box.querySelectorAll<HTMLButtonElement>(".dots > .dot")];
  expect(dots.map((dot) => dot.getAttribute("aria-label"))).toEqual(["第 1 页", "第 2 页", "全部应用"]);
  expect(dots.map((dot) => dot.getAttribute("aria-current"))).toEqual(["page", null, null]);
  await act(async () => ui.set({ ...UI, page: 2 }));
  expect(dots.map((dot) => dot.getAttribute("aria-current"))).toEqual([null, null, "page"]);
});

test("the library lists the apps that have a tile by what each is called, narrows to what is searched for, and opens one", async () => {
  const ui = cell<Ui>(UI);
  const openApp = vi.fn();
  const apps = [entry("events", "活动"), entry("archive", "档案馆"), entry("live", "现场"), entry("plaza", "广场", false)];
  const box = await draw({ apps, ui, openApp });
  expect(box.querySelector(".library > h2")?.textContent).toBe("全部应用");
  expect(listed(box)).toEqual(["档案馆", "活动"]);
  const search = box.querySelector<HTMLInputElement>('.library input[type="search"]') as HTMLInputElement;
  expect(search.getAttribute("aria-label")).toBe("搜索应用");

  await act(async () => ui.set({ ...UI, query: "活" }));
  expect(search.value).toBe("活");
  expect(listed(box)).toEqual(["活动"]);
  await act(async () => (box.querySelector(".library .row") as HTMLButtonElement).click());
  expect(openApp.mock.calls).toEqual([["id-events"]]);

  await act(async () => ui.set({ ...UI, query: "nothing" }));
  expect(listed(box)).toEqual([]);
  expect(box.querySelector(".library > p")?.textContent).toBe("没有找到应用");
});

test("the city's button stands in the top; someone signed in has their mark, which opens their sheet, and what apps draw; someone with no identity has 登录", async () => {
  const widgets: AppTree[] = [{ key: "weather#0", plugin: "weather", view: v("p", { class: "weather" }, "晴") }];
  const openMe = vi.fn();
  const box = await draw({ widgets, openMe });
  expect(box.querySelector("#desk .top > [data-factory='city.button'] + .me-slot > .me-btn")).not.toBeNull();
  const mark = box.querySelector<HTMLButtonElement>(".me-btn") as HTMLButtonElement;
  expect(mark.getAttribute("aria-label")).toBe("身份");
  expect(mark.querySelector("svg.sigil")).not.toBeNull();
  await act(async () => mark.click());
  expect(openMe).toHaveBeenCalledTimes(1);
  expect(box.querySelector("#desk .widgets .weather")?.textContent).toBe("晴");

  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  const login = vi.fn();
  const go = vi.fn();
  const visitor = await draw({ me: undefined, widgets, login, go });
  expect(visitor.querySelector("#desk .widgets")).toBeNull();
  expect(visitor.querySelector(".me-btn")).toBeNull();
  const button = visitor.querySelector<HTMLButtonElement>(".me-slot > button.login-btn") as HTMLButtonElement;
  expect(button.textContent).toBe("登录");
  expect(button.type).toBe("button");
  await act(async () => button.click());
  expect(login).toHaveBeenCalledTimes(1);
  const signup = visitor.querySelector<HTMLButtonElement>(".me-slot > button.signup-btn") as HTMLButtonElement;
  expect(signup.textContent).toBe("注册");
  await act(async () => signup.click());
  expect(go).toHaveBeenCalledWith("/new");
  expect(openMe).toHaveBeenCalledTimes(1);

  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  const alone = await draw({ me: undefined, canLogin: false });
  expect(alone.querySelector(".me-slot")?.childElementCount).toBe(0);
});

test("the desktop's top-right identity button renders the person's avatar when set and falls back to Sigil otherwise", async () => {
  const withAvatar = await draw({ avatar: { file: { hash: "bafkreiavatar", mime: "image/webp", size: 12 } } });
  expect(withAvatar.querySelector("#desk .me-btn img.ui-avatar")?.getAttribute("src")).toBe("blob:bafkreiavatar");
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();

  const withSigil = await draw({});
  expect(withSigil.querySelector("#desk .me-btn img.ui-avatar")).toBeNull();
  expect(withSigil.querySelector("#desk .me-btn svg.sigil")).not.toBeNull();
});

const cards = (box: HTMLElement): string[] =>
  [...box.querySelectorAll(".card-place")].map(
    (place) =>
      `${place.querySelector("[data-card]")?.getAttribute("data-card")}:${place.querySelector("[data-card]")?.getAttribute("data-size")}`,
  );
const pageNames = (box: HTMLElement): (string | null)[] =>
  [...box.querySelectorAll(".pages > .page:not(.library)")].map((page) => page.getAttribute("aria-label"));

const HOME_APPS = [entry("events", "活动"), entry("archive", "档案馆"), entry("plaza", "广场")];

test("someone signed in has the home's pages of widgets first, each drawn by its app at its shape's size with its app's mark and its name, then the icons", async () => {
  const box = await draw({ apps: HOME_APPS });
  expect(pageNames(box)).toEqual(["第 1 页：活动", "第 2 页：分享", "第 3 页"]);
  expect(cards(box)).toEqual(["events/next:large", "plaza/moments:large"]);
  expect(box.querySelector(".card-place [data-card]")?.getAttribute("data-place")).toBe("desk.widget");
  expect(box.querySelector(".card-place")?.getAttribute("data-shape")).toBe("large");
  expect(box.querySelector(".card-place .card-face")?.className).toBe("card-face p-theatre");
  expect(names(box)).toEqual(["护照", "活动", "档案馆", "广场", "添加应用"]);
  expect(JSON.parse(box.querySelector(".card-place [data-owner]")?.getAttribute("data-owner") ?? "")).toEqual({
    size: "large",
    mark: { icon: "p-theatre", ground: "p-theatre" },
    name: "接下来",
  });
  expect(box.querySelector(".card-place")?.textContent).toBe("");
});

test("someone with no identity sees public widgets including city and passport, while vault and resident-only widgets are excluded and context menus stay disabled; an app that failed, one another publisher made, and one turned off have none", async () => {
  const visitorOffers: readonly WidgetOffer[] = [
    { ...offer("city/about", "了解测试城", "medium", "events"), order: 5 },
    { ...offer("passport/pass", "护照", "small", "events"), order: 45 },
    offer("vault/records", "数据舱", "small", "share"),
    { ...offer("events/next", "接下来", "large", "events"), order: 10 },
    { ...offer("plaza/resident", "居民动态", "medium", "share"), for: ["resident"] },
  ];
  const visitorBox = await draw({ me: undefined, apps: HOME_APPS, offers: visitorOffers });
  expect(cards(visitorBox)).toEqual(["city/about:medium", "events/next:large", "passport/pass:small"]);
  expect(await opensMenu(visitorBox.querySelector('.card-place[data-id="city/about"]') as Element)).toBe(false);
  act(() => root?.unmount());

  const failed: Looks = { ...LOOKS, "id-plaza": { icon: "p-orchestra", color: "blue", error: "boom", for: [], desk: true } };
  expect(cards(await draw({ apps: HOME_APPS, looks: failed }))).toEqual(["events/next:large"]);
  act(() => root?.unmount());

  const theirs: AppEntry = { ...entry("plaza", "广场"), publisher: "did:zu:someone" };
  expect(cards(await draw({ apps: [theirs, entry("events", "活动", false)] }))).toEqual([]);
});

test("the city's, passport's and 数据舱's widgets are drawn with their own marks though those apps have no tile; another app's without a tile is not", async () => {
  const offers = [
    offer("city/about", "了解测试城", "medium", "events"),
    offer("passport/pass", "护照", "small", "events"),
    offer("vault/records", "数据舱", "small", "share"),
    offer("ghost/w", "幽灵", "small", "share"),
  ];
  const box = await draw({ apps: [], offers });
  expect(cards(box)).toEqual(["city/about:medium", "passport/pass:small", "vault/records:small"]);
  const marks = [...box.querySelectorAll(".card-place [data-owner]")].map(
    (place) => JSON.parse(place.getAttribute("data-owner") ?? "").mark,
  );
  expect(marks).toEqual([
    { icon: "p-acropolis", ground: "p-acropolis" },
    { icon: "p-passport", ground: "p-passport" },
    { icon: "p-pithos", ground: "p-pithos" },
  ]);
});

test("the pages the person left stand in place of the home's own: a page too full goes on over two, 我的一页 stands empty, one not known is left out", async () => {
  const stored = cell<HomeLayout | undefined>({
    pages: [
      { id: "city", widgets: ["plaza/moments", "events/next", "gone/widget"] },
      { id: "mine", widgets: [] },
      { id: "later", widgets: ["events/today"] },
    ],
  });
  const box = await draw({ apps: HOME_APPS, stored });
  expect(pageNames(box)).toEqual(["第 1 页：城里", "第 2 页：城里", "第 3 页：我的一页", "第 4 页"]);
  expect(cards(box)).toEqual(["plaza/moments:large", "events/next:large"]);
  expect(box.querySelectorAll(".pages > .page")[2]?.querySelector(".page-empty")?.textContent).toBe("这一页还空着");

  await act(async () => stored.set(undefined));
  expect(cards(box)).toEqual(["events/next:large", "plaza/moments:large"]);
});

async function hold(at: Element, ms = 500, pointerType = "mouse"): Promise<void> {
  vi.useFakeTimers();
  try {
    await act(async () => {
      at.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 20, clientY: 20, pointerType }));
    });
    await act(async () => {
      vi.advanceTimersByTime(ms);
    });
    await act(async () => {
      at.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 20, clientY: 20 }));
    });
  } finally {
    vi.useRealTimers();
  }
}

const MENU_ITEMS = '[role="menuitem"], [role="menuitemradio"]';

async function menuOf(at: Element): Promise<string[]> {
  await act(async () => at.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 30, clientY: 30 })));
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
  return [...document.querySelectorAll(MENU_ITEMS)].map((item) => item.textContent ?? "");
}

async function opensMenu(at: Element): Promise<boolean> {
  await act(async () => at.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 30, clientY: 30 })));
  await act(() => new Promise((done) => setTimeout(done, 20)));
  return document.querySelector('[role="menu"]') !== null;
}

async function choose(label: string): Promise<void> {
  const item = [...document.querySelectorAll<HTMLElement>(MENU_ITEMS)].find((one) => one.textContent?.endsWith(label));
  expect(item, label).toBeDefined();
  await act(async () => item?.click());
  await act(async () => new Promise((done) => setTimeout(done, 0)));
}

const dialogButton = (label: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((button) => button.textContent === label);

const DEFAULT_HOME: HomeLayout = {
  pages: [
    { id: "events", widgets: ["events/next"] },
    { id: "share", widgets: ["plaza/moments"] },
    { id: "city", widgets: [] },
    { id: "admin", widgets: [] },
  ],
};

test("holding the home edits it: 完成 and ＋ stand in the top, a widget is taken off with −, and a tile opens nothing", async () => {
  const opened: string[] = [];
  const kept: HomeLayout[] = [];
  const ui = cell<Ui>(UI);
  const box = await draw({ apps: HOME_APPS, ui, openApp: (id) => void opened.push(id), arrangeHome: (home) => void kept.push(home) });
  const archive = (): HTMLButtonElement | undefined =>
    [...box.querySelectorAll<HTMLButtonElement>(".pages .tile")].find((tile) => tile.textContent?.includes("档案馆"));
  await hold(archive() as Element, 300);
  expect(ui.getSnapshot().editing).toBe(false);
  expect(box.querySelector(".card-remove")).toBeNull();

  await hold(archive() as Element);
  expect(ui.getSnapshot().editing).toBe(true);
  archive()?.click();
  expect(opened).toEqual([]);
  expect(archive()?.hasAttribute("inert")).toBe(true);
  expect(box.querySelector(".card-place .card-face")?.hasAttribute("inert")).toBe(true);
  expect(box.querySelector("[data-factory='city.button']")).toBeNull();
  expect(box.querySelector(".top .done-btn")?.textContent).toBe("完成");
  expect(box.querySelector(".top .add-widget")?.getAttribute("aria-label")).toBe("添加小组件");
  expect(pageNames(box)).toEqual(["第 1 页：活动", "第 2 页：分享", "第 3 页：城里", "第 4 页"]);
  expect(box.querySelectorAll(".pages > .page")[2]?.querySelector(".page-empty")?.textContent).toBe("这一页还空着");

  await act(async () => (box.querySelector('[aria-label="移除接下来"]') as HTMLButtonElement).click());
  expect(kept).toEqual([]);
  expect(document.querySelector('[role="alertdialog"] h2')?.textContent).toBe("移除「接下来」？");
  await act(async () => dialogButton("移除")?.click());
  expect(kept).toEqual([
    {
      pages: [
        { id: "events", widgets: [] },
        { id: "share", widgets: ["plaza/moments"] },
        { id: "city", widgets: [] },
        { id: "admin", widgets: [] },
      ],
    },
  ]);

  expect([...box.querySelectorAll(".pages > .page")].map((page) => page.querySelector(".remove-page")?.textContent ?? "")).toEqual([
    "删掉这一页",
    "删掉这一页",
    "删掉这一页",
    "",
    "",
  ]);
  await act(async () => (box.querySelector(".add-page") as HTMLButtonElement).click());
  expect(kept[1]).toEqual({ pages: [...DEFAULT_HOME.pages, { id: "mine", widgets: [] }] });
  await act(async () => box.querySelectorAll<HTMLButtonElement>(".pages .remove-page")[1]?.click());
  expect(kept[2]?.pages.map((page) => page.id)).toEqual(["events", "city", "admin"]);

  await act(async () => (box.querySelector(".top .done-btn") as HTMLButtonElement).click());
  expect(ui.getSnapshot().editing).toBe(false);
  expect(box.querySelector("[data-factory='city.button']")).not.toBeNull();
  expect(archive()?.hasAttribute("inert")).toBe(false);
});

function pointer(type: string, at: Element, x: number, y: number): void {
  at.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 7, clientX: x, clientY: y }));
}

test("while the home is edited a widget dragged over another takes its place, kept when let go without a view transition", async () => {
  const kept: [HomeLayout, boolean | undefined][] = [];
  const ui = cell<Ui>({ ...UI, editing: true });
  const stored = cell<HomeLayout | undefined>({ pages: [{ id: "events", widgets: ["events/next", "events/today"] }] });
  const box = await draw({ apps: HOME_APPS, ui, stored, arrangeHome: (home, animate) => void kept.push([home, animate]) });
  const place = (id: string): HTMLElement => box.querySelector(`.card-place[data-id="${id}"]`) as HTMLElement;
  const proto = HTMLElement.prototype as HTMLElement & Record<string, unknown>;
  const stubs = {
    setPointerCapture: () => {},
    releasePointerCapture: () => {},
    hasPointerCapture: () => true,
    getAnimations: () => [],
    animate: () => ({ finished: Promise.resolve(), cancel: () => {} }),
  };
  Object.assign(proto, stubs);
  const under = vi.fn(() => [place("events/today")]);
  Object.assign(document, { elementsFromPoint: under });
  try {
    expect(place("events/next").dataset.page).toBe("events");
    await act(async () => pointer("pointerdown", place("events/next"), 10, 10));
    await act(async () => pointer("pointermove", place("events/next"), 12, 12));
    expect(under).not.toHaveBeenCalled();
    await act(async () => pointer("pointermove", place("events/next"), 60, 40));
    expect(place("events/next").hasAttribute("data-dragging")).toBe(true);
    expect([...box.querySelectorAll(".card-place")].map((one) => one.getAttribute("data-id"))).toEqual(["events/today", "events/next"]);
    expect(kept).toEqual([]);
    await act(async () => pointer("pointerup", place("events/next"), 60, 40));
    expect(kept).toEqual([[{ pages: [{ id: "events", widgets: ["events/today", "events/next"] }] }, false]]);
    expect(place("events/next").hasAttribute("data-dragging")).toBe(false);
  } finally {
    for (const name of Object.keys(stubs)) delete proto[name];
    Reflect.deleteProperty(document, "elementsFromPoint");
  }
});

test("a widget that may take more than one shape has a corner while the home is edited: a click gives it the next", async () => {
  const kept: [HomeLayout, boolean | undefined][] = [];
  const offers = [
    { ...offer("plaza/moments", "时刻", "large", "share"), shapes: ["wide" as const] },
    offer("events/next", "接下来", "large", "events"),
  ];
  const ui = cell<Ui>({ ...UI, editing: true });
  const box = await draw({ apps: HOME_APPS, offers, ui, arrangeHome: (home, animate) => void kept.push([home, animate]) });
  const corners = [...box.querySelectorAll(".card-size")];
  expect(corners.map((corner) => corner.getAttribute("aria-label"))).toEqual(["调整时刻的大小"]);
  await act(async () => (corners[0] as HTMLButtonElement).click());
  expect(kept).toEqual([
    [
      {
        pages: [
          { id: "events", widgets: ["events/next"] },
          { id: "share", widgets: ["plaza/moments"], sizes: { "plaza/moments": "wide" } },
          { id: "city", widgets: [] },
          { id: "admin", widgets: [] },
        ],
      },
      true,
    ],
  ]);
  await act(async () => ui.set(UI));
  expect(box.querySelector(".card-size")).toBeNull();
});

test("a widget's menu, held or clicked with the other button, gives its sizes and edits the home; taking it off asks first; while the home is edited it has none", async () => {
  const kept: [HomeLayout, boolean | undefined][] = [];
  const offers = [
    { ...offer("plaza/moments", "时刻", "large", "share"), shapes: ["wide" as const] },
    offer("events/next", "接下来", "large", "events"),
  ];
  const ui = cell<Ui>(UI);
  const box = await draw({ apps: HOME_APPS, offers, ui, arrangeHome: (home, animate) => void kept.push([home, animate]) });
  const place = (id: string): Element => box.querySelector(`.card-place[data-id="${id}"]`) as Element;

  expect(await menuOf(place("events/next"))).toEqual(["编辑主页", "移除小组件"]);
  await choose("移除小组件");
  expect(document.querySelector('[role="alertdialog"] h2')?.textContent).toBe("移除「接下来」？");
  await act(async () => dialogButton("取消")?.click());
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(kept).toEqual([]);

  expect(await menuOf(place("plaza/moments"))).toEqual(["✓大", "宽", "编辑主页", "移除小组件"]);
  await choose("宽");
  expect(kept[0]?.[0].pages[1]).toEqual({ id: "share", widgets: ["plaza/moments"], sizes: { "plaza/moments": "wide" } });
  expect(kept[0]?.[1]).toBe(true);
  expect(ui.getSnapshot().editing).toBe(false);

  await menuOf(place("events/next"));
  await choose("编辑主页");
  expect(ui.getSnapshot().editing).toBe(true);
  expect(await opensMenu(place("events/next"))).toBe(false);
});

test("a widget that may be set opens 编辑小组件 from its menu: itself as it stands, its app's question and options, the one it shows checked; a pick is kept at once and drawn", async () => {
  const kept: [HomeLayout, boolean | undefined][] = [];
  const options = [
    { value: "all", label: "全城", note: "12 件" },
    { value: "topic-1", label: "共享厨房" },
  ];
  const offers = [
    { ...offer("archive/latest", "最新分享的素材", "large", "share"), choose: { question: () => "放哪个专题", options: cell(options) } },
    offer("events/next", "接下来", "large", "events"),
  ];
  const stored = cell<HomeLayout | undefined>(undefined);
  const arrangeHome = (home: HomeLayout, animate?: boolean): void => {
    kept.push([home, animate]);
    stored.set(home);
  };
  const box = await draw({ apps: HOME_APPS, offers, choices: { "archive/latest": options }, stored, arrangeHome });
  const place = (id: string): Element => box.querySelector(`.card-place[data-id="${id}"]`) as Element;
  const ownerOf = (at: Element | null | undefined): unknown =>
    JSON.parse(at?.querySelector("[data-owner]")?.getAttribute("data-owner") ?? "{}");
  const sheetOf = (): Element | null => document.querySelector(".choice-sheet");
  const radios = (): [string, boolean][] =>
    [...(sheetOf()?.querySelectorAll<HTMLInputElement>('input[type="radio"]') ?? [])].map((one) => [one.value, one.checked]);

  expect(await menuOf(place("archive/latest"))).toEqual(["编辑小组件", "编辑主页", "移除小组件"]);
  await choose("编辑小组件");
  expect(sheetOf()?.querySelector("h2")?.textContent).toBe("最新分享的素材");
  expect(sheetOf()?.querySelector(".choice-preview [data-card]")?.getAttribute("data-card")).toBe("archive/latest");
  expect(sheetOf()?.querySelector("legend")?.textContent).toBe("放哪个专题");
  expect([...(sheetOf()?.querySelectorAll(".choice-row") ?? [])].map((row) => row.textContent)).toEqual(["全城12 件", "共享厨房"]);
  expect(radios()).toEqual([
    ["all", true],
    ["topic-1", false],
  ]);

  await act(async () => sheetOf()?.querySelector<HTMLInputElement>('input[value="topic-1"]')?.click());
  expect(kept.at(-1)?.[0].pages.find((page) => page.id === "share")?.choices).toEqual({ "archive/latest": "topic-1" });
  expect(kept.at(-1)?.[1]).toBe(false);
  expect(radios()).toEqual([
    ["all", false],
    ["topic-1", true],
  ]);
  expect(ownerOf(sheetOf()?.querySelector(".choice-preview"))).toMatchObject({ choice: "topic-1" });
  expect(ownerOf(place("archive/latest"))).toMatchObject({ choice: "topic-1" });
  expect(ownerOf(place("events/next"))).not.toHaveProperty("choice");
});

test("on a computer a widget's menu gives its sizes, and takes it off at once with 撤销 to put it back where it stood", async () => {
  const kept: HomeLayout[] = [];
  const offers = [
    { ...offer("plaza/moments", "时刻", "large", "share"), shapes: ["wide" as const] },
    offer("events/next", "接下来", "large", "events"),
  ];
  const stored = cell<HomeLayout | undefined>(undefined);
  const arrangeHome = (home: HomeLayout): void => {
    kept.push(home);
    stored.set(home);
  };
  const box = await draw({ wide: true, apps: HOME_APPS, offers, stored, arrangeHome });
  const place = (id: string): Element | null => box.querySelector(`.card-place[data-id="${id}"]`);

  expect(await menuOf(place("plaza/moments") as Element)).toEqual(["✓大", "宽", "编辑主页", "移除小组件"]);
  await choose("宽");
  expect(kept.at(-1)?.pages[1]).toEqual({ id: "share", widgets: ["plaza/moments"], sizes: { "plaza/moments": "wide" } });

  await menuOf(place("plaza/moments") as Element);
  await choose("移除小组件");
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(kept.at(-1)?.pages[1]).toEqual({ id: "share", widgets: [] });
  expect(place("plaza/moments")).toBeNull();
  const line = box.querySelector(".home-line");
  expect(line?.getAttribute("role")).toBe("status");
  expect(line?.textContent).toBe("已移除「时刻」撤销");

  await act(async () => line?.querySelector("button")?.click());
  expect(kept.at(-1)?.pages[1]).toEqual({ id: "share", widgets: ["plaza/moments"], sizes: { "plaza/moments": "wide" } });
  expect(place("plaza/moments")).not.toBeNull();
  expect(box.querySelector(".home-line")).toBeNull();
});

test("＋ lists the passport's and 数据舱's widgets under their own names and marks", async () => {
  const ui = cell<Ui>({ ...UI, editing: true });
  const offers = [offer("passport/pass", "护照", "small", "events"), offer("vault/records", "数据舱", "small", "share")];
  const box = await draw({ apps: [], offers, ui });
  await act(async () => (box.querySelector(".top .add-widget") as HTMLButtonElement).click());
  const rows = [...document.querySelectorAll(".widget-sheet .widget-app-row")];
  expect(rows.map((row) => row.querySelector(".widget-app-name")?.textContent)).toEqual(["护照", "数据舱"]);
  expect(rows.map((row) => row.querySelector(".widget-app-mark")?.className)).toEqual([
    "widget-app-mark p-passport",
    "widget-app-mark p-pithos",
  ]);
});

test("someone with no identity holds the home and nothing changes: there is nothing to edit", async () => {
  const ui = cell<Ui>(UI);
  const box = await draw({ me: undefined, apps: HOME_APPS, ui });
  await hold(box.querySelector(".pages .page") as Element);
  expect(ui.getSnapshot().editing).toBe(false);
  expect(box.querySelector(".top .add-widget")).toBeNull();
});

async function typeIn(input: Element | null, text: string): Promise<void> {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    set?.call(input, text);
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const sheetOf = (): Element => document.querySelector(".widget-sheet") as Element;
const drawnIn = (at: Element | null | undefined): string[] =>
  [...(at?.querySelectorAll(".widget-preview") ?? [])].map(
    (preview) => `${preview.getAttribute("data-shape")}:${preview.querySelector("[data-card]")?.getAttribute("data-card")}`,
  );

test("＋ on a phone lists the apps that have widgets, and an app opened shows its widgets one size at a time as the home draws them, to add the one shown", async () => {
  const kept: HomeLayout[] = [];
  const ui = cell<Ui>({ ...UI, editing: true });
  const offers = [...OFFERS, { ...offer("events/today", "今天", "small"), shapes: ["medium" as const, "wide" as const] }];
  const box = await draw({
    apps: HOME_APPS,
    offers: offers.filter((one, at) => at !== 2),
    ui,
    arrangeHome: (home) => void kept.push(home),
  });
  await act(async () => (box.querySelector(".top .add-widget") as HTMLButtonElement).click());
  const sheet = sheetOf();
  expect(sheet.querySelector(".ui-sheet-title")?.textContent).toBe("添加小组件");
  expect(sheet.textContent).toContain("添加到「活动」。");
  expect(sheet.querySelector('input[type="search"]')?.getAttribute("aria-label")).toBe("搜索小组件");
  expect(document.activeElement).toBe(sheet);
  const rows = (): string[] => [...sheet.querySelectorAll(".widget-app-row .widget-about")].map((row) => row.textContent ?? "");
  expect(rows()).toEqual(["活动2 个小组件", "广场1 个小组件"]);

  await act(async () => (sheet.querySelector(".widget-app-row") as HTMLButtonElement).click());
  expect(sheet.querySelector(".widget-slides-app")?.textContent).toBe("活动");
  expect(drawnIn(sheet.querySelector(".widget-slides"))).toEqual(["large:events/next", "small:events/today", "medium:events/today"]);
  expect(sheet.querySelector(".widget-slide [data-place]")?.getAttribute("data-place")).toBe("desk.widget");
  expect(sheet.querySelector(".widget-preview")?.hasAttribute("inert")).toBe(true);
  const dots = (): string[] =>
    [...sheet.querySelectorAll(".widget-dot")].map(
      (dot) => `${dot.getAttribute("aria-label")}${dot.hasAttribute("aria-current") ? "*" : ""}`,
    );
  expect(dots()).toEqual(["接下来 · 大*", "今天 · 小", "今天 · 中"]);
  const about = (): string => sheet.querySelector(".widget-slide-about")?.textContent ?? "";
  expect(about()).toBe("接下来接下来的内容已放上");
  expect(sheet.querySelector<HTMLButtonElement>(".widget-add")?.disabled).toBe(true);

  await act(async () => [...sheet.querySelectorAll<HTMLButtonElement>(".widget-dot")][2]?.click());
  expect(dots()[2]).toBe("今天 · 中*");
  expect(about()).toBe("今天今天的内容添加小组件");
  await act(async () => sheet.querySelector<HTMLButtonElement>(".widget-add")?.click());
  expect(kept).toEqual([
    {
      pages: [
        { id: "events", widgets: ["events/next", "events/today"], sizes: { "events/today": "medium" } },
        { id: "share", widgets: ["plaza/moments"] },
        { id: "city", widgets: [] },
        { id: "admin", widgets: [] },
      ],
    },
  ]);
  expect(ui.getSnapshot()).toMatchObject({ editing: true, adding: false });

  await act(async () => ui.set({ ...ui.getSnapshot(), adding: true }));
  const again = sheetOf();
  expect(again.querySelector(".widget-slides")).toBeNull();
  await typeIn(again.querySelector('input[type="search"]'), "时刻");
  expect([...again.querySelectorAll(".widget-app-row .widget-about")].map((row) => row.textContent)).toEqual(["时刻广场 · 时刻的内容"]);
  await act(async () => (again.querySelector(".widget-app-row") as HTMLButtonElement).click());
  expect(again.querySelector(".widget-slide-about")?.textContent).toBe("时刻时刻的内容在「分享」移到这一页");
  await act(async () => (again.querySelector(".widget-back") as HTMLButtonElement).click());
  await typeIn(again.querySelector('input[type="search"]'), "没有的");
  expect(again.querySelector(".widget-none")?.textContent).toBe("没有找到「没有的」相关的小组件");
});

test("＋ on a computer lists the apps beside the widgets of the one chosen, each drawn at the size picked, which one click adds; a search looks through every app", async () => {
  const kept: HomeLayout[] = [];
  const ui = cell<Ui>({ ...UI, editing: true });
  const offers = [
    ...OFFERS.filter((one) => one.id !== "events/today"),
    { ...offer("events/today", "今天", "small"), shapes: ["medium" as const, "wide" as const] },
  ];
  const box = await draw({ wide: true, apps: HOME_APPS, offers, ui, arrangeHome: (home) => void kept.push(home) });
  await act(async () =>
    [...box.querySelectorAll<HTMLButtonElement>(".edit-bar button")].find((b) => b.textContent === "添加小组件")?.click(),
  );
  const sheet = sheetOf();
  expect(sheet.classList.contains("widget-sheet-wide")).toBe(true);
  const side = (): string[] =>
    [...sheetOf().querySelectorAll(".widget-gallery-side .widget-app-row")].map(
      (row) => `${row.textContent}${row.hasAttribute("aria-current") ? "*" : ""}`,
    );
  expect(side()).toEqual(["活动*", "广场"]);
  expect(drawnIn(sheet.querySelector(".widget-cards"))).toEqual(["large:events/next", "small:events/today"]);
  const card = (name: string): Element =>
    [...sheetOf().querySelectorAll(".widget-card")].find((one) => one.querySelector(".widget-about b")?.textContent === name) as Element;
  expect(card("接下来").querySelector<HTMLButtonElement>(".widget-pick")?.disabled).toBe(true);
  expect(card("接下来").querySelector(".widget-on")?.textContent).toBe("已放上");
  const sizes = card("今天").querySelectorAll<HTMLInputElement>('input[type="radio"]');
  expect([...sizes].map((one) => `${one.parentElement?.textContent}${one.checked ? "*" : ""}`)).toEqual(["小*", "中", "宽"]);
  expect(card("今天").querySelector("fieldset")?.getAttribute("aria-label")).toBe("「今天」的大小");

  await act(async () => sizes[2]?.click());
  expect(drawnIn(card("今天"))).toEqual(["wide:events/today"]);
  expect(card("今天").querySelector(".widget-pick")?.getAttribute("aria-label")).toBe("添加「今天」");
  await act(async () => card("今天").querySelector<HTMLButtonElement>(".widget-pick")?.click());
  expect(kept[0]?.pages[0]).toEqual({ id: "events", widgets: ["events/next", "events/today"], sizes: { "events/today": "wide" } });

  await act(async () => ui.set({ ...ui.getSnapshot(), adding: true }));
  const again = sheetOf();
  await act(async () => [...again.querySelectorAll<HTMLButtonElement>(".widget-gallery-side .widget-app-row")][1]?.click());
  expect(side()).toEqual(["活动", "广场*"]);
  expect(card("时刻").querySelector(".widget-on")?.textContent).toBe("在「分享」");
  expect(card("时刻").querySelector(".widget-pick")?.getAttribute("aria-label")).toBe("把「时刻」移到这一页");

  await typeIn(again.querySelector('input[type="search"]'), "内容");
  expect(side()).toEqual(["活动", "广场"]);
  expect(drawnIn(again.querySelector(".widget-cards"))).toEqual(["large:events/next", "small:events/today", "large:plaza/moments"]);
});

test("a page of the home is one screen: a widget added where there is no room goes on the first page that has, which is turned to and said; a size the page has no room for is not offered", async () => {
  const kept: HomeLayout[] = [];
  const turned: Element[] = [];
  const spy = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (this: HTMLElement) {
    turned.push(this);
  });
  const offers = [
    offer("events/next", "接下来", "large", "events"),
    offer("events/big", "大事", "large", "events"),
    offer("events/row", "一行", "row", "events"),
    offer("events/today", "今天", "small"),
    { ...offer("plaza/moments", "时刻", "small", "share"), shapes: ["row" as const] },
  ];
  const stored = cell<HomeLayout | undefined>({
    pages: [
      { id: "events", widgets: ["events/next", "events/big", "events/row"] },
      { id: "share", widgets: ["plaza/moments"] },
    ],
  });
  const ui = cell<Ui>({ ...UI, editing: true });
  const arrangeHome = (home: HomeLayout): void => {
    kept.push(home);
    stored.set(home);
  };
  const box = await draw({ wide: true, apps: HOME_APPS, offers, stored, ui, arrangeHome });
  const bar = (label: string): HTMLButtonElement | undefined =>
    [...box.querySelectorAll<HTMLButtonElement>(".edit-bar button")].find((button) => button.textContent === label);
  await act(async () => bar("添加小组件")?.click());
  const today = [...document.querySelectorAll(".widget-card")].find((item) => item.textContent?.includes("今天"));
  await act(async () => today?.querySelector<HTMLButtonElement>(".widget-pick")?.click());
  expect(kept.at(-1)?.pages).toEqual([
    { id: "events", widgets: ["events/next", "events/big", "events/row"] },
    { id: "share", widgets: ["plaza/moments", "events/today"] },
  ]);
  expect(box.querySelector(".home-line")?.textContent).toBe("这一页放不下，「今天」放到了「分享」");
  expect(turned.at(-1)?.getAttribute("aria-label")).toBe("第 2 页：分享");

  const before = kept.length;
  await act(async () => bar("添加小组件")?.click());
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>(".widget-gallery-side .widget-app-row")][1]?.click());
  const moments = [...document.querySelectorAll(".widget-card")].find((item) => item.textContent?.includes("时刻"));
  await act(async () => moments?.querySelector<HTMLButtonElement>(".widget-pick")?.click());
  expect(kept.length).toBe(before);
  expect(box.querySelector(".home-line")?.textContent).toBe("这一页放不下「时刻」");

  await act(async () => ui.set({ ...UI }));
  stored.set({ pages: [{ id: "events", widgets: ["events/next", "events/big", "events/today", "plaza/moments"] }] });
  await act(async () => {});
  expect(await menuOf(box.querySelector('.card-place[data-id="plaza/moments"]') as Element)).toEqual(["编辑主页", "移除小组件"]);
  spy.mockRestore();
});

test("on a computer the home is its pages of widgets with no words over them, then the library with the plus after its apps; the Dock holds the passport, eight apps and 全部应用", async () => {
  const many = Array.from({ length: 9 }, (_, i) => entry(`app${i}`, `应用${i}`));
  const shelf = { icon: "p-shelves", color: "clay", error: undefined, for: [], desk: true };
  const looks: Looks = { ...LOOKS, ...Object.fromEntries(many.map((app) => [app.id, shelf])) };
  const box = await draw({ apps: [entry("plaza", "广场"), entry("events", "活动"), ...many], looks, wide: true });
  expect(box.querySelector(".pages")).toBeNull();
  const shelves = [...box.querySelectorAll(".shelves > .shelf:not(.library)")];
  expect(shelves.map((one) => one.querySelector("h2, .shelf-head"))).toEqual([null, null]);
  expect(shelves.map((one) => one.getAttribute("aria-label"))).toEqual(["第 1 页：活动", "第 2 页：分享"]);
  const placed = (one: Element): string[] =>
    [...one.querySelectorAll(".card-place")].map(
      (c) => `${c.querySelector("[data-card]")?.getAttribute("data-card")}:${c.getAttribute("data-shape")}`,
    );
  expect(shelves.map(placed)).toEqual([["events/next:large"], ["plaza/moments:large"]]);
  expect(box.querySelector(".shelves")?.lastElementChild?.className).toBe("shelf library");
  expect(box.querySelectorAll(".shelves .library .row").length).toBe(11);
  const grid = [...box.querySelectorAll(".shelves .library ul > li")];
  expect(grid).toHaveLength(12);
  expect(grid.at(-1)?.querySelector(".tile.add")?.getAttribute("title")).toBe("在工坊里装应用");
  const dock = [...box.querySelectorAll(".dock .tile-name")].map((name) => name.textContent);
  expect(dock).toEqual(["护照", "广场", "活动", "应用0", "应用1", "应用2", "应用3", "应用4", "应用5", "全部应用"]);
  expect([...box.querySelectorAll(".dots > .dot")].map((dot) => dot.getAttribute("aria-current"))).toEqual(["page", null, null]);
});

test("on a computer the mouse held on a page or a widget edits the home, and the click it ends in opens nothing; a finger held is left to the menu", async () => {
  const ui = cell<Ui>(UI);
  const box = await draw({ apps: HOME_APPS, ui, wide: true, stored: cell<HomeLayout | undefined>(DEFAULT_HOME) });
  await hold(box.querySelector(".card-place") as Element, 300);
  expect(ui.getSnapshot().editing).toBe(false);
  await hold(box.querySelector(".card-place") as Element, 500, "touch");
  expect(ui.getSnapshot().editing).toBe(false);

  await hold(box.querySelector(".card-place") as Element);
  expect(ui.getSnapshot().editing).toBe(true);
  expect(box.querySelector(".edit-bar")).not.toBeNull();
  await act(async () => box.querySelector(".shelf-grid")?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(ui.getSnapshot().editing).toBe(true);
  await act(async () => box.querySelector(".shelf-grid")?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(ui.getSnapshot().editing).toBe(false);

  await hold(box.querySelector(".shelf") as Element);
  expect(ui.getSnapshot().editing).toBe(true);
});

test("someone with no identity holds the computer's home with the mouse and nothing changes", async () => {
  const ui = cell<Ui>(UI);
  const box = await draw({ me: undefined, apps: HOME_APPS, ui, wide: true });
  await hold(box.querySelector(".shelf") as Element);
  expect(ui.getSnapshot().editing).toBe(false);
  expect(box.querySelector(".edit-bar")).toBeNull();
});

test("on a computer the menu of a page or a widget edits the home: a bar to add widgets, add a page, take off the page shown and finish", async () => {
  const kept: HomeLayout[] = [];
  const ui = cell<Ui>(UI);
  const stored = cell<HomeLayout | undefined>({
    pages: [
      { id: "events", widgets: ["events/next"] },
      { id: "mine", widgets: [] },
    ],
  });
  const box = await draw({ apps: HOME_APPS, ui, stored, wide: true, arrangeHome: (home) => void kept.push(home) });
  const titles = (): (string | null)[] =>
    [...box.querySelectorAll(".shelves > .shelf:not(.library)")].map((shelf) => shelf.getAttribute("aria-label"));
  expect(titles()).toEqual(["第 1 页：活动", "第 2 页：我的一页"]);
  expect(box.querySelector(".shelf-empty")?.textContent).toBe("这一页还空着在这里按右键，添加小组件");
  expect(box.querySelector(".edit-bar")).toBeNull();
  expect(box.querySelector(".me-slot")?.childElementCount).toBe(1);
  expect(box.querySelector(".remove-page")).toBeNull();

  expect(await menuOf(box.querySelector(".shelf") as Element)).toEqual(["添加小组件", "编辑主页", "加一页"]);
  await choose("编辑主页");
  expect(ui.getSnapshot().editing).toBe(true);
  const clicked = new MouseEvent("click", { bubbles: true, cancelable: true });
  await act(async () => box.querySelector(".card-place")?.dispatchEvent(clicked));
  expect(ui.getSnapshot().editing).toBe(true);
  expect(box.querySelector(".edit-bar .edit-hint")).toBeNull();
  expect([...(box.querySelector(".edit-bar")?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).toEqual([
    "添加小组件",
    "加一页",
    "编辑页面",
    "删掉这一页",
    "完成",
  ]);
  expect(titles()).toEqual(["第 1 页：活动", "第 2 页：我的一页"]);
  expect(box.querySelector(".shelf-empty")?.textContent).toBe("这一页还空着点上面的「添加小组件」，放你想看的");

  await act(async () => ui.set({ ...ui.getSnapshot(), page: 1 }));
  await act(async () => (box.querySelector(".edit-bar .remove-page") as HTMLButtonElement).click());
  expect(kept).toEqual([{ pages: [{ id: "events", widgets: ["events/next"] }] }]);
  await act(async () => ui.set({ ...ui.getSnapshot(), page: 0 }));
  await act(async () => (box.querySelector('[aria-label="移除接下来"]') as HTMLButtonElement).click());
  expect(kept[1]).toEqual({
    pages: [
      { id: "events", widgets: [] },
      { id: "mine", widgets: [] },
    ],
  });

  await act(async () => [...box.querySelectorAll<HTMLButtonElement>(".edit-bar button")][1]?.click());
  expect(kept[2]?.pages.map((page) => page.id)).toEqual(["events", "mine", "mine-2"]);
  await act(async () => (box.querySelector(".edit-bar .remove-page") as HTMLButtonElement).click());
  expect(kept[3]).toEqual({ pages: [{ id: "mine", widgets: [] }] });

  await act(async () => [...box.querySelectorAll<HTMLButtonElement>(".edit-bar button")].at(-1)?.click());
  expect(ui.getSnapshot().editing).toBe(false);

  expect(await menuOf(box.querySelector(".card-place") as Element)).toEqual(["编辑主页", "移除小组件"]);
  await choose("编辑主页");
  expect(ui.getSnapshot().editing).toBe(true);
  await act(async () => box.querySelector(".shelf-grid")?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(ui.getSnapshot().editing).toBe(false);
  await act(async () => ui.set({ ...UI, editing: true }));
  await act(async () => box.querySelector(".card-remove")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(ui.getSnapshot().editing).toBe(false);

  await act(async () => ui.set({ ...UI, page: 1 }));
  expect(await menuOf(box.querySelector(".shelf-empty") as Element)).toEqual(["添加小组件", "编辑主页", "加一页"]);
  await choose("添加小组件");
  expect(ui.getSnapshot()).toMatchObject({ editing: true, adding: true });
});

test("编辑页面 lists the pages with their widgets: a page turned off leaves the home and keeps its place, the last one shown stays, and the arrows move them", async () => {
  const stored = cell<HomeLayout | undefined>({
    pages: [
      { id: "events", widgets: ["events/next"] },
      { id: "share", widgets: ["plaza/moments"] },
      { id: "mine", widgets: [] },
    ],
  });
  const ui = cell<Ui>({ ...UI, editing: true });
  const animated: (boolean | undefined)[] = [];
  const arrangeHome = (home: HomeLayout, animate?: boolean): void => {
    animated.push(animate);
    stored.set(home);
  };
  const box = await draw({ apps: HOME_APPS, ui, stored, wide: true, arrangeHome });
  const titles = (): (string | null)[] =>
    [...box.querySelectorAll(".shelves > .shelf:not(.library)")].map((shelf) => shelf.getAttribute("aria-label"));
  await act(async () =>
    [...box.querySelectorAll<HTMLButtonElement>(".edit-bar button")].find((b) => b.textContent === "编辑页面")?.click(),
  );
  const rows = (): string[] =>
    [...document.querySelectorAll(".page-sheet .page-row")].map(
      (row) =>
        `${row.querySelector(".page-row-name")?.textContent}|${row.querySelector(".page-row-count")?.textContent}|${row.hasAttribute("data-hidden") ? "off" : "on"}`,
    );
  expect(rows()).toEqual(["活动|1 个小组件|on", "分享|1 个小组件|on", "我的一页|0 个小组件|on"]);
  const sheet = document.querySelector(".page-sheet") as HTMLElement;
  const by = (label: string): HTMLButtonElement => sheet.querySelector(`[aria-label="${label}"]`) as HTMLButtonElement;
  expect(by("把「活动」往前移").disabled).toBe(true);
  expect(by("把「我的一页」往后移").disabled).toBe(true);

  await act(async () => by("显示「分享」").click());
  expect(stored.getSnapshot()?.pages[1]).toEqual({ id: "share", widgets: ["plaza/moments"], hidden: true });
  expect(rows()[1]).toBe("分享|1 个小组件|off");
  expect(titles()).toEqual(["第 1 页：活动", "第 2 页：我的一页"]);

  await act(async () => by("显示「我的一页」").click());
  expect(by("显示「活动」").disabled).toBe(true);
  expect(titles()).toEqual(["第 1 页：活动"]);

  await act(async () => by("把「我的一页」往前移").click());
  expect(stored.getSnapshot()?.pages.map((page) => page.id)).toEqual(["events", "mine", "share"]);
  await act(async () => by("显示「分享」").click());
  expect(stored.getSnapshot()?.pages[2]).toEqual({ id: "share", widgets: ["plaza/moments"] });
  expect(titles()).toEqual(["第 1 页：活动", "第 2 页：分享"]);
  expect(animated).toEqual([false, false, false, false]);
});

test("on a phone the dots become one button while the home is edited, and it opens 编辑页面", async () => {
  const ui = cell<Ui>(UI);
  const box = await draw({ apps: HOME_APPS, ui });
  expect(box.querySelector(".dots-edit")).toBeNull();
  await act(async () => ui.set({ ...UI, editing: true }));
  expect(box.querySelectorAll(".dots > button")).toHaveLength(1);
  await act(async () => (box.querySelector(".dots-edit") as HTMLButtonElement).click());
  expect(document.querySelector(".page-sheet h2")?.textContent).toBe("编辑页面");
  expect(document.querySelectorAll(".page-sheet .page-row")).toHaveLength(3);
});

test("on a computer the arrows and the keys that turn the home's page turn it, and none turns it past the first or last", async () => {
  const turned: Element[] = [];
  const spy = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (this: HTMLElement) {
    turned.push(this);
  });
  const ui = cell<Ui>(UI);
  const turns = cell<Turn>({ n: 0, by: 0 });
  const box = await draw({ apps: [entry("plaza", "广场"), entry("events", "活动")], ui, turns, wide: true });
  const pages = [...(box.querySelector(".shelves")?.children ?? [])];
  turned.length = 0;
  expect(box.querySelector(".turn.back")).toBeNull();
  (box.querySelector(".turn.on") as HTMLButtonElement).click();
  await act(async () => turns.set({ n: 1, by: 1 }));
  await act(async () => turns.set({ n: 2, by: -1 }));
  expect(turned).toEqual([pages[1], pages[1]]);
  await act(async () => ui.set({ ...UI, page: 2 }));
  turned.length = 0;
  expect(box.querySelector(".turn.on")).toBeNull();
  await act(async () => turns.set({ n: 3, by: 1 }));
  expect(turned).toEqual([]);
  await act(async () => turns.set({ n: 4, by: -1 }));
  (box.querySelector(".turn.back") as HTMLButtonElement).click();
  expect(turned).toEqual([pages[1], pages[1]]);
  spy.mockRestore();
});

test("clicking a card with desk.quick opens the Quick-Look FLIP sheet, scales #desk, bypasses buttons and [data-no-quick], opens the full app, and animates reverse FLIP on close", async () => {
  const opened: string[] = [];
  const inlineClicks: string[] = [];
  const animations: { readonly keyframes: unknown; readonly options: unknown }[] = [];
  const proto = HTMLElement.prototype as HTMLElement & Record<string, unknown>;
  const prevAnimate = proto.animate;
  Object.assign(proto, {
    animate: (keyframes: unknown, options: unknown) => {
      animations.push({ keyframes, options });
      return { finished: Promise.resolve(), cancel: () => {} };
    },
  });
  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("ql-sheet")) return new DOMRect(400, 180, 640, 480);
    if (this.classList.contains("card-place")) return new DOMRect(80, 120, 300, 200);
    return new DOMRect(0, 0, 100, 40);
  });

  try {
    const box = await draw({
      wide: true,
      apps: HOME_APPS,
      quicks: new Set(["events/next"]),
      openApp: (id) => void opened.push(id),
      drawCard: (id) => (
        <div>
          <a className="card-link" href={`/${id}`}>
            查看
          </a>
          <a className="direct-link" href="/direct" data-no-quick="">
            直达
          </a>
          <button className="inline-btn" type="button" onClick={() => inlineClicks.push("play")}>
            播放
          </button>
        </div>
      ),
    });

    const eventsCard = box.querySelector<HTMLElement>('.card-place[data-id="events/next"]') as HTMLElement;
    const plazaCard = box.querySelector<HTMLElement>('.card-place[data-id="plaza/moments"]') as HTMLElement;
    expect(eventsCard.hasAttribute("data-quick")).toBe(true);
    expect(plazaCard.hasAttribute("data-quick")).toBe(false);

    await act(async () => (eventsCard.querySelector(".inline-btn") as HTMLButtonElement).click());
    expect(inlineClicks).toEqual(["play"]);
    expect(document.querySelector(".ql-sheet")).toBeNull();

    const directClick = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    await act(async () => eventsCard.querySelector(".direct-link")?.dispatchEvent(directClick));
    expect(directClick.defaultPrevented).toBe(false);
    expect(document.querySelector(".ql-sheet")).toBeNull();

    const linkClick = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    await act(async () => eventsCard.querySelector(".card-link")?.dispatchEvent(linkClick));
    expect(linkClick.defaultPrevented).toBe(true);
    expect(box.querySelector("#desk")?.hasAttribute("data-quick-open")).toBe(true);
    const sheet = document.querySelector(".ql-sheet");
    expect(sheet).not.toBeNull();
    expect(sheet?.querySelector(".ql-title")?.textContent).toBe("接下来");
    expect(sheet?.querySelector('[data-place="desk.quick"]')?.getAttribute("data-card")).toBe("events/next");
    expect(animations).toHaveLength(1);
    expect(animations[0]?.options).toMatchObject({ duration: 360 });

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(animations).toHaveLength(2);
    expect(animations[1]?.options).toMatchObject({ duration: 220 });
    await vi.waitFor(() => expect(document.querySelector(".ql-sheet")).toBeNull());
    expect(box.querySelector("#desk")?.hasAttribute("data-quick-open")).toBe(false);

    await act(async () =>
      eventsCard.querySelector(".card-link")?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })),
    );
    const openFull = document.querySelector<HTMLButtonElement>(".ql-open-app");
    expect(openFull?.textContent).toBe("打开活动 ↗");
    await act(async () => openFull?.click());
    expect(opened).toEqual(["id-events"]);
    expect(document.querySelector(".ql-sheet")).toBeNull();
  } finally {
    rectSpy.mockRestore();
    if (prevAnimate === undefined) Reflect.deleteProperty(proto, "animate");
    else proto.animate = prevAnimate;
  }
});

test("pointer movement tracks radial sheen on cards and parabolic magnification up to 1.24x on the computer Dock", async () => {
  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("card-place")) return new DOMRect(100, 50, 280, 180);
    if (this.classList.contains("tile")) return new DOMRect(300, 800, 64, 64);
    return new DOMRect(0, 0, 100, 40);
  });
  try {
    const box = await draw({ wide: true, apps: HOME_APPS });
    const card = box.querySelector<HTMLElement>(".card-place") as HTMLElement;
    await act(async () => {
      card.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse", clientX: 160, clientY: 95 }));
    });
    expect(card.style.getPropertyValue("--mx")).toBe("60px");
    expect(card.style.getPropertyValue("--my")).toBe("45px");

    const dock = box.querySelector<HTMLElement>(".dock") as HTMLElement;
    const firstMark = dock.querySelector<HTMLElement>(".tile .tile-mark") as HTMLElement;
    await act(async () => {
      dock.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse", clientX: 332, clientY: 820 }));
    });
    expect(firstMark.style.getPropertyValue("--ds")).toBe("1.240");
    await act(async () => {
      dock.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse", relatedTarget: document.body }));
    });
    expect(firstMark.style.getPropertyValue("--ds")).toBe("");
  } finally {
    rectSpy.mockRestore();
  }
});

test("long-pressing an app tile on phone enters editing and drags to reorder in one gesture, and computer Dock tiles long-press drag while keeping trailing apps", async () => {
  vi.useFakeTimers();
  const arrangedPhone: [readonly string[], boolean | undefined][] = [];
  const openedPhone: string[] = [];
  const ui = cell<Ui>(UI);
  const threeApps = [entry("events", "活动"), entry("archive", "档案馆"), entry("plaza", "广场")];
  const box = await draw({
    apps: threeApps,
    ui,
    openApp: (id) => void openedPhone.push(id),
    arrangeApps: (order, animate) => void arrangedPhone.push([order, animate]),
  });
  const phoneTile = (id: string): HTMLElement => box.querySelector(`.pages .tile-place[data-app-id="${id}"]`) as HTMLElement;
  let hoverTarget: HTMLElement | undefined;
  Object.assign(document, { elementsFromPoint: () => (hoverTarget ? [hoverTarget] : []) });
  try {
    await act(async () => pointer("pointerdown", phoneTile("id-plaza"), 200, 300));
    await act(async () => {
      vi.advanceTimersByTime(520);
    });
    expect(ui.getSnapshot().editing).toBe(true);
    expect(phoneTile("id-plaza").hasAttribute("data-held")).toBe(true);
    hoverTarget = phoneTile("id-events");
    await act(async () => pointer("pointermove", phoneTile("id-plaza"), 40, 300));
    expect(phoneTile("id-plaza").hasAttribute("data-dragging")).toBe(true);
    expect([...box.querySelectorAll(".pages .tile-place")].map((el) => el.getAttribute("data-app-id"))).toEqual([
      "id-plaza",
      "id-events",
      "id-archive",
    ]);
    await act(async () => pointer("pointerup", phoneTile("id-plaza"), 40, 300));
    expect(arrangedPhone).toEqual([[["id-plaza", "id-events", "id-archive"], false]]);
    expect(openedPhone).toEqual([]);
  } finally {
    vi.useRealTimers();
    Reflect.deleteProperty(document, "elementsFromPoint");
  }

  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();

  vi.useFakeTimers();
  const arrangedDock: [readonly string[], boolean | undefined][] = [];
  const openedDock: string[] = [];
  const extraLooks: Looks = Object.fromEntries(
    Array.from({ length: 10 }, (_, idx) => [`id-app${idx}`, { icon: "p-theatre", color: "blue", error: undefined, for: [], desk: true }]),
  );
  const tenApps = Array.from({ length: 10 }, (_, idx) => entry(`app${idx}`, `应用${idx}`));
  const wideBox = await draw({
    wide: true,
    apps: tenApps,
    looks: extraLooks,
    openApp: (id) => void openedDock.push(id),
    arrangeApps: (order, animate) => void arrangedDock.push([order, animate]),
  });
  const dockTile = (id: string): HTMLElement => wideBox.querySelector(`.dock .tile-place[data-app-id="${id}"]`) as HTMLElement;
  let dockHover: HTMLElement | undefined;
  Object.assign(document, { elementsFromPoint: () => (dockHover ? [dockHover] : []) });
  try {
    await act(async () => dockTile("id-app1").querySelector<HTMLButtonElement>(".tile")?.click());
    expect(openedDock).toEqual(["id-app1"]);

    await act(async () => pointer("pointerdown", dockTile("id-app2"), 260, 820));
    await act(async () => {
      vi.advanceTimersByTime(340);
    });
    expect(dockTile("id-app2").hasAttribute("data-held")).toBe(true);
    dockHover = dockTile("id-app0");
    await act(async () => pointer("pointermove", dockTile("id-app2"), 120, 820));
    expect(wideBox.querySelector(".dock")?.hasAttribute("data-dock-dragging")).toBe(true);
    expect([...wideBox.querySelectorAll(".dock .tile-place")].map((el) => el.getAttribute("data-app-id")).slice(0, 3)).toEqual([
      "id-app2",
      "id-app0",
      "id-app1",
    ]);
    await act(async () => pointer("pointerup", dockTile("id-app2"), 120, 820));
    expect(arrangedDock).toEqual([
      [["id-app2", "id-app0", "id-app1", "id-app3", "id-app4", "id-app5", "id-app6", "id-app7", "id-app8", "id-app9"], false],
    ]);
    await act(async () => dockTile("id-app2").querySelector<HTMLButtonElement>(".tile")?.click());
    expect(openedDock).toEqual(["id-app1"]);
  } finally {
    vi.useRealTimers();
    Reflect.deleteProperty(document, "elementsFromPoint");
  }
});
