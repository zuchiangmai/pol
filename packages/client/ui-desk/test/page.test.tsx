// @vitest-environment happy-dom

import { type Cell, cell, type Source } from "@pol/app-kit";
import { v } from "@pol/contract/view";
import { domain } from "@pol/locale/words";
import type { AppEntry, CityNow, Me, TileNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, type ReactNode, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { NowFeed } from "../src/client/now-rules.ts";
import type { Turn } from "../src/client/page.tsx";
import type { Looks, Widget } from "../src/desk.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { DeskPage } = await import("../src/client/page.tsx");
const { WideDeskPage } = await import("../src/client/wide.tsx");
const { NowPage } = await import("../src/client/now.tsx");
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
  readonly widgets?: readonly Widget[];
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
  readonly now?: NowFeed;
  readonly home?: "now";
}

interface Ui {
  readonly page: number;
  readonly query: string;
}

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
  const ui = setup.ui ?? cell<Ui>({ page: 0, query: "" });
  const renderFactorySlot = ((name: string): ReactNode => <i data-factory={name} />) as unknown as Props["renderFactorySlot"];
  const renderSlot: Props["renderSlot"] = (name, owner, opts) => (
    <i data-place={name} data-card={opts?.entryKey} data-size={sizeIn(owner)} />
  );
  const Home = setup.home === "now" ? NowPage : setup.wide ? WideDeskPage : DeskPage;
  await act(async () =>
    root?.render(
      <Home
        {...kit}
        renderSlot={renderSlot}
        renderFactorySlot={renderFactorySlot}
        sub=""
        useLooks={hookOf(setup.looks ?? LOOKS)}
        useWidgets={hookOf(setup.widgets ?? [])}
        useCanLogin={hookOf(setup.canLogin ?? true)}
        useTurns={hookOf(setup.turns ?? cell<Turn>({ n: 0, by: 0 }))}
        useNow={hookOf<NowFeed>(setup.now ?? { ready: false, at: 0, happenings: [], blocks: [] })}
        useStore={hookOf(ui)}
        actions={{
          setPage: (page) => ui.set({ ...ui.getSnapshot(), page }),
          setQuery: (query) => ui.set({ ...ui.getSnapshot(), query }),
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
  const ui = cell<Ui>({ page: 0, query: "" });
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
  await act(async () => ui.set({ page: 2, query: "" }));
  expect(dots.map((dot) => dot.getAttribute("aria-current"))).toEqual([null, null, "page"]);
});

test("the library lists the apps that have a tile by what each is called, narrows to what is searched for, and opens one", async () => {
  const ui = cell<Ui>({ page: 0, query: "" });
  const openApp = vi.fn();
  const apps = [entry("events", "活动"), entry("archive", "档案馆"), entry("live", "现场"), entry("plaza", "广场", false)];
  const box = await draw({ apps, ui, openApp });
  expect(box.querySelector(".library > h2")?.textContent).toBe("全部应用");
  expect(listed(box)).toEqual(["档案馆", "活动"]);
  const search = box.querySelector<HTMLInputElement>('.library input[type="search"]') as HTMLInputElement;
  expect(search.getAttribute("aria-label")).toBe("搜索应用");

  await act(async () => ui.set({ page: 0, query: "活" }));
  expect(search.value).toBe("活");
  expect(listed(box)).toEqual(["活动"]);
  await act(async () => (box.querySelector(".library .row") as HTMLButtonElement).click());
  expect(openApp.mock.calls).toEqual([["id-events"]]);

  await act(async () => ui.set({ page: 0, query: "nothing" }));
  expect(listed(box)).toEqual([]);
  expect(box.querySelector(".library > p")?.textContent).toBe("没有找到应用");
});

test("the city's button stands in the top; someone signed in has their mark, which opens their sheet, and what apps draw; someone with no identity has 登录", async () => {
  const widgets: Widget[] = [{ key: "weather#0", plugin: "weather", view: v("p", { class: "weather" }, "晴") }];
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
  [...box.querySelectorAll(".pages .card-place")].map(
    (place) => `${place.querySelector("[data-card]")?.getAttribute("data-card")}:${place.getAttribute("data-size")}`,
  );

test("someone signed in has a place for each card before the tiles, at its size, drawn by its app; the app keeps its tile", async () => {
  const opened: string[] = [];
  const box = await draw({
    apps: [entry("events", "活动"), entry("archive", "档案馆"), entry("plaza", "广场")],
    openApp: (id) => void opened.push(id),
  });
  expect(cards(box)).toEqual(["plaza:medium", "events:small"]);
  expect(box.querySelector(".card-place [data-card]")?.getAttribute("data-place")).toBe("desk.card");
  expect(box.querySelector(".card-place [data-card]")?.getAttribute("data-size")).toBe("medium");
  expect(box.querySelector(".card-place .card-face")?.className).toBe("card-face p-orchestra");
  expect(names(box)).toEqual(["护照", "活动", "档案馆", "广场", "添加应用"]);
  const first = box.querySelector(".pages .page")?.firstElementChild;
  expect(first?.className).toBe("card-place");

  (box.querySelector(".card-place .card-name") as HTMLButtonElement).click();
  expect(opened).toEqual(["id-plaza"]);
});

test("someone with no identity has no cards; an app that failed, one another publisher made, and one turned off have none", async () => {
  const apps = [entry("events", "活动"), entry("plaza", "广场")];
  expect(cards(await draw({ me: undefined, apps }))).toEqual([]);
  act(() => root?.unmount());

  const failed: Looks = { ...LOOKS, "id-plaza": { icon: "p-orchestra", color: "blue", error: "boom", for: [], desk: true } };
  expect(cards(await draw({ apps, looks: failed }))).toEqual(["events:small"]);
  act(() => root?.unmount());

  const theirs: AppEntry = { ...entry("plaza", "广场"), publisher: "did:zu:someone" };
  expect(cards(await draw({ apps: [theirs, entry("events", "活动", false)] }))).toEqual([]);
});

test("cards take their cells of a page: with two cards and a full page of tiles, the tiles left over go to the next page", async () => {
  const many = Array.from({ length: 12 }, (_, i) => entry(`app${i}`, `应用${i}`));
  const shelf = { icon: "p-shelves", color: "clay", error: undefined, for: [], desk: true };
  const looks: Looks = { ...LOOKS, ...Object.fromEntries(many.map((app) => [app.id, shelf])) };
  const box = await draw({ apps: [entry("plaza", "广场"), entry("events", "活动"), ...many], looks });
  const pages = [...box.querySelectorAll(".pages .page:not(.library)")];
  expect(pages.map((page) => page.querySelectorAll(".card-place").length)).toEqual([2, 0]);
  expect(pages.map((page) => page.querySelectorAll(".tile").length)).toEqual([12, 4]);
});

test("on a computer the home is pages of cards shelf by shelf, then the library with the plus after its apps; the Dock holds the passport, eight apps and 全部应用", async () => {
  const many = Array.from({ length: 9 }, (_, i) => entry(`app${i}`, `应用${i}`));
  const shelf = { icon: "p-shelves", color: "clay", error: undefined, for: [], desk: true };
  const looks: Looks = { ...LOOKS, ...Object.fromEntries(many.map((app) => [app.id, shelf])) };
  const box = await draw({ apps: [entry("plaza", "广场"), entry("events", "活动"), ...many], looks, wide: true });
  expect(box.querySelector(".pages")).toBeNull();
  const shelves = [...box.querySelectorAll(".shelves > .shelf:not(.library)")];
  expect(shelves.map((one) => one.querySelector("h2")?.textContent)).toEqual(["活动", "分享"]);
  expect(shelves.map((one) => one.getAttribute("aria-label"))).toEqual(["第 1 页：活动", "第 2 页：分享"]);
  const placed = (one: Element): string[] =>
    [...one.querySelectorAll("[data-card]")].map((c) => `${c.getAttribute("data-card")}:${c.getAttribute("data-size")}`);
  expect(shelves.map(placed)).toEqual([["events:large"], ["plaza:large"]]);
  expect(box.querySelector(".shelves")?.lastElementChild?.className).toBe("shelf library");
  expect(box.querySelectorAll(".shelves .library .row").length).toBe(11);
  const grid = [...box.querySelectorAll(".shelves .library ul > li")];
  expect(grid).toHaveLength(12);
  expect(grid.at(-1)?.querySelector(".tile.add")?.getAttribute("title")).toBe("在工坊里装应用");
  const dock = [...box.querySelectorAll(".dock .tile-name")].map((name) => name.textContent);
  expect(dock).toEqual(["护照", "广场", "活动", "应用0", "应用1", "应用2", "应用3", "应用4", "应用5", "全部应用"]);
  expect([...box.querySelectorAll(".dots > .dot")].map((dot) => dot.getAttribute("aria-current"))).toEqual(["page", null, null]);
});

test("on a computer the arrows and the keys that turn the home's page turn it, and none turns it past the first or last", async () => {
  const turned: Element[] = [];
  const spy = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (this: HTMLElement) {
    turned.push(this);
  });
  const ui = cell<Ui>({ page: 0, query: "" });
  const turns = cell<Turn>({ n: 0, by: 0 });
  const box = await draw({ apps: [entry("plaza", "广场"), entry("events", "活动")], ui, turns, wide: true });
  const pages = [...(box.querySelector(".shelves")?.children ?? [])];
  turned.length = 0;
  expect(box.querySelector(".turn.back")).toBeNull();
  (box.querySelector(".turn.on") as HTMLButtonElement).click();
  await act(async () => turns.set({ n: 1, by: 1 }));
  await act(async () => turns.set({ n: 2, by: -1 }));
  expect(turned).toEqual([pages[1], pages[1]]);
  await act(async () => ui.set({ page: 2, query: "" }));
  turned.length = 0;
  expect(box.querySelector(".turn.on")).toBeNull();
  await act(async () => turns.set({ n: 3, by: 1 }));
  expect(turned).toEqual([]);
  await act(async () => turns.set({ n: 4, by: -1 }));
  (box.querySelector(".turn.back") as HTMLButtonElement).click();
  expect(turned).toEqual([pages[1], pages[1]]);
  spy.mockRestore();
});

test("此刻 draws the event under way, the sign-ups waiting, what comes next and what is new, and each leads to its page", async () => {
  const H = 3_600_000;
  const at = new Date(2026, 11, 4, 20, 12).getTime();
  const happening = (key: string, start: number, end: number, more: object = {}) => ({
    ref: `did:zu:ada~${key}`,
    host: "did:zu:ada",
    key,
    at: 0,
    body: { title: key, start, end, place: "中庭", about: "" },
    standing: "on" as const,
    why: undefined,
    joined: ["did:zu:b", "did:zu:c"],
    seen: ["did:zu:b"],
    hosts: ["did:zu:ada"],
    ...more,
  });
  const go = vi.fn();
  const box = await draw({
    home: "now",
    go,
    now: {
      ready: true,
      at,
      happenings: [
        happening("读书会", at - H, at + H),
        happening("工作坊", at + 18 * H, at + 20 * H, { approved: ["did:zu:b"], pending: ["did:zu:c"] }),
      ],
      blocks: [{ id: "x", title: "周二晚谈的文字稿", at: at - 2 * H, kind: "text" }],
    },
  });
  const live = box.querySelector<HTMLButtonElement>("#desk-now .nw-live");
  expect(live?.textContent).toContain("读书会");
  expect([...(live?.querySelectorAll(".nw-stat") ?? [])].map((s) => s.textContent)).toEqual(["2人报名", "1人到场", "60分钟后结束"]);
  expect(box.querySelector("#desk-now .nw-num")?.textContent).toContain("1待审批");
  expect(box.querySelector("#desk-now .nw-next")?.textContent).toContain("明天");
  expect(box.querySelector("#desk-now .nw-fresh")?.textContent).toContain("档案馆 · 2 小时前");
  expect(box.querySelector("#desk-now .nw-clock")?.textContent).toBe("12 月 4 日 周五 20:12");
  expect([...box.querySelectorAll("#desk-now .nw-apps .nw-cell")].map((c) => c.textContent)).toEqual([
    "护照",
    "活动",
    "档案馆",
    "添加应用",
  ]);
  live?.click();
  box.querySelector<HTMLButtonElement>("#desk-now .nw-num")?.click();
  expect(go.mock.calls).toEqual([["/events/did:zu:ada~读书会"], ["/events/did:zu:ada~工作坊/manage/guests/pending"]]);
});

test("此刻 says there is nothing coming up once the calendar has been read and holds nothing", async () => {
  const box = await draw({ home: "now", now: { ready: true, at: Date.UTC(2026, 11, 4), happenings: [], blocks: [] } });
  expect(box.querySelector("#desk-now .nw-quiet")?.textContent).toBe("近期没有活动");
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  const unread = await draw({ home: "now" });
  expect(unread.querySelector("#desk-now .nw-quiet")).toBeNull();
});
