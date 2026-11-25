// @vitest-environment happy-dom
//
// The desktop as the device's page runs it: the page profile through the
// loader with the page's module table, with no network at all, the person
// signed in and the renderer mounted as the page mounts it. An app installed
// gets its tile, and loses it when it is uninstalled; what an app's model
// says on its tile follows the model, and no other tile on the desktop is
// touched when it changes.
//
// The city is a stand-in that says the person is its coordinator: who holds
// an office is the kernel's work, tested where it is done (packages/device).

import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { appSurface } from "@pol/boot/sandbox";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { cell, type Source } from "@pol/contract/source";
import { appId, type CityView, codeCid, type Listing, manifestOf } from "@pol/device";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { type Context, Service } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { buildApp } from "../../../scripts/build-market.ts";
import { profiles } from "../src/profiles.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const MARKET = join(import.meta.dirname, "..", "..", "..", "market");
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";

let page: App | undefined;
let silent: Server | undefined;
const sockets = new Set<Socket>();

afterEach(async () => {
  await page?.dispose();
  vi.unstubAllGlobals();
  page = undefined;
  document.body.replaceChildren();
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => (silent ? silent.close(() => resolve()) : resolve()));
  silent = undefined;
});

/** A host that takes the connection and never answers, as a stuck relay does. */
function silentHost(): Promise<string> {
  return new Promise((resolve, reject) => {
    silent = createServer((socket) => sockets.add(socket)).listen(0, "127.0.0.1", () => {
      const address = silent?.address();
      if (typeof address === "object" && address !== null) resolve(`http://127.0.0.1:${address.port}`);
      else reject(new Error("no port"));
    });
  });
}

/** The way out to the city's host goes nowhere: every request fails as a browser with no network fails it. */
const OFFLINE = {
  name: "offline",
  apply(ctx: Context) {
    ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  },
};

/** The city, standing in for the kernel's: the person on this device is its coordinator. */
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

const MODULES = {
  ...deviceModules,
  "@pol/device/city": async () => StandInCity,
  "test-offline": async () => OFFLINE,
  ...pageModules,
};

/** The page, with nothing answering on the network and the person signed in, mounted on a box as on <main id="app">. */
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

/**
 * An app pol published that says on its tile how many things wait, and counts one more when asked (its model's
 * `bump`): what an app's model hands the page, in the smallest app that does it.
 */
const COUNT = `(require) => ({
  inject: ["views"],
  apply(ctx) {
    let said = { waiting: 1, label: "1 项待办" };
    const listeners = new Set();
    const tile = { getSnapshot: () => said, subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); } };
    const bump = async () => {
      said = { waiting: said.waiting + 1, label: (said.waiting + 1) + " 项待办" };
      for (const listener of [...listeners]) listener();
    };
    ctx.views.show("count", { sources: {}, tile, bump });
  },
})`;

function counter(): Listing {
  return {
    id: appId("pol", "count"),
    cid: codeCid(COUNT),
    publisher: "pol",
    name: "count",
    title: "计数",
    summary: "数一数",
    version: "1",
    notes: "",
    code: COUNT,
    grants: {},
    services: [],
    category: "工具",
    icon: "a-check",
    color: "teal",
    for: [],
    desk: true,
    at: 0,
  };
}

/** One app under market/, built as the workshop takes it and listed as pol's. */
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
  [...box.querySelectorAll<HTMLButtonElement>("#desk .grid .tile")].find((t) => t.querySelector("span")?.textContent === name);

test("with no network: an app installed gets its tile, what its model says follows the model and touches no other tile, and uninstalled it is gone", async () => {
  const { app, box } = await start();
  const { ctx, loader } = app;
  ctx.layout.go("/");
  await vi.waitFor(() => expect(box.querySelector("#desk .tile.add")).not.toBeNull(), { timeout: 5000 });
  expect([...box.querySelectorAll("#desk .grid .tile span")].map((s) => s.textContent)).toEqual(["护照", "数据舱", "添加应用"]);

  const apps = ctx.get("apps");
  const bulletin = await listing("bulletin");
  await apps?.install(bulletin, CITY, bulletin.grants);
  await apps?.install(counter(), CITY, {});
  await loader.await();
  expect(apps?.installed(appId("pol", "count"))?.error).toBeUndefined();
  await vi.waitFor(() => expect(tileOf(box, "计数")?.querySelector(".tile-count")?.textContent).toBe("1"), { timeout: 5000 });
  expect([...box.querySelectorAll("#desk .grid .tile span")].map((s) => s.textContent)).toEqual([
    "护照",
    "数据舱",
    "布告栏",
    "计数",
    "添加应用",
  ]);
  expect(tileOf(box, "计数")?.getAttribute("aria-label")).toBe("计数：1 项待办");

  // The model says one more: its tile says so, and nothing else on the desktop is touched. The frame says the page's
  // name a moment after a move lands (ui-layout frame.tsx Arrival): that is waited for first, so what is watched is
  // only what the model's word changes.
  await vi.waitFor(() => expect(box.querySelector("#route-announcer")?.textContent).not.toBe(""));
  const changed = new Set<Node>();
  const grid = box.querySelector("#desk .grid") as HTMLElement;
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
  expect(box.querySelector("#desk .grid")).toBe(grid);

  // Opened from its tile, the app's page is at its short name.
  (tileOf(box, "布告栏") as HTMLButtonElement).click();
  expect(ctx.layout.panelInfo.getSnapshot()).toMatchObject({ activePanelId: "bulletin", path: "/bulletin" });
  ctx.layout.go("/");
  await vi.waitFor(() => expect(tileOf(box, "计数")).toBeDefined());

  await apps?.uninstall(appId("pol", "count"));
  await vi.waitFor(() => expect(tileOf(box, "计数")).toBeUndefined());
  expect([...box.querySelectorAll("#desk .grid .tile span")].map((s) => s.textContent)).toEqual(["护照", "数据舱", "布告栏", "添加应用"]);
}, 30_000);
