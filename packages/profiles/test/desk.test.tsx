// @vitest-environment happy-dom

import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { appSurface } from "@pol/boot/sandbox";
import { deviceModules } from "@pol/bundle-device/modules";
import { devThemesBundle } from "@pol/bundle-page";
import { pageModules } from "@pol/bundle-page/modules";
import { previewModules } from "@pol/bundle-page/preview-modules";
import { cell, type Source } from "@pol/contract/source";
import { appId, type CityView, codeCid, type Listing, manifestOf } from "@pol/device";
import { viewport } from "@pol/page-testing";
import { profiles } from "@pol/profiles";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { type Context, Service } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildApp } from "../../../scripts/build-market.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const MARKET = join(import.meta.dirname, "..", "..", "..", "market");
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";

let page: App | undefined;
let silent: Server | undefined;
const sockets = new Set<Socket>();

beforeEach(() => viewport("phone"));

afterEach(async () => {
  await page?.dispose();
  vi.unstubAllGlobals();
  page = undefined;
  document.body.replaceChildren();
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => (silent ? silent.close(() => resolve()) : resolve()));
  silent = undefined;
});

function silentHost(): Promise<string> {
  return new Promise((resolve, reject) => {
    silent = createServer((socket) => sockets.add(socket)).listen(0, "127.0.0.1", () => {
      const address = silent?.address();
      if (typeof address === "object" && address !== null) resolve(`http://127.0.0.1:${address.port}`);
      else reject(new Error("no port"));
    });
  });
}

const OFFLINE = {
  name: "offline",
  apply(ctx: Context) {
    ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  },
};

class StandInCity extends Service {
  readonly [appSurface] = ["now", "refresh", "settled", "source"];
  readonly source: Source<CityView>;
  constructor(ctx: Context) {
    super(ctx, "city");
    const c = cell<CityView>(this.now());
    this.source = { getSnapshot: () => c.getSnapshot(), subscribe: (fn) => c.subscribe(fn) };
    ctx.on("keys/loaded", () => c.set(this.now()));
  }
  now(): CityView {
    const me = this.ctx.get("keys")?.did();
    return {
      did: CITY,
      label: "测试城",
      me,
      resident: me !== undefined,
      roles: me === undefined ? [] : ["coordinator"],
      residents: me === undefined ? [] : [me],
      holders: { coordinator: me === undefined ? [] : [me], curator: [], inviter: [] },
      terms: [],
      loaded: true,
    };
  }
  async refresh(): Promise<CityView> {
    return this.now();
  }
  async settled(): Promise<CityView> {
    return this.now();
  }
}

function layer(nowhere: string): Layer {
  return {
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "insert", row: { id: "offline", name: "test-offline" } },
      { op: "config", id: "link", config: { origin: nowhere } },
      { op: "config", id: "host", config: { origin: nowhere } },
      { op: "config", id: "garden", config: { origin: nowhere } },
      { op: "config", id: "store", config: { directory: nowhere, dev: true } },
      { op: "config", id: "places", config: { directory: nowhere, dev: true } },
      { op: "config", id: "city", config: { city: CITY, label: "测试城" } },
      { op: "config", id: "sync", config: { city: CITY, firstReadMs: 0 } },
    ],
  };
}

let countSaid = { waiting: 1, label: "1 项待办" };
const countListeners = new Set<() => void>();

const MODULES = {
  ...deviceModules,
  "@pol/device/city": async () => StandInCity,
  "test-offline": async () => OFFLINE,
  ...pageModules,
  "@pol-market/count": async () => ({
    name: "count",
    apply(ctx: Context) {
      countSaid = { waiting: 1, label: "1 项待办" };
      countListeners.clear();
      const tile = {
        getSnapshot: () => countSaid,
        subscribe: (listener: () => void) => {
          countListeners.add(listener);
          return () => void countListeners.delete(listener);
        },
      };
      const bump = async (): Promise<void> => {
        countSaid = { waiting: countSaid.waiting + 1, label: `${countSaid.waiting + 1} 项待办` };
        for (const listener of [...countListeners]) listener();
      };
      ctx.provide("model.count", { sources: {}, tile, bump });
    },
  }),
};

async function start(): Promise<{ readonly app: App; readonly box: HTMLElement }> {
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  page = await boot(profiles.page, [layer(await silentHost())], { modules: MODULES });
  const { ctx } = page;
  ctx.get("keys")?.load({ did: ME, signer: secretKeySigner(randomSecretKey()) });
  const box = Object.assign(document.createElement("main"), { id: "app" });
  document.body.append(box);
  ctx.effect(() => ctx.uiRenderer.mount(box), "test.mount");
  return { app: page, box };
}

function counter(): Listing {
  return {
    id: appId("pol", "count"),
    cid: "cid-pol-count",
    publisher: "pol",
    name: "count",
    title: "计数",
    summary: "数一数",
    version: "1",
    notes: "",
    code: "",
    grants: {},
    services: [],
    category: "工具",
    icon: "a-check",
    color: "teal",
    for: [],
    desk: true,
    hasTile: true,
    at: 0,
  };
}

async function listing(name: string): Promise<Listing> {
  const built = await buildApp(join(MARKET, name));
  const manifest = manifestOf(built.code);
  return {
    id: appId("pol", built.name),
    cid: codeCid(built.code),
    publisher: "pol",
    name: built.name,
    title: built.title,
    summary: built.summary,
    version: built.version,
    notes: "",
    code: built.code,
    grants: manifest.grants,
    services: [],
    category: built.category,
    icon: built.icon,
    color: built.color,
    for: [],
    desk: built.desk,
    at: 0,
  };
}

const tileOf = (box: HTMLElement, name: string): HTMLButtonElement | undefined =>
  [...box.querySelectorAll<HTMLButtonElement>("#desk-classic .grid .tile")].find((t) => t.querySelector("span")?.textContent === name);

test("with no network: an app installed gets its tile, what its model says follows the model and touches no other tile, and uninstalled it is gone", async () => {
  const { app, box } = await start();
  const { ctx, loader } = app;
  ctx.layout.go("/");
  await vi.waitFor(() => expect(box.querySelector("#desk-classic .tile.add")).not.toBeNull(), { timeout: 5000 });
  expect([...box.querySelectorAll("#desk-classic .grid .tile > span")].map((s) => s.textContent)).toEqual(["护照", "添加应用"]);

  const apps = ctx.get("apps");
  const bulletin = await listing("bulletin");
  await apps?.install(bulletin, CITY, bulletin.grants);
  await apps?.install(counter(), CITY, {});
  await loader.await();
  expect(apps?.installed(appId("pol", "count"))?.error).toBeUndefined();
  await vi.waitFor(() => expect(tileOf(box, "计数")?.querySelector(".tile-count")?.textContent).toBe("1"), { timeout: 5000 });
  expect([...box.querySelectorAll("#desk-classic .grid .tile > span")].map((s) => s.textContent)).toEqual([
    "护照",
    "布告栏",
    "计数",
    "添加应用",
  ]);
  expect(tileOf(box, "计数")?.getAttribute("aria-label")).toBe("计数：1 项待办");

  await vi.waitFor(() => expect(box.querySelector("#route-announcer")?.textContent).not.toBe(""));
  const changed = new Set<Node>();
  const grid = box.querySelector("#desk-classic .grid") as HTMLElement;
  const watching = new MutationObserver((records) => {
    for (const record of records) changed.add(record.target);
  });
  watching.observe(box, { subtree: true, childList: true, attributes: true, characterData: true });
  const model = ctx.get("model.count" as never) as unknown as { bump(): Promise<void> };
  await model.bump();
  await vi.waitFor(() => expect(tileOf(box, "计数")?.querySelector(".tile-count")?.textContent).toBe("2"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  watching.disconnect();
  const count = tileOf(box, "计数") as HTMLButtonElement;
  expect(changed.size).toBeGreaterThan(0);
  expect([...changed].every((node) => node === count || count.contains(node))).toBe(true);
  expect(box.querySelector("#desk-classic .grid")).toBe(grid);

  expect(loader.store[`app-${bulletin.id}-ui`]).toBeUndefined();
  (tileOf(box, "布告栏") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(ctx.layout.panelInfo.getSnapshot()).toMatchObject({ activePanelId: "bulletin", path: "/bulletin" }));
  await vi.waitFor(() => expect(box.querySelector(".bb-compose")).not.toBeNull(), { timeout: 5000 });
  ctx.layout.go("/");
  await vi.waitFor(() => expect(tileOf(box, "计数")).toBeDefined());

  await apps?.uninstall(appId("pol", "count"));
  await vi.waitFor(() => expect(tileOf(box, "计数")).toBeUndefined());
  expect([...box.querySelectorAll("#desk-classic .grid .tile > span")].map((s) => s.textContent)).toEqual(["护照", "布告栏", "添加应用"]);
}, 30_000);

test("a delayed widget module cannot revive a disabled theme", async () => {
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  let started = false;
  let release = () => {};
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  let mounts = 0;
  const modules = {
    ...MODULES,
    "@pol/ui-widgets/client": async () => {
      started = true;
      await ready;
      return {
        name: "widget-probe",
        apply() {
          mounts++;
        },
      };
    },
  };
  page = await boot(profiles.page, [layer(await silentHost())], { modules });
  const { ctx } = page;
  try {
    ctx.theme.setDeveloperMode(true);
    await vi.waitFor(() => expect(started).toBe(true));
    ctx.theme.setDeveloperMode(false);
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mounts).toBe(0);
    ctx.theme.setDeveloperMode(true);
    await vi.waitFor(() => expect(mounts).toBe(1));
  } finally {
    ctx.theme.setDeveloperMode(false);
  }
}, 30_000);

test("the page tree mounts and releases developer themes without a web bootstrap callback", async () => {
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  page = await boot(profiles.page, [layer(await silentHost())], { modules: MODULES });
  const { ctx } = page;
  const ids = () => ctx.theme.themes().map((entry) => entry.id);
  const available = ["pol.pages", "pol.classic", "pol.now", "pol.agent"];
  try {
    expect(ids()).toEqual(["pol.classic"]);
    ctx.theme.setDeveloperMode(true);
    ctx.theme.setDeveloperMode(false);
    ctx.theme.setDeveloperMode(true);
    await vi.waitFor(() => expect(ids()).toEqual(available), { timeout: 5000 });
    expect(ctx.theme.choose("pol.pages")).toBe(true);
    expect(ctx.theme.choose("pol.agent")).toBe(true);
    expect(ctx.theme.chosen()).toBe("pol.agent");
    ctx.theme.setDeveloperMode(false);
    await vi.waitFor(() => expect(ids()).toEqual(["pol.classic"]));
    expect(ctx.theme.chosen()).toBe("pol.classic");
    expect(ctx.theme.choose("pol.pages")).toBe(false);
    expect(ctx.theme.choose("pol.agent")).toBe(false);
    ctx.theme.setDeveloperMode(true);
    await vi.waitFor(() => expect(ids()).toEqual(available));
  } finally {
    ctx.theme.setDeveloperMode(false);
  }
}, 30_000);

test("developer themes keep the classic desk by default and switch to Cards only when chosen", async () => {
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  page = await boot(profiles.page, [devThemesBundle, layer(await silentHost())], {
    modules: { ...MODULES, ...previewModules },
  });
  const { ctx } = page;
  ctx.get("keys")?.load({ did: ME, signer: secretKeySigner(randomSecretKey()) });
  const box = Object.assign(document.createElement("main"), { id: "app" });
  document.body.append(box);
  ctx.effect(() => ctx.uiRenderer.mount(box), "test.mount");
  ctx.layout.go("/");
  await vi.waitFor(() => expect(box.querySelector("#desk-classic .grid .tile.add")).not.toBeNull(), { timeout: 5000 });
  expect(box.querySelector("#desk .pages")).toBeNull();
  expect(ctx.get("theme")?.choose("pol.pages")).toBe(true);
  await vi.waitFor(() => expect(box.querySelector("#desk .pages .tile.add")).not.toBeNull(), { timeout: 5000 });
  localStorage.removeItem("pol.theme");
}, 30_000);
