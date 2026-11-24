// @vitest-environment happy-dom
//
// 日志 and the page for an address that leads nowhere (packages/client
// ui-notes), as the device's page runs them: the page profile through the
// loader with the page's module table, with no network at all, the person
// signed in, and the renderer mounted on <main id="app">. A note written at
// /notes is in the list at once and says it has not been sent; an address
// nobody registered says so; one of V0.2's apps at its old address is said to
// be missing, and once it is installed the address is that app's page. When
// the row is unloaded, 日志 and its address are gone.

import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { appId, codeCid, type Listing, manifestOf } from "@pol/device";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildApp } from "../../../scripts/build-market.ts";
import { profiles } from "../src/profiles.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const MARKET = join(import.meta.dirname, "..", "..", "..", "market");
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";

let page: App | undefined;
let silent: Server | undefined;
const sockets = new Set<Socket>();

beforeEach(() => history.replaceState(null, "", "/"));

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
      { op: "config", id: "sync", config: { city: CITY, firstReadMs: 0 } },
    ],
  };
}

const MODULES = { ...deviceModules, "test-offline": async () => OFFLINE, ...pageModules };

/** The page with nothing answering on the network and the person signed in, mounted as main.ts mounts it. */
async function open(): Promise<{ ctx: Context; app: HTMLElement; loader: App["loader"] }> {
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  page = await boot(profiles.page, [layer(await silentHost())], { modules: MODULES });
  const { ctx, loader } = page;
  ctx.get("keys")?.load({ did: ME, signer: secretKeySigner(randomSecretKey()) });
  const app = Object.assign(document.createElement("main"), { id: "app" });
  document.body.append(app);
  ctx.effect(() => ctx.uiRenderer.mount(app), "test.mount");
  return { ctx, app, loader };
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

const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;

test("with no network a note written at /notes is in the list at once and says it has not been sent; unloaded, 日志 is gone", async () => {
  const { ctx, app, loader } = await open();
  ctx.layout.go("/notes");
  await vi.waitFor(() => expect(app.querySelector(".pol-page [data-slot=main] > .v2page h1")?.textContent).toBe("日志"), { timeout: 5000 });
  await vi.waitFor(() => expect(app.querySelector(".v2page .body > p.muted:last-child")?.textContent).toBe("暂无记录"));

  const area = app.querySelector("textarea") as HTMLTextAreaElement;
  setValue?.call(area, "断网时写的");
  area.dispatchEvent(new Event("input", { bubbles: true }));
  (app.querySelector(".v2page .acts button") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(app.querySelector(".records li div")?.textContent).toBe("断网时写的"), { timeout: 5000 });
  expect(app.querySelector(".records .unsent")?.textContent).toContain("未发送");
  // The box is emptied once the write has resolved, which may come after the list has the note (the store tells the
  // list first when the page is busy).
  await vi.waitFor(() => expect((app.querySelector("textarea") as HTMLTextAreaElement).value).toBe(""));
  expect(await ctx.get("store")?.query({ type: "pol/note", by: ME })).toMatchObject([{ body: { text: "断网时写的" }, pending: true }]);

  // The row unloaded: 日志's address leads nowhere, and nothing draws it.
  await loader.update("ui-notes", { disabled: true });
  await vi.waitFor(() => expect(app.querySelector(".v2page")).toBeNull());
  expect(ctx.layout.panelInfo.getSnapshot()).toMatchObject({ activePanelId: null, missing: { kind: "none" } });
}, 30_000);

test("an address nobody registered says the page is not there, and leads to the desktop", async () => {
  const { ctx, app } = await open();
  ctx.layout.go("/nowhere/at/all");
  await vi.waitFor(() => expect(app.querySelector(".pol-page [data-slot=main] > .v2page h1")?.textContent).toBe("找不到这个页面"), {
    timeout: 5000,
  });
  expect(app.querySelector(".v2page .ms-path")?.textContent).toBe("/nowhere/at/all");
  expect(app.querySelector(".v2page .ms-desc")?.textContent).toBe("地址可能输入有误，或该页面已移除。");
  (app.querySelector(".v2page .acts button") as HTMLButtonElement).click();
  expect(ctx.layout.panelInfo.getSnapshot().path).toBe("/");
}, 30_000);

test("one of V0.2's apps at its old address is missing until it is installed; then the address is the app's page", async () => {
  const { ctx, app, loader } = await open();
  ctx.layout.go("/bulletin");
  await vi.waitFor(() => expect(app.querySelector(".pol-page [data-slot=main] > .v2page h1")?.textContent).toBe("布告栏"), {
    timeout: 5000,
  });
  // 布告栏 is not one of the city's defaults: it will not come by itself.
  expect(app.querySelector(".v2page .ms-desc")?.textContent).toBe("未安装此应用");
  expect(app.querySelector(".v2page .acts button")?.textContent).toBe("前往工坊");

  const apps = ctx.get("apps");
  const bulletin = await listing("bulletin");
  await apps?.install(bulletin, CITY, bulletin.grants);
  await loader.await();
  await vi.waitFor(() => expect(ctx.layout.panelInfo.getSnapshot()).toMatchObject({ activePanelId: "bulletin", missing: null }), {
    timeout: 5000,
  });
  await vi.waitFor(() => expect(app.querySelector(".bb")).not.toBeNull(), { timeout: 5000 });
  expect(app.querySelector(".v2page")).toBeNull();
}, 30_000);
