// @vitest-environment happy-dom

import { type Cell, cell, type Tile } from "@pol/app-kit";
import type { AppStatus, HomeLayout } from "@pol/apps";
import { guarded } from "@pol/boot/sandbox";
import { v } from "@pol/contract/view";
import * as locale from "@pol/locale";
import { type Framed, framed, viewport } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import * as desk from "@pol/ui-desk/client";
import { MISSING_PAGE } from "@pol/ui-layout";
import * as theme from "@pol/ui-theme";
import { ViewService } from "@pol/views";
import { Context, type Fiber } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as widgets from "../src/client/index.ts";
import { CARDS } from "../src/client/themes.ts";
import { mountPages } from "./navigation.ts";

const THEMES = { pages: CARDS, classic: "pol.classic", now: "pol.now" } as const;

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const ME = "did:zu:ada-0000000001";

const status = (name: string, title: string, icon: string): AppStatus =>
  ({ id: `id-${name}`, name, title, publisher: "pol", byDefault: true, icon, color: "rose", enabled: true, error: undefined }) as AppStatus;

let root: Context;
let frame: Framed;
let deskRow: Fiber;
let row: Fiber;
let apps: AppStatus[];
let arranged: HomeLayout | undefined;
let appOrder: readonly string[] = [];
const kept: HomeLayout[] = [];
const keptOrder: (readonly string[])[] = [];

beforeEach(async () => {
  viewport("phone");
  apps = [status("events", "活动", "p-theatre"), status("archive", "档案馆", "p-shelves")];
  root = new Context();
  await root.use(ViewService, { open: ["home.apps"] });
  await root.use(renderer);
  await root.use(locale);
  await root.use(theme);
  root.provide("apps");
  arranged = undefined;
  appOrder = [];
  kept.length = 0;
  keptOrder.length = 0;
  root.set("apps", {
    list: () => apps,
    installed: (id: string) => apps.find((a) => a.id === id),
    arrangement: () => (arranged || appOrder.length > 0 ? { at: 1, order: appOrder, ...(arranged ? { home: arranged } : {}) } : undefined),
    arrangeHome: (home: HomeLayout) => void kept.push(home),
    arrange: (order: readonly string[]) => {
      appOrder = order;
      keptOrder.push(order);
    },
  });
  root.provide("keys");
  root.set("keys", { did: () => ME });
  frame = await framed(root, { city: "did:zu:city", label: "测试城" });
  mountPages(root);
  deskRow = root.use(desk, { now: true });
  await deskRow;
  row = root.use(widgets);
  await row;
});

afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

const tile = (name: string): HTMLButtonElement | null =>
  [...frame.box.querySelectorAll<HTMLButtonElement>("#desk .pages .tile")].find(
    (t) => t.querySelector(".tile-name")?.textContent === name,
  ) ?? null;

test("the row registers the desktop at / and its page under shell.home in main; its tiles open their apps", async () => {
  expect(root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "shell.home")).toBe(true);
  root.layout.go("/");
  expect(root.layout.panelInfo.getSnapshot()).toMatchObject({ activePanelId: "shell.home" });
  await vi.waitFor(() => expect(tile("活动")).not.toBeNull(), { timeout: 5000 });
  expect([...frame.box.querySelectorAll("#desk .pages .tile-name")].map((s) => s.textContent)).toEqual([
    "护照",
    "活动",
    "档案馆",
    "添加应用",
  ]);

  (tile("活动") as HTMLButtonElement).click();
  expect(root.layout.panelInfo.getSnapshot().path).toBe("/events");
});

test("what a model says on its tile reaches its app's tile through useTile, and goes with the app", async () => {
  const said: Cell<Tile> = cell<Tile>({ waiting: 2, label: "2 人待审批" });
  const running = root.use(guarded({ apply: (c: Context) => void c.provide("model.events", { sources: {}, tile: said }) }, "events"));
  await running;
  root.layout.go("/");
  await vi.waitFor(() => expect(tile("活动")?.querySelector(".tile-count")?.textContent).toBe("2"), { timeout: 5000 });
  expect(tile("活动")?.getAttribute("aria-label")).toBe("活动：2 人待审批");
  const archive = tile("档案馆");

  said.set({ unread: true });
  await vi.waitFor(() => expect(tile("活动")?.querySelector(".tile-dot")).not.toBeNull());
  expect(tile("档案馆")).toBe(archive);

  await running.dispose();
  await vi.waitFor(() => expect(tile("活动")?.querySelector(".tile-dot")).toBeNull());
});

test("the city's button, ui-city's Component Factory, stands in the desktop's top", async () => {
  root.layout.go("/");
  await vi.waitFor(() => expect(frame.box.querySelector("#desk .top > .city-btn span")?.textContent).toBe("测试城"), { timeout: 5000 });
  expect(frame.box.querySelector("#desk .top > .city-btn + .me-slot")).not.toBeNull();
});

test("what an app draws into home.apps is drawn on the desktop, and drawn again after its callback", async () => {
  let presses = 0;
  await root.use({
    name: "counter",
    inject: ["views"],
    apply: (c: Context) =>
      void c.views.register("home.apps", () =>
        v(
          "button",
          {
            class: "press",
            onClick: () => {
              presses += 1;
            },
          },
          `按了 ${presses} 次`,
        ),
      ),
  });
  root.layout.go("/");
  await vi.waitFor(() => expect(frame.box.querySelector("#desk .widgets .press")?.textContent).toBe("按了 0 次"), { timeout: 5000 });
  (frame.box.querySelector("#desk .widgets .press") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(frame.box.querySelector("#desk .widgets .press")?.textContent).toBe("按了 1 次"));
});

test("home contributions stay interactive through theme switches and leave with their owner", async () => {
  root.layout.go("/");
  let presses = 0;
  const owner = root.use({
    name: "late-widget",
    inject: ["views"],
    apply: (ctx: Context) => {
      ctx.views.register("home.apps", () =>
        v(
          "button",
          {
            class: "late-widget",
            onClick: () => {
              presses += 1;
            },
          },
          `Tap ${presses}`,
        ),
      );
    },
  });
  await owner;
  for (const [theme, selector] of [
    [THEMES.pages, "#desk"],
    [THEMES.classic, "#desk-classic"],
    [THEMES.now, "#desk-now"],
  ] as const) {
    expect(root.theme.choose(theme)).toBe(true);
    const button = () => frame.box.querySelector<HTMLButtonElement>(`${selector} .late-widget`);
    await vi.waitFor(() => expect(button()?.textContent).toBe(`Tap ${presses}`), { timeout: 2000 });
    expect(frame.box.querySelectorAll(".late-widget")).toHaveLength(1);
    button()?.click();
    await vi.waitFor(() => expect(button()?.textContent).toBe(`Tap ${presses}`));
  }
  expect(presses).toBe(3);
  await owner.dispose();
  await vi.waitFor(() => expect(frame.box.querySelector(".late-widget")).toBeNull());
  root.theme.choose(THEMES.pages);
  localStorage.removeItem("pol.theme");
});

test("every home shows mounted page art and applies a replacement's icon, title and destination", async () => {
  const mount = (custom: boolean) =>
    root.use({
      name: "late-page",
      inject: ["layout"],
      apply: (ctx: Context) => {
        ctx.layout.page({
          key: "journal",
          exact: [custom ? "/replacement" : "/journal"],
          title: () => (custom ? "New Journal" : "Journal"),
          navigation: {
            order: 12,
            desk: "tile",
            picture: custom ? { app: { icon: "i-gear", color: "green" } } : { art: "stele" },
          },
        });
      },
    });
  const item = (name: string) => [...frame.box.querySelectorAll<HTMLButtonElement>("button.tile")].find((el) => el.textContent === name);
  for (const theme of [THEMES.pages, THEMES.classic, THEMES.now]) {
    root.layout.go("/");
    expect(root.theme.choose(theme)).toBe(true);
    const first = mount(false);
    await first;
    await vi.waitFor(() => expect(item("Journal")?.querySelector("use")?.getAttribute("href")).toBe("#p-stele"), { timeout: 2000 });
    item("Journal")?.click();
    expect(root.layout.panelInfo.getSnapshot().path).toBe("/journal");
    root.layout.go("/");
    await first.dispose();
    const next = mount(true);
    await next;
    await vi.waitFor(() => expect(item("New Journal")?.querySelector("use")?.getAttribute("href")).toBe("#i-gear"));
    expect(item("Journal")).toBeUndefined();
    item("New Journal")?.click();
    expect(root.layout.panelInfo.getSnapshot().path).toBe("/replacement");
    root.layout.go("/");
    await next.dispose();
    await vi.waitFor(() => expect(item("New Journal")).toBeUndefined());
  }
  root.theme.choose(THEMES.pages);
  localStorage.removeItem("pol.theme");
});

test("pointerdown on an app tile activates the app before click fires", async () => {
  const warmed: string[] = [];
  const activated: string[] = [];
  root.set("apps", {
    list: () => apps,
    installed: (id: string) => apps.find((a) => a.id === id),
    arrangement: () => undefined,
    warm: (id: string) => void warmed.push(id),
    activate: async (id: string) => void activated.push(id),
  });
  root.layout.go("/");
  await vi.waitFor(() => expect(tile("活动")).not.toBeNull(), { timeout: 5000 });
  const btn = tile("活动") as HTMLButtonElement;
  btn.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  expect(warmed).toEqual(["id-events"]);
  expect(activated).toEqual([]);
  btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  expect(activated).toEqual(["id-events"]);
});

test("when the desk's row unloads, the home of cards goes with it: the desktop, its entry in main and its address", async () => {
  root.layout.go("/");
  await vi.waitFor(() => expect(frame.box.querySelector("#desk")).not.toBeNull(), { timeout: 5000 });
  await deskRow.dispose();
  await vi.waitFor(() => expect(frame.box.querySelector("#desk")).toBeNull());
  expect(root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "shell.home")).toBe(false);
  expect(root.layout.entriesAt(root.layout.panelInfo.getSnapshot())).toEqual([{ key: MISSING_PAGE, sub: "" }]);
});

const widgetOf = (c: Context, id: string, shape: "large" | "small", page?: "events" | "city") =>
  c.slots.inject("desk.widget", () =>
    c.slots.register(
      {
        name: "desk.widget",
        id,
        label: () => "接下来",
        order: 0,
        inject: () => ({ widget: { shape, what: () => "全城接下来的活动", ...(page ? { page } : {}) } }),
      },
      ({ size, mark, name }) => <b className="said">{`${size} ${mark.icon} ${name}`}</b>,
    ),
  );

test("a widget an app registers into desk.widget is drawn on its page at its shape's size, and goes with the app", async () => {
  const filling = root.use({
    name: "events-widget",
    inject: ["slots"],
    apply: (c: Context) => void widgetOf(c, "events/next", "large", "events"),
  });
  await filling;
  root.layout.go("/");
  const said = (): Element | null => frame.box.querySelector('#desk .card-place[data-shape="large"] .card-face .said');
  await vi.waitFor(() => expect(said()?.textContent).toBe("large p-theatre 接下来"), { timeout: 5000 });
  expect(frame.box.querySelector('#desk .pages > .page[aria-label="第 1 页：活动"] .card-place')?.textContent).toBe(
    "large p-theatre 接下来",
  );
  expect(tile("活动")).not.toBeNull();

  await filling.dispose();
  await vi.waitFor(() => expect(said()).toBeNull());
  expect(root.slots.entriesOfSlot("desk.widget").map((entry) => entry.options.id)).toEqual(["city/about"]);
});

test("a mounted page supplies its tile and widget mark to the open desk until it unloads", async () => {
  root.layout.go("/");
  const card = () => frame.box.querySelector('#desk .card-place[data-id="journal/entry"] .said');
  await root.use({
    name: "journal-widget",
    inject: ["slots"],
    apply: (ctx: Context) => void widgetOf(ctx, "journal/entry", "large", "events"),
  });
  await vi.waitFor(() => expect(tile("活动")).not.toBeNull());
  expect(card()).toBeNull();
  const mount = () =>
    root.use({
      name: "journal-page",
      inject: ["layout"],
      apply: (ctx: Context) => {
        const mark = { icon: "p-shelves", color: "blue" };
        ctx.layout.page({
          key: "journal",
          exact: ["/journal"],
          title: () => "Journal",
          navigation: { order: 30, desk: "tile", picture: { app: mark }, widget: { name: "journal", mark } },
        });
      },
    });
  const first = mount();
  await first;
  await vi.waitFor(() => expect(card()?.textContent).toContain("p-shelves"));
  expect(tile("Journal")).not.toBeNull();
  await first.dispose();
  await vi.waitFor(() => expect(card()).toBeNull());
  expect(tile("Journal")).toBeNull();
  await mount();
  await vi.waitFor(() => expect(card()?.textContent).toContain("p-shelves"));
  tile("Journal")?.click();
  expect(root.layout.panelInfo.getSnapshot().path).toBe("/journal");
});

test("a widget whose ID or face is not a widget's is left out", async () => {
  await root.use({
    name: "odd-widget",
    inject: ["slots"],
    apply: (c: Context) => {
      widgetOf(c, "no-slash", "small", "city");
      c.slots.inject("desk.widget", () =>
        c.slots.register({ name: "desk.widget", id: "events/odd", inject: () => ({ widget: { shape: "huge" } }) }, () => (
          <b className="said" />
        )),
      );
    },
  });
  root.layout.go("/");
  await vi.waitFor(() => expect(tile("活动")).not.toBeNull(), { timeout: 5000 });
  expect([...frame.box.querySelectorAll("#desk .card-place")].map((el) => el.getAttribute("data-id"))).toEqual(["city/about"]);
  expect(root.slots.entriesOfSlot("desk.widget")).toHaveLength(3);
});

test("city/about follows the visible apps while the guide is open, even if the enabled count is unchanged", async () => {
  root.layout.go("/");
  const chips = () => [...frame.box.querySelectorAll(".ac-chip")].map((chip) => chip.getAttribute("href"));
  await vi.waitFor(() => expect(chips()).toEqual(["/events"]));
  frame.box.querySelector<HTMLElement>(".ac-chip")?.click();
  const pills = () => [...document.querySelectorAll(".ac-q-nav-pill")].map((btn) => btn.textContent);
  await vi.waitFor(() => expect(pills()).toHaveLength(1));
  apps = [
    { ...status("events", "活动", "p-theatre"), enabled: false },
    status("spaces", "空间", "p-theatre"),
    { ...status("plaza", "广场", "p-theatre"), for: ["resident"] },
  ];
  root.emit("apps/changed");
  await vi.waitFor(() => expect(chips()).toEqual(["/spaces"]));
  expect(pills()).toHaveLength(1);
  expect(document.querySelectorAll("button.ac-q-card")).toHaveLength(1);
  apps = [];
  root.emit("apps/changed");
  await vi.waitFor(() => expect(pills()).toHaveLength(0));
  expect(chips()).toHaveLength(0);
  expect(document.querySelectorAll(".ac-q-tab")).toHaveLength(1);
  expect(document.querySelector(".ac-q-panel")?.textContent).toContain("did:zu");
});

test("city/about stands on Page 1 with the city's name, standing and chips, and opens the 3-tab City Guide quick-look sheet", async () => {
  apps.push(status("spaces", "空间", "p-theatre"), status("plaza", "广场", "p-theatre"));
  root.emit("apps/changed");
  root.layout.go("/");
  const aboutCard = (): HTMLElement | null => frame.box.querySelector('#desk .card-place[data-id="city/about"]');
  await vi.waitFor(() => expect(aboutCard()).not.toBeNull(), { timeout: 5000 });
  expect(aboutCard()?.querySelector(".dc-head-title")?.textContent).toBe("了解 测试城");
  expect([...(aboutCard()?.querySelectorAll(".ac-chip") ?? [])].map((el) => el.textContent)).toEqual([
    "开放日程",
    "公共空间",
    "运作方式 →",
  ]);

  aboutCard()?.querySelector<HTMLElement>(".ac-chip")?.click();
  await vi.waitFor(() => expect(document.querySelector('.ql-layer[data-widget="city/about"] .ql-sheet')).not.toBeNull());
  const sheet = document.querySelector('.ql-layer[data-widget="city/about"] .ql-sheet') as HTMLElement;
  expect(sheet.querySelector(".ac-q-name")?.textContent).toBe("测试城");
  const tabs = [...sheet.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  expect(tabs.map((tab) => tab.textContent)).toEqual(["概览", "参与", "本地优先"]);
  tabs[2]?.click();
  await vi.waitFor(() => expect(sheet.textContent).toContain("did:zu"));

  const plazaPill = [...sheet.querySelectorAll<HTMLButtonElement>(".ac-q-nav-pill")].find((btn) => btn.textContent?.includes("广场"));
  plazaPill?.click();
  await vi.waitFor(() => expect(document.querySelector(".ql-sheet")).toBeNull());
  expect(root.layout.panelInfo.getSnapshot().path).toBe("/plaza");
});

test("a widget that may be set is drawn showing what the person chose for it; one whose choose is not a question and a source is left out, and one whose options break is drawn with none", async () => {
  arranged = { pages: [{ id: "events", widgets: ["events/next", "events/odd", "events/broken"], choices: { "events/next": "mine" } }] };
  const broken = {
    getSnapshot: (): never => {
      throw new Error("no events");
    },
    subscribe: (): never => {
      throw new Error("no events");
    },
  };
  root.emit("apps/changed");
  const options = cell([
    { value: "all", label: "全城" },
    { value: "mine", label: "我的" },
  ]);
  await root.use({
    name: "events-widget",
    inject: ["slots"],
    apply: (c: Context) => {
      c.slots.inject("desk.widget", () =>
        c.slots.register(
          {
            name: "desk.widget",
            id: "events/next",
            label: () => "接下来",
            order: 0,
            inject: () => ({ widget: { shape: "large", what: () => "", page: "events", choose: { question: () => "看哪些", options } } }),
          },
          ({ choice }) => <b className="said">{`choice ${choice}`}</b>,
        ),
      );
      c.slots.inject("desk.widget", () =>
        c.slots.register(
          {
            name: "desk.widget",
            id: "events/odd",
            label: () => "怪",
            order: 1,
            inject: () => ({ widget: { shape: "small", what: () => "", page: "events", choose: { question: "看哪些", options } } }),
          },
          () => <b className="odd" />,
        ),
      );
      c.slots.inject("desk.widget", () =>
        c.slots.register(
          {
            name: "desk.widget",
            id: "events/broken",
            label: () => "坏",
            order: 2,
            inject: () => ({
              widget: { shape: "small", what: () => "", page: "events", choose: { question: () => "看哪些", options: broken } },
            }),
          },
          () => <b className="broken" />,
        ),
      );
    },
  });
  root.layout.go("/");
  await vi.waitFor(() => expect(frame.box.querySelector("#desk .said")?.textContent).toBe("choice mine"), { timeout: 5000 });
  expect(frame.box.querySelector("#desk .odd")).toBeNull();
  expect(frame.box.querySelector("#desk .broken")).not.toBeNull();
});

test("the home stands as the person left it on any of their devices, and the sheet of widgets to add goes with the home", async () => {
  arranged = { pages: [{ id: "mine", widgets: ["events/next"] }] };
  root.emit("apps/changed");
  await root.use({
    name: "events-widget",
    inject: ["slots"],
    apply: (c: Context) => void widgetOf(c, "events/next", "large", "events"),
  });
  root.layout.go("/");
  await vi.waitFor(() => expect(frame.box.querySelector('#desk .pages > .page[aria-label="第 1 页：我的一页"] .said')).not.toBeNull(), {
    timeout: 5000,
  });
  await vi.waitFor(() => expect(root.slots.entriesOfSlot("desk.edit").map((entry) => entry.options.id)).toEqual(["widgets"]), {
    timeout: 5000,
  });

  await row.dispose();
  expect(root.slots.entriesOfSlot("desk.edit")).toEqual([]);
});

test("the row offers the paged home, the classic one and 此刻, the pages first; picking one draws it at / and picking back draws the pages", async () => {
  const themes = root.get("theme");
  expect(themes?.themes().map((one) => one.id)).toEqual([THEMES.pages, THEMES.classic, THEMES.now]);
  root.layout.go("/");
  await vi.waitFor(() => expect(frame.box.querySelector("#desk .pages")).not.toBeNull(), { timeout: 5000 });

  const homeCounts: number[] = [];
  const offHomeCounts = root.slots.subscribe("main", () => {
    homeCounts.push(root.slots.entriesOfSlot("main").filter((entry) => entry.options.key === "shell.home").length);
  });

  expect(themes?.choose(THEMES.classic)).toBe(true);
  await vi.waitFor(() => expect(frame.box.querySelector("#desk-classic")).not.toBeNull(), { timeout: 5000 });
  expect(frame.box.querySelector("#desk")).toBeNull();
  expect(root.slots.entriesOfSlot("main").filter((entry) => entry.options.key === "shell.home")).toHaveLength(1);

  expect(themes?.choose(THEMES.now)).toBe(true);
  await vi.waitFor(() => expect(frame.box.querySelector("#desk-now .nw-icons .tile.add")).not.toBeNull(), { timeout: 5000 });
  expect(frame.box.querySelector("#desk-classic")).toBeNull();
  expect(root.slots.entriesOfSlot("main").filter((entry) => entry.options.key === "shell.home")).toHaveLength(1);

  themes?.choose(THEMES.pages);
  await vi.waitFor(() => expect(frame.box.querySelector("#desk .pages")).not.toBeNull(), { timeout: 5000 });
  expect(frame.box.querySelector("#desk-now")).toBeNull();
  offHomeCounts();
  expect(homeCounts.every((count) => count === 1)).toBe(true);
  localStorage.removeItem("pol.theme");
});

test("when the row goes the home of cards goes, and the desk draws the first theme it offers in its place", async () => {
  root.layout.go("/");
  await vi.waitFor(() => expect(frame.box.querySelector("#desk .pages")).not.toBeNull(), { timeout: 5000 });
  await row.dispose();
  expect(
    root
      .get("theme")
      ?.themes()
      .map((one) => one.id),
  ).toEqual([THEMES.classic, THEMES.now]);
  await vi.waitFor(() => expect(frame.box.querySelector("#desk-classic")).not.toBeNull(), { timeout: 5000 });
  expect(frame.box.querySelector("#desk")).toBeNull();
  expect(root.slots.entriesOfSlot("main").filter((entry) => entry.options.key === "shell.home")).toHaveLength(1);
});

test("on a computer the home is pages of widgets, and the keys left and right turn them unless something is typed", async () => {
  await root.use({
    name: "events-widget",
    inject: ["slots"],
    apply: (c: Context) => void widgetOf(c, "events/next", "large", "events"),
  });
  root.layout.go("/");
  await vi.waitFor(() => expect(frame.box.querySelector("#desk .pages")).not.toBeNull(), { timeout: 5000 });
  viewport("computer");
  await vi.waitFor(() => expect(frame.box.querySelector("#desk .shelves")).not.toBeNull(), { timeout: 5000 });
  expect(frame.box.querySelector("#desk .pages")).toBeNull();
  const turned: Element[] = [];
  const spy = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (this: HTMLElement) {
    turned.push(this);
  });
  const pages = [...(frame.box.querySelector("#desk .shelves")?.children ?? [])];
  const key = (on: EventTarget, init: KeyboardEventInit): void =>
    void on.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
  key(document, { key: "ArrowRight", metaKey: true });
  key(frame.box.querySelector("#desk .library input") ?? document, { key: "ArrowRight" });
  key(document, { key: "ArrowUp" });
  expect(turned).toEqual([]);
  key(document, { key: "ArrowRight" });
  await vi.waitFor(() => expect(turned).toEqual([pages.at(-1)]));
  spy.mockRestore();
  viewport("phone");
  await vi.waitFor(() => expect(frame.box.querySelector("#desk .pages")).not.toBeNull(), { timeout: 5000 });
});

test("dragging an app tile in the computer Dock writes the new order to apps.arrange", async () => {
  viewport("computer");
  root.layout.go("/");
  await vi.waitFor(() => expect(frame.box.querySelector('#desk .dock .tile-place[data-app-id="id-archive"]')).not.toBeNull(), {
    timeout: 5000,
  });
  const archivePlace = frame.box.querySelector<HTMLElement>('#desk .dock .tile-place[data-app-id="id-archive"]') as HTMLElement;
  const eventsPlace = frame.box.querySelector<HTMLElement>('#desk .dock .tile-place[data-app-id="id-events"]') as HTMLElement;
  Object.assign(document, { elementsFromPoint: () => [eventsPlace] });
  vi.useFakeTimers();
  try {
    archivePlace.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 3, clientX: 220, clientY: 820 }));
    vi.advanceTimersByTime(340);
    archivePlace.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, button: 0, pointerId: 3, clientX: 120, clientY: 820 }));
    archivePlace.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 3, clientX: 120, clientY: 820 }));
  } finally {
    vi.useRealTimers();
    Reflect.deleteProperty(document, "elementsFromPoint");
  }
  expect(keptOrder).toEqual([["id-archive", "id-events"]]);
});
