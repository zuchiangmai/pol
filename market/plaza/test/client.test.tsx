// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { domain } from "@pol/locale/words";
import { type Framed, framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry, hookOf, standardKit } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { arrange } from "../src/client/grid.ts";
import * as client from "../src/client/index.ts";
import type { PlazaFace } from "../src/client/page.tsx";
import { plazaStore } from "../src/client/store.ts";
import { WorksPage } from "../src/client/wall.tsx";
import { plazaCommands } from "../src/commands.ts";
import * as plaza from "../src/index.ts";
import { DEFAULT_CONFIG, type Plaza, type PlazaModel, type ShowcaseEvent } from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const NOW = Date.UTC(2026, 10, 18, 12);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let root: Context | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

const evItem = (id: string, title: string, shown: boolean): ShowcaseEvent => ({
  id,
  title,
  start: NOW - DAY,
  end: NOW - DAY + 2 * HOUR,
  tz: "",
  place: "大厅",
  state: "",
  seriesKey: `title:${title}`,
  href: `/events/${id}`,
  photos: [{ id: `${id}-p`, cid: "bafkreipic", mime: "image/webp", url: "", w: 1200, h: 800, real: true, who: "小满" }],
  realPhotos: 1,
  count: 1,
  people: 10,
  pinned: false,
  pinOrder: 0,
  explicit: shown ? "auto" : "hidden",
  shown,
});

function modelOf(mine = true) {
  const source = cell<Plaza>({
    city: { id: CITY, name: "ZuChiangMai", count: 3, eventsTotal: 2, worksTotal: 2 },
    config: DEFAULT_CONFIG,
    coming: [],
    events: [evItem(`${HOST}~stars`, "观星夜", true), evItem(`${HOST}~books`, "读书会", false)],
    works: [
      {
        id: "first",
        blockId: "first",
        kind: "photo",
        title: "星空",
        at: NOW,
        eventId: `${HOST}~stars`,
        cover: { cid: "bafkreipic", mime: "image/webp", w: 1200, h: 800 },
      },
    ],
    residents: [],
    mine,
  });
  const shows: [string, boolean][] = [];
  const pins: [string, boolean][] = [];
  const commands = plazaCommands({
    readPlaza: async () => source.getSnapshot(),
    now: () => NOW,
    curateCity: async () => (mine ? CITY : undefined),
    isClosed: () => false,
    async setVisibility(id, on) {
      shows.push([id, on]);
      const was = source.getSnapshot();
      source.set({ ...was, events: was.events.map((e) => (e.id === id ? { ...e, shown: on, explicit: on ? "shown" : "hidden" } : e)) });
    },
    canStar: () => false,
    setStar: async () => undefined,
    async setPin(id, on) {
      pins.push([id, on]);
      const was = source.getSnapshot();
      source.set({ ...was, events: was.events.map((e) => (e.id === id ? { ...e, pinned: on, pinOrder: on ? 1 : 0, shown: true } : e)) });
    },
    reorderPin: async () => ({ moved: true }),
    setCover: async () => undefined,
    async updateConfig(patch) {
      const was = source.getSnapshot();
      const config = { ...was.config, ...patch };
      source.set({ ...was, config });
      return config;
    },
  });
  const model: PlazaModel = {
    sources: { plaza: source },
    commands,
  };
  return { model, shows, pins };
}

async function up(m: PlazaModel): Promise<{ app: ReturnType<Context["use"]>; frame: Framed; face: () => PlazaFace }> {
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  expect(hasMainEntry(root, "plaza")).toBe(false);
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.plaza", m) }, "plaza"));
  await app;
  await vi.waitFor(() => expect(root !== undefined && hasMainEntry(root, "plaza")).toBe(true));
  const face = (): PlazaFace => {
    const [entry] = root?.slots.entriesOfSlot("main").filter((e) => e.options.key === "plaza") ?? [];
    return entry?.inject?.() as unknown as PlazaFace;
  };
  return { app, frame, face };
}

const texts = (box: HTMLElement, selector: string): string[] => [...box.querySelectorAll(selector)].map((e) => e.textContent ?? "");

test("the plugin mounts under plaza in main and unloads cleanly with the app", async () => {
  const { model } = modelOf();
  const { app, frame } = await up(model);
  expect(root?.slots.entriesOfSlot("main").flatMap((e) => (e.options.key?.startsWith("shell.") ? [] : [e.options.key]))).toEqual(["plaza"]);
  const { box } = frame;
  frame.open("plaza");
  await vi.waitFor(() => expect(box.querySelector(".v2bar h1")?.textContent).toBe("广场"), { timeout: 5000 });
  expect(box.querySelector(".pz-work")?.getAttribute("aria-label")).toContain("星空");
  expect(box.querySelector(".pz-hero-title")).toBeNull();
  expect(texts(box, ".pz-album b")).toEqual(["观星夜"]);
  (box.querySelector(".pz-album") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector(".pz-event-button")?.textContent).toBe("观星夜"));
  expect(box.querySelector(".pz-album")).toBeNull();
  (box.querySelector(".pz-scope > button:last-child") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(texts(box, ".pz-album b")).toEqual(["观星夜"]));

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".pz-frame")).toBeNull());
  expect(root !== undefined && hasMainEntry(root, "plaza")).toBe(false);
  expect(root?.slots.entriesOfSlot("main").some((e) => e.options.key === "plaza")).toBe(false);
});

test("its 宣发与分享 line goes into 活动's events.promote place and leaves with the app", async () => {
  const { model } = modelOf();
  const { app } = await up(model);
  const slots = root?.slots as unknown as {
    register(options: object, component: unknown): () => void;
    entriesOfSlot(name: string): readonly { readonly options: { readonly id?: string; readonly order?: number } }[];
  };
  slots.register(
    { name: "main", key: "Events", children: { "events.promote": { kind: "list", scope: "root" } }, inject: () => ({}) },
    () => null,
  );
  const places = () => slots.entriesOfSlot("events.promote").map((e) => [e.options.id, e.options.order]) ?? [];
  await vi.waitFor(() => expect(places()).toEqual([["plaza", 10]]));
  await app.dispose();
  await vi.waitFor(() => expect(places()).toEqual([]));
});

test("at /plaza/pick a curator toggles presentation and closes on Escape", async () => {
  const { model, shows } = modelOf();
  const { frame } = await up(model);
  const { box } = frame;
  frame.open("plaza", "pick");
  await vi.waitFor(() => expect(texts(box, ".pz-cands b")).toEqual(["观星夜", "读书会"]), { timeout: 5000 });
  const buttons = [...box.querySelectorAll(".pz-cands li:last-child button")] as HTMLElement[];
  const showBtn = buttons.at(-1) as HTMLElement;
  expect(showBtn.textContent).toBe("呈现");
  await act(async () => showBtn.click());
  expect(shows).toEqual([[`${HOST}~books`, true]]);
  await vi.waitFor(() => expect(box.querySelector(".pz-curate-count")?.textContent).toBe("已呈现 2 场"));

  const heroTab = box.querySelectorAll(".pz-pick-tabs button")[1] as HTMLElement;
  act(() => heroTab.click());
  frame.open("shell.home");
  await vi.waitFor(() => expect(box.querySelector(".pz")).toBeNull());
  frame.open("plaza", "pick");
  await vi.waitFor(() => expect(box.querySelector(".pz-pick-tabs button.on")?.textContent).toContain("首屏 3 格"));

  const stepped = vi.spyOn(root?.layout as { up(path?: string): void }, "up");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(stepped).toHaveBeenCalledWith("/plaza");
});

test("the minute source advances while mounted and clears its timer on dispose", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(NOW);
  const { model } = modelOf(false);
  const { app, face } = await up(model);
  const now = face().hooks.now;
  expect(now.getSnapshot()).toBe(NOW);
  vi.advanceTimersByTime(60_000);
  expect(now.getSnapshot()).toBe(NOW + 60_000);
  await app.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

test("offline device opens on local model and persists curator hides locally", async () => {
  const device = start(plaza, { me: HOST, roles: ["curator"], residents: [HOST], now: NOW, offline: true });
  device.seed(HOST, {
    type: "ev/event",
    key: "stars",
    to: CITY,
    body: { title: "观星夜", start: NOW - DAY, end: NOW - DAY + 2 * HOUR, place: "天台", about: "" },
  });
  device.seed(HOST, {
    type: "ev/event",
    key: "books",
    to: CITY,
    body: { title: "读书会", start: NOW - 3 * DAY, end: NOW - 3 * DAY + 2 * HOUR, place: "", about: "" },
  });
  device.seed(HOST, { type: "arc/item", key: "n1", to: CITY, body: { kind: "note", title: "观后感", text: "", event: `${HOST}~stars` } });
  device.seed(HOST, { type: "arc/item", key: "n2", to: CITY, body: { kind: "note", title: "读书笔记", text: "", event: `${HOST}~books` } });
  const model = device.model<PlazaModel>("plaza");
  await device.settle();
  const { frame } = await up(model);
  const { box } = frame;
  frame.open("plaza", "pick");
  await vi.waitFor(() => expect(texts(box, ".pz-chronicle-main h3")).toEqual(["观星夜", "读书会"]), { timeout: 5000 });

  const key = [...box.querySelectorAll(".pz-cands li")]
    .find((li) => li.querySelector("b")?.textContent === "读书会")
    ?.querySelectorAll("button");
  const showBtn = key?.[key.length - 1];
  await act(async () => showBtn?.click());
  await vi.waitFor(() => expect(texts(box, ".pz-chronicle-main h3")).toEqual(["观星夜"]));
  expect(box.querySelector(".pz-curate-count")?.textContent).toBe("已呈现 1 场");
});

interface DeskPlace {
  register(options: object, component: unknown): () => void;
  entriesOfSlot(name: string): readonly {
    readonly options: { readonly id?: string; readonly label?: string | (() => string) };
    readonly inject?: () => unknown;
  }[];
}

type DrawsWidget = (
  name: "desk.widget",
  owner: { readonly size: string; readonly mark: object; readonly name: string },
  opts: { readonly only: string },
) => ReactNode;

const WIDGETS = [
  { id: "plaza/moments", size: "large", name: "时刻" },
  { id: "plaza/flash", size: "medium", name: "Event Moments" },
];

function deskOf(slots: DeskPlace): () => string[] {
  const mark = { icon: "p-theatre", ground: "p-theatre" };
  slots.register(
    { name: "main", key: "Desk", children: { "desk.widget": { kind: "list", scope: "root" } }, inject: () => ({}) },
    ({ renderSlot }: { readonly renderSlot: DrawsWidget }) =>
      createElement(
        "div",
        { className: "desk-test" },
        WIDGETS.map(({ id, size, name }) =>
          createElement("div", { key: id, "data-widget": id }, renderSlot("desk.widget", { size, mark, name }, { only: id })),
        ),
      ),
  );
  return () =>
    slots.entriesOfSlot("desk.widget").map((e) => {
      const { label } = e.options;
      const face = e.inject?.() as { readonly widget?: { readonly shape: string; readonly page?: string; readonly what: () => string } };
      const said = typeof label === "function" ? label() : label;
      return `${e.options.id}:${said}:${face.widget?.shape}:${face.widget?.page}:${face.widget?.what()}`;
    });
}

test("its widgets 时刻 and 活动的瞬间 go into the desktop's desk.widget place, are drawn there, and leave with the app", async () => {
  const { model } = modelOf();
  const { app, frame } = await up(model);
  const keys = deskOf(root?.slots as unknown as DeskPlace);
  await vi.waitFor(() => {
    const got = keys();
    expect(got[0]).toBe("plaza/moments:时刻:large:share:广场置顶的活动和那天的照片");
    expect(got[1]).toMatch(/^plaza\/flash:活动的瞬间:wide:undefined:(Photos and posts people shared at recent events|.+)$/);
    expect(got[2]).toBe("plaza/window:广场橱窗:small:admin:置顶橱窗活动与距上次更新天数");
  });
  frame.open("Desk");
  const box = frame.box;
  await vi.waitFor(() => expect(box.querySelector('[data-widget="plaza/moments"] .pz-w-mo-slide')).not.toBeNull(), { timeout: 5000 });
  expect(texts(box, '[data-widget="plaza/moments"] .pz-w-mo-title')).toEqual(["观星夜"]);
  await vi.waitFor(() => expect(texts(box, '[data-widget="plaza/flash"] .pz-w-fl-who')).toEqual(["小满 · 观星夜"]), { timeout: 5000 });
  await app.dispose();
  await vi.waitFor(() => expect(keys()).toEqual([]));
  expect(box.querySelector(".desk-test .dc")).toBeNull();
});

test("WorksPage lays out 200 works at full height immediately and defers intermediate cover fetches during rapid multi-screen scroll jumps", async () => {
  vi.useFakeTimers();
  const widthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  const heightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  const rectDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "getBoundingClientRect");
  let scrollOffset = 0;

  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1040 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 800 });
  Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
    configurable: true,
    value(this: HTMLElement) {
      const top = this.classList.contains("pz-grid") ? -scrollOffset : 0;
      const height = this.classList.contains("pz-works") ? 800 : 0;
      return {
        top,
        left: 0,
        right: 1040,
        bottom: top + height,
        width: 1040,
        height,
        x: 0,
        y: top,
        toJSON: () => ({}),
      };
    },
  });

  const works = Array.from({ length: 200 }, (_, idx) => ({
    id: `w-${String(idx).padStart(3, "0")}`,
    blockId: `w-${String(idx).padStart(3, "0")}`,
    kind: "photo" as const,
    title: `Work ${idx}`,
    at: NOW - idx * 1_000,
    cover: { cid: `bafkreicover${String(idx).padStart(3, "0")}`, mime: "image/webp", w: 800, h: 800 },
  }));
  const expectedFullHeight = arrange(works, 1040, 200).height;
  const staircaseHeight = arrange(works, 1040, 48).height;

  const requestedCids = new Set<string>();
  const kit = standardKit({
    useCity: hookOf({ did: CITY, name: "ZuChiangMai", loaded: true, resident: true, roles: [] }),
    useApps: hookOf([{ id: "p", name: "plaza", title: "广场", publisher: "pol", enabled: true }]),
    useFile: (cid: string) => {
      requestedCids.add(cid);
      return `blob:${cid}`;
    },
  });

  const box = document.createElement("div");
  document.body.append(box);
  const reactRoot = createRoot(box);
  const store = plazaStore().create();
  store.actions.browse({ filter: { query: "", kind: "all", sort: "latest", event: "" }, position: null });

  try {
    await act(async () => {
      reactRoot.render(
        createElement(WorksPage, {
          ...kit,
          renderSlot: () => null,
          sub: "",
          usePlaza: hookOf<Plaza>({
            city: { id: CITY, name: "ZuChiangMai", count: 3, eventsTotal: 0, worksTotal: works.length },
            config: DEFAULT_CONFIG,
            coming: [],
            events: [],
            works,
            residents: [],
            mine: false,
          }),
          useNow: hookOf(NOW),
          useStore: hookOf(store),
          actions: store.actions,
          show: async (id, on, hideSeries) => ({ ok: true, data: { id, code: id, on, hideSeries: hideSeries === true } }),
          star: async (id, on) => ({ ok: true, data: { id, starred: on } }),
          pin: async (id, on) => ({ ok: true, data: { id, code: id, pinned: on } }),
          movePin: async (id, dir) => ({ ok: true, data: { id, code: id, direction: dir < 0 ? "up" : "down" } }),
          configure: async (patch) => ({ ok: true, data: { config: { ...DEFAULT_CONFIG, ...patch } } }),
          onEscape: () => () => {},
          t: domain("plaza"),
        }),
      );
    });

    const gridEl = box.querySelector<HTMLDivElement>(".pz-grid");
    const frameEl = box.querySelector<HTMLDivElement>(".pz-works");
    expect(gridEl).not.toBeNull();
    expect(frameEl).not.toBeNull();
    expect(Number.parseFloat(gridEl?.style.height ?? "0")).toBe(expectedFullHeight);
    expect(expectedFullHeight).toBeGreaterThan(staircaseHeight * 3);
    expect(box.querySelector(".pz-more")).toBeNull();
    expect(requestedCids.has("bafkreicover000")).toBe(true);

    const afterMount = new Set(requestedCids);

    scrollOffset = Math.round(expectedFullHeight * 0.45);
    await act(async () => {
      frameEl?.dispatchEvent(new Event("scroll"));
      vi.advanceTimersByTime(16);
    });
    const newlyRequestedMid = [...requestedCids].filter((cid) => !afterMount.has(cid));
    expect(newlyRequestedMid).toEqual([]);

    scrollOffset = Math.max(0, expectedFullHeight - 800);
    await act(async () => {
      frameEl?.dispatchEvent(new Event("scroll"));
      vi.advanceTimersByTime(50);
    });
    const newlyRequestedBeforeSettle = [...requestedCids].filter((cid) => !afterMount.has(cid));
    expect(newlyRequestedBeforeSettle).toEqual([]);

    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    expect(requestedCids.has("bafkreicover199")).toBe(true);
    expect(requestedCids.has("bafkreicover085")).toBe(false);
    expect(requestedCids.has("bafkreicover090")).toBe(false);
  } finally {
    act(() => reactRoot.unmount());
    if (widthDesc) Object.defineProperty(HTMLElement.prototype, "clientWidth", widthDesc);
    else Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
    if (heightDesc) Object.defineProperty(HTMLElement.prototype, "clientHeight", heightDesc);
    else Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
    if (rectDesc) Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", rectDesc);
    else Reflect.deleteProperty(HTMLElement.prototype, "getBoundingClientRect");
    vi.useRealTimers();
  }
});

test("WorksPage article fallback tile shows creator names and omits the byline when uncredited", async () => {
  const works = [
    {
      id: "art-credited",
      blockId: "art-credited",
      kind: "article" as const,
      title: "有署名的图文稿",
      at: NOW,
      editions: [{ key: "zh-Hans", lang: "zh-Hans", title: "有署名的图文稿", creator: [{ name: "Alice" }, { did: "did:zu:bob123456" }] }],
    },
    {
      id: "art-plain",
      blockId: "art-plain",
      kind: "article" as const,
      title: "未署名的图文稿",
      at: NOW - 1_000,
      editions: [{ key: "zh-Hans", lang: "zh-Hans", title: "未署名的图文稿" }],
    },
  ];
  const kit = standardKit({
    useCity: hookOf({ did: CITY, name: "ZuChiangMai", loaded: true, resident: true, roles: [] }),
    useApps: hookOf([{ id: "p", name: "plaza", title: "广场", publisher: "pol", enabled: true }]),
  });
  const box = document.createElement("div");
  document.body.append(box);
  const reactRoot = createRoot(box);
  const store = plazaStore().create();
  store.actions.browse({ filter: { query: "", kind: "all", sort: "latest", event: "" }, position: null });
  try {
    await act(async () => {
      reactRoot.render(
        createElement(WorksPage, {
          ...kit,
          renderSlot: () => null,
          sub: "",
          usePlaza: hookOf<Plaza>({
            city: { id: CITY, name: "ZuChiangMai", count: 3, eventsTotal: 0, worksTotal: works.length },
            config: DEFAULT_CONFIG,
            coming: [],
            events: [],
            works,
            residents: [],
            mine: false,
          }),
          useNow: hookOf(NOW),
          useStore: hookOf(store),
          actions: store.actions,
          show: async (id, on, hideSeries) => ({ ok: true, data: { id, code: id, on, hideSeries: hideSeries === true } }),
          star: async (id, on) => ({ ok: true, data: { id, starred: on } }),
          pin: async (id, on) => ({ ok: true, data: { id, code: id, pinned: on } }),
          movePin: async (id, dir) => ({ ok: true, data: { id, code: id, direction: dir < 0 ? "up" : "down" } }),
          configure: async (patch) => ({ ok: true, data: { config: { ...DEFAULT_CONFIG, ...patch } } }),
          onEscape: () => () => {},
          t: domain("plaza"),
        }),
      );
    });
    const tiles = [...box.querySelectorAll(".pz-work.pz-article")];
    expect(tiles).toHaveLength(2);
    expect(tiles[0]?.querySelector(".pz-edition-meta")?.textContent).toBe("Alice, …123456");
    expect(tiles[1]?.querySelector(".pz-edition-meta")).toBeNull();
  } finally {
    act(() => reactRoot.unmount());
    box.remove();
  }
});

test("WorksPage reads article card previews directly by edition CID without mounting the archive plaza.article slot on the wall", async () => {
  const { parseArticlePreview } = await import("../src/feed.ts");
  const { utf8 } = await import("@pol/app-kit");

  const articleBytes = utf8(
    JSON.stringify({
      lang: "zh-Hans",
      title: "睡眠节律与晨光校准",
      lead: "清晨七点的同一束阳光，会让一个人的生物钟提前，也会让另一个人的节律推迟。",
      sections: [
        {
          slide: 1,
          t: 0,
          title: "相位响应曲线",
          paragraphs: [{ t: 0, text: "光照进入视交叉上核的时间决定了节律移动方向。" }],
        },
        {
          slide: 2,
          t: 45_000,
          title: "核心体温最低点",
          paragraphs: [{ t: 45_000, text: "在核心体温最低点之后接触强光可以稳定提前入睡时间。" }],
        },
      ],
    }),
  );
  const parsed = parseArticlePreview(articleBytes);
  expect(parsed).toEqual({
    title: "睡眠节律与晨光校准",
    excerpt: "清晨七点的同一束阳光，会让一个人的生物钟提前，也会让另一个人的节律推迟。",
    sections: 2,
    minutes: 1,
  });

  const works: NonNullable<Plaza["works"]> = [
    {
      id: "art-direct",
      blockId: "art-direct",
      kind: "article",
      title: "旧标题",
      at: NOW,
      editions: [
        {
          key: "zh-Hans",
          lang: "zh-Hans",
          title: "旧标题",
          cid: "bafkreiarticlecid",
          creator: [{ name: "Dr. Andrew Ahn" }, { did: "did:seat:ahn" }, { did: "did:zu:ahn" }],
        },
      ],
    },
  ];
  const kit = standardKit({
    useCity: hookOf({ did: CITY, name: "ZuChiangMai", loaded: true, resident: true, roles: [] }),
    useApps: hookOf([{ id: "p", name: "plaza", title: "广场", publisher: "pol", enabled: true }]),
    useName: (did: string) => (did === "did:zu:ahn" ? "Andrew" : ""),
  });
  const renderSlot = vi.fn(() => null);
  const readArticlePreview = vi.fn(async (cid: string) => (cid === "bafkreiarticlecid" ? parsed : null));
  const box = document.createElement("div");
  document.body.append(box);
  const reactRoot = createRoot(box);
  const store = plazaStore().create();
  store.actions.browse({ filter: { query: "", kind: "all", sort: "latest", event: "" }, position: null });
  try {
    await act(async () => {
      reactRoot.render(
        createElement(WorksPage, {
          ...kit,
          renderSlot,
          readArticlePreview,
          sub: "",
          usePlaza: hookOf<Plaza>({
            seatDids: { "did:seat:ahn": "did:zu:ahn" },
            city: { id: CITY, name: "ZuChiangMai", count: 3, eventsTotal: 0, worksTotal: 1 },
            config: DEFAULT_CONFIG,
            coming: [],
            events: [],
            works,
            residents: [],
            mine: false,
          }),
          useNow: hookOf(NOW),
          useStore: hookOf(store),
          actions: store.actions,
          show: async (id, on, hideSeries) => ({ ok: true, data: { id, code: id, on, hideSeries: hideSeries === true } }),
          star: async (id, on) => ({ ok: true, data: { id, starred: on } }),
          pin: async (id, on) => ({ ok: true, data: { id, code: id, pinned: on } }),
          movePin: async (id, dir) => ({ ok: true, data: { id, code: id, direction: dir < 0 ? "up" : "down" } }),
          configure: async (patch) => ({ ok: true, data: { config: { ...DEFAULT_CONFIG, ...patch } } }),
          onEscape: () => () => {},
          t: domain("plaza"),
        }),
      );
    });
    await vi.waitFor(() =>
      expect(box.querySelector(".pz-edition-excerpt")?.textContent).toBe(
        "清晨七点的同一束阳光，会让一个人的生物钟提前，也会让另一个人的节律推迟。",
      ),
    );
    expect(renderSlot).not.toHaveBeenCalled();
    expect(readArticlePreview).toHaveBeenCalledTimes(1);
    expect(readArticlePreview).toHaveBeenCalledWith("bafkreiarticlecid");
    expect(box.querySelector(".pz-edition-title")?.textContent).toBe("睡眠节律与晨光校准");
    expect(box.querySelector(".pz-edition-meta")?.textContent).toBe("Dr. Andrew Ahn, Andrew · 2 节 · 约 1 分钟");
  } finally {
    act(() => reactRoot.unmount());
    box.remove();
  }
});
