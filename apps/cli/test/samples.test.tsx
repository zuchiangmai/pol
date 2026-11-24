// @vitest-environment happy-dom
//
// The two apps written after DeepSeek Harness (布告栏, 水钟), as the device's
// page runs them: the page profile through the loader with the page's module
// table and the apps' interface plugins in it; each app built as the
// workshop takes it, installed as pol's, run in its compartment. Installed,
// its page is drawn at its address under the layout's frame, mounted as the
// page mounts it; uninstalled, it is gone. With no network at all the page
// opens, a notice is written, and it says it has not been sent.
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
      { op: "config", id: "ui-city", config: { city: CITY, label: "测试城" } },
      // A set read for the first time answers from what is here at once: nothing will come from the host.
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

/** The page, with nothing answering on the network and the person signed in. */
async function start(): Promise<App> {
  // No network at all: what does not go through ctx.link (the garden's names) fails as the browser's fetch would.
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  page = await boot(profiles.page, [layer(await silentHost())], { modules: MODULES });
  page.ctx.get("keys")?.load({ did: ME, signer: secretKeySigner(randomSecretKey()) });
  return page;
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

/** The renderer mounted on a box in the body, as the page mounts it on <main id="app">. */
function mounted(ctx: Context): HTMLElement {
  const box = document.createElement("main");
  document.body.append(box);
  ctx.effect(() => ctx.uiRenderer.mount(box), "test.mount");
  return box;
}

test("布告栏 installed with no network: its page is drawn, a notice is written and says it was not sent; uninstalled, it is gone", async () => {
  const { ctx, loader } = await start();
  const apps = ctx.get("apps");
  const bulletin = await listing("bulletin");
  await apps?.install(bulletin, CITY, bulletin.grants);
  await loader.await();
  expect(apps?.installed(bulletin.id)?.error).toBeUndefined();
  const ui = ctx.get("ui");
  await vi.waitFor(() => expect(ui?.has("bulletin")).toBe(true));
  const box = mounted(ctx);
  // An installed app's page is at its short name.
  ctx.layout.go("/bulletin");
  expect(ctx.layout.panelInfo.getSnapshot()).toMatchObject({ activePanelId: "bulletin", app: bulletin.id });
  await vi.waitFor(() => expect(box.querySelector(".bb-compose")).not.toBeNull(), { timeout: 5000 });
  expect(box.querySelector(".city-mark")?.getAttribute("title")).toBe("测试城");
  expect(box.querySelector(".bb-notes")?.textContent).toBe("暂无告示");

  const area = box.querySelector(".bb-compose textarea") as HTMLTextAreaElement;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, "周五停水");
  area.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect((box.querySelector(".bb-post") as HTMLButtonElement).disabled).toBe(false));
  (box.querySelector(".bb-post") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector(".bb-note p")?.textContent).toBe("周五停水"), { timeout: 5000 });
  expect(box.querySelector(".bb-note .unsent")).not.toBeNull();
  expect(await ctx.get("store")?.query({ type: "notice/post", to: CITY })).toMatchObject([{ pending: true }]);

  await apps?.uninstall(bulletin.id);
  await vi.waitFor(() => expect(box.querySelector(".bb")).toBeNull());
  // Its address leads nowhere now: the page says so.
  await vi.waitFor(() => expect(box.querySelector(".pol-page .v2page")).not.toBeNull());
  expect(ui?.has("bulletin")).toBe(false);
  expect(loader.store[`app-${bulletin.id}-ui`]).toBeUndefined();
}, 30_000);

test("水钟 installed with no network: its page is drawn from what this device keeps; uninstalled, it is gone", async () => {
  const { ctx, loader } = await start();
  const apps = ctx.get("apps");
  const clock = await listing("clock");
  await apps?.install(clock, CITY, clock.grants);
  await loader.await();
  expect(apps?.installed(clock.id)?.error).toBeUndefined();
  const ui = ctx.get("ui");
  await vi.waitFor(() => expect(ui?.has("clock")).toBe(true));
  const box = mounted(ctx);
  ctx.layout.go("/clock");
  await vi.waitFor(() => expect(box.querySelector(".ck-head h1")?.textContent).toBe("水钟"), { timeout: 5000 });
  expect(box.querySelector(".ck .empty")?.textContent).toBe("暂无记录");

  await apps?.uninstall(clock.id);
  await vi.waitFor(() => expect(box.querySelector(".ck")).toBeNull());
  expect(ui?.has("clock")).toBe(false);
}, 30_000);
