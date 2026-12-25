// @vitest-environment happy-dom

import { createServer, type Server, type Socket } from "node:net";
import { type App, boot, type Layer } from "@pol/boot";
import { appSurface } from "@pol/boot/sandbox";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { cell, type Source } from "@pol/contract/source";
import type { CityView } from "@pol/device";
import { profiles } from "@pol/profiles";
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
      {
        op: "config",
        id: "apps",
        config: {
          shipped: [
            {
              name: "clock",
              title: "水钟",
              summary: "只存在本机",
              version: "1.0.0",
              category: "工具",
              icon: "a-sheet",
              color: "blue",
              default: false,
              for: [],
              desk: true,
              cid: "cid-clock-offline",
              grants: {},
              services: [],
            },
          ],
        },
      },
      { op: "config", id: "app-workshop", config: { city: CITY, label: "测试城" } },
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

async function start(): Promise<App> {
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  history.replaceState(null, "", "/");
  page = await boot(profiles.page, [layer(await silentHost())], { modules: MODULES });
  page.ctx.get("keys")?.load({ did: ME, signer: secretKeySigner(randomSecretKey()) });
  return page;
}

function mounted(ctx: Context): HTMLElement {
  const box = document.createElement("main");
  document.body.append(box);
  ctx.effect(() => ctx.uiRenderer.mount(box), "test.mount");
  return box;
}

test("with no network the workshop opens from local records and in-memory shipped apps with no error banner", async () => {
  const { ctx, loader } = await start();
  await loader.await();
  const box = mounted(ctx);
  ctx.layout.go("/workshop");
  await vi.waitFor(() => expect(box.querySelector(".ws-list")?.textContent).toContain("水钟"), { timeout: 5000 });
  expect(box.querySelector(".ws-list .err")).toBeNull();
  expect(box.querySelector(".apptitle")?.textContent).toBe("工坊");
  ctx.layout.go("/workshop/installed");
  await vi.waitFor(() => expect(box.querySelector(".ws-list .ui-empty-title")?.textContent).toBe("还没有安装应用。"));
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
