// @vitest-environment happy-dom
//
// 工坊 as the device's page runs it: the page profile through the loader,
// with the workshop's row as pol-device names it and its interface plugin's
// as pol-page does (app-workshop-ui). With no network at all the page opens at /workshop
// from what this device keeps, and says the apps that came with pol could
// not be had; with the workshop's row taken out, its page is gone.
//
// The city is a stand-in that says the person lives there: who holds an
// office is the kernel's work, tested where it is done (packages/device).

import { createServer, type Server, type Socket } from "node:net";
import { type App, boot, type Layer } from "@pol/boot";
import { appSurface } from "@pol/boot/sandbox";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { profiles } from "@pol/cli";
import { cell, type Source } from "@pol/contract/source";
import type { CityView } from "@pol/device";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { type Context, Service } from "cordis";
import { afterEach, expect, test, vi } from "vitest";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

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

/** The city, standing in for the kernel's: the person on this device lives there. */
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
      roles: [],
      residents: me === undefined ? [] : [me],
      holders: { coordinator: [], curator: [], inviter: [] },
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
      // The workshop as the page configures it (apps/web main.ts), its catalogue where the page serves it.
      { op: "config", id: "app-workshop", config: { city: CITY, label: "测试城", catalog: "http://page.invalid/market/index.json" } },
    ],
  };
}

const MODULES = {
  ...deviceModules,
  ...pageModules,
  "@pol/device/city": async () => StandInCity,
  "test-offline": async () => OFFLINE,
  "@pol/app-workshop": () => import("../src/index.ts"),
};

/** The page, with nothing answering on the network and the person signed in. */
async function start(): Promise<App> {
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  history.replaceState(null, "", "/");
  page = await boot(profiles.page, [layer(await silentHost())], { modules: MODULES });
  page.ctx.get("keys")?.load({ did: ME, signer: secretKeySigner(randomSecretKey()) });
  return page;
}

/** The renderer mounted on a box in the body, as the page mounts it on <main id="app">. */
function mounted(ctx: Context): HTMLElement {
  const box = document.createElement("main");
  document.body.append(box);
  ctx.effect(() => ctx.uiRenderer.mount(box), "test.mount");
  return box;
}

test("with no network the workshop opens from what this device keeps, and says the apps that came with pol could not be had", async () => {
  const { ctx, loader } = await start();
  await loader.await();
  const box = mounted(ctx);
  ctx.layout.go("/workshop");
  await vi.waitFor(() => expect(box.querySelector(".ws-list .empty")?.textContent).toBe("暂无应用"), { timeout: 5000 });
  expect(box.querySelector(".ws-list .err")?.textContent).toBe("无法连接到本城。这一步需要联网。");
  expect(box.querySelector(".apptitle")?.textContent).toBe("工坊");
  // 已装 is there too, with what came with pol.
  ctx.layout.go("/workshop/installed");
  await vi.waitFor(() => expect(box.querySelector(".ws-list .empty")?.textContent).toBe("还没有。"));
  expect(box.querySelector(".ws-list .ws-system")?.getAttribute("href")).toBe("/workshop/system");
}, 30_000);

test("with the workshop's row taken out, its page is gone, and its interface with it", async () => {
  const { ctx, loader } = await start();
  await loader.await();
  const box = mounted(ctx);
  ctx.layout.go("/workshop");
  await vi.waitFor(() => expect(box.querySelector(".app")).not.toBeNull(), { timeout: 5000 });
  expect(ctx.layout.pages().some((p) => p.key === "workshop")).toBe(true);

  await loader.remove("app-workshop");
  await vi.waitFor(() => expect(box.querySelector(".app")).toBeNull());
  expect(ctx.layout.pages().some((p) => p.key === "workshop")).toBe(false);
  expect(
    ctx
      .get("slots")
      ?.entriesOfSlot("main")
      .some((e) => e.options.key === "workshop"),
  ).toBe(false);
}, 30_000);
