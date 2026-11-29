// @vitest-environment happy-dom

import { existsSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { appSurface } from "@pol/boot/sandbox";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { cell, type Source } from "@pol/contract/source";
import { appId, type CityView, codeCid, type Listing, manifestOf } from "@pol/device";
import { domain } from "@pol/locale/words";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { type Context, Service } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { buildApp } from "../../../scripts/build-market.ts";
import { profiles } from "../src/profiles.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const MARKET = join(import.meta.dirname, "..", "..", "..", "market");
const VIEWS = join(import.meta.dirname, "..", "..", "..", "packages", "ui", "src", "views");
const NOT_REWRITTEN = ["plaza", "tape", "podcast", "friends", "hack", "aide", "live"].find(
  (name) => existsSync(join(VIEWS, name)) && !(`@pol-market/${name}/client` in pageModules),
);
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";

let page: App | undefined;
let silent: Server | undefined;
const sockets = new Set<Socket>();

afterEach(async () => {
  await page?.dispose();
  globalThis.localStorage?.removeItem("pol.apps");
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

const MODULES = {
  ...deviceModules,
  "@pol/device/city": async () => StandInCity,
  "test-offline": async () => OFFLINE,
  ...pageModules,
};

async function start(): Promise<App> {
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  page = await boot(profiles.page, [layer(await silentHost())], { modules: MODULES });
  page.ctx.get("keys")?.load({ did: ME, signer: secretKeySigner(randomSecretKey()) });
  return page;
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

function mounted(ctx: Context): HTMLElement {
  const box = document.createElement("main");
  document.body.append(box);
  ctx.effect(() => ctx.uiRenderer.mount(box), "test.mount");
  return box;
}

const OLD_CODE = `(require) => ({ name: "bulletin", inject: ["views"], apply(ctx) { ctx.views.show("bulletin", { notices: () => [] }); } })`;
const older = (now: Listing, grants: Listing["grants"]): Listing => ({
  ...now,
  code: OLD_CODE,
  cid: codeCid(OLD_CODE),
  version: "0.0.1",
  grants,
});

const tOs = domain("os");
const tWorkshop = domain("pol-workshop");

test("an app's older package beside its new interface: no error, the interface waits, the page says it is opening; the newer package draws the new page", async () => {
  const { ctx, loader } = await start();
  const apps = ctx.get("apps");
  const bulletin = await listing("bulletin");
  await apps?.install(older(bulletin, bulletin.grants), CITY, bulletin.grants);
  await loader.await();
  expect(apps?.installed(bulletin.id)).toMatchObject({ version: "0.0.1", error: undefined, client: true, waiting: undefined });
  expect(loader.store[`app-${bulletin.id}-ui`]).toBeDefined();
  expect(ctx.get("model.bulletin")).toBeUndefined();
  expect(ctx.slots.entriesOfSlot("main").some((e) => e.options.key === "bulletin")).toBe(false);

  const box = mounted(ctx);
  ctx.layout.go("/bulletin");
  await vi.waitFor(() => expect(box.querySelector(".pol-page .ui-skel")).not.toBeNull(), { timeout: 5000 });

  await apps?.follow([bulletin]);
  await loader.await();
  expect(apps?.installed(bulletin.id)).toMatchObject({ version: bulletin.version, error: undefined });
  const model = ctx.get("model.bulletin");
  expect(model).toBeDefined();
  expect(
    ctx
      .get("views")
      ?.shown()
      .filter((s) => s.view === "bulletin"),
  ).toEqual([{ plugin: "bulletin", view: "bulletin", api: model }]);
  await vi.waitFor(() => expect(box.querySelector(".pol-page .bb-compose")).not.toBeNull(), { timeout: 5000 });
  expect(box.querySelector(".pol-page .kit")).toBeNull();
}, 30_000);

test("a newer package that asks for more than the person agreed to waits for them: the page says so, with the way to its card in the workshop", async () => {
  const { ctx, loader } = await start();
  const apps = ctx.get("apps");
  const bulletin = await listing("bulletin");
  expect(Object.keys(bulletin.grants).length).toBeGreaterThan(0);
  await apps?.install(older(bulletin, {}), CITY, {});
  await loader.await();
  await apps?.follow([bulletin]);
  expect(apps?.installed(bulletin.id)?.waiting).toMatchObject({ version: bulletin.version });

  const box = mounted(ctx);
  ctx.layout.go("/bulletin");
  const said = tWorkshop("{version} 多要了授权，等你同意", { version: bulletin.version });
  await vi.waitFor(() => expect(box.querySelector(".pol-page .kit p")?.textContent).toBe(`${tWorkshop("新版本")} ${said}`), {
    timeout: 5000,
  });
  expect(ctx.get("model.bulletin")).toBeUndefined();
  const way = box.querySelector(".pol-page .kit .acts button") as HTMLButtonElement;
  expect(way.textContent).toBe(tOs("前往工坊"));
  way.click();
  expect(ctx.layout.panelInfo.getSnapshot().path).toBe(`/workshop/app/${bulletin.id}`);
}, 30_000);

test("an app that follows a newer version while its page is open: no error, the newer model drawn, the older one's service and showing gone", async () => {
  const { ctx, loader } = await start();
  const apps = ctx.get("apps");
  const bulletin = await listing("bulletin");
  await apps?.install(bulletin, CITY, bulletin.grants);
  await loader.await();
  const box = mounted(ctx);
  ctx.layout.go("/bulletin");
  await vi.waitFor(() => expect(box.querySelector(".pol-page .bb-compose")).not.toBeNull(), { timeout: 5000 });
  const before = ctx.get("model.bulletin");
  expect(before).toBeDefined();

  const code = `${bulletin.code}\n// newer`;
  const newer: Listing = { ...bulletin, code, cid: codeCid(code), version: "9.9.9" };
  await apps?.follow([newer]);
  await loader.await();
  expect(apps?.installed(bulletin.id)).toMatchObject({ version: "9.9.9", error: undefined });
  const after = ctx.get("model.bulletin");
  expect(after).toBeDefined();
  expect(after).not.toBe(before);
  expect(
    ctx
      .get("views")
      ?.shown()
      .filter((s) => s.view === "bulletin"),
  ).toEqual([{ plugin: "bulletin", view: "bulletin", api: after }]);
  expect(ctx.slots.entriesOfSlot("main").filter((e) => e.options.key === "bulletin")).toHaveLength(1);
  await vi.waitFor(() => expect(box.querySelector(".pol-page .bb-compose")).not.toBeNull(), { timeout: 5000 });
}, 30_000);

test.skipIf(NOT_REWRITTEN === undefined)(
  "an app not rewritten yet, an older package with no interface row, is drawn by the React layer's view as before",
  async () => {
    const name = NOT_REWRITTEN as string;
    const { ctx, loader } = await start();
    const apps = ctx.get("apps");
    const app = await listing(name);
    await apps?.install(app, CITY, app.grants);
    await loader.await();
    expect(apps?.installed(app.id)).toMatchObject({ error: undefined, client: false });
    expect(loader.store[`app-${app.id}-ui`]).toBeUndefined();
    const box = mounted(ctx);
    ctx.layout.go(`/${name}`);
    await vi.waitFor(() => expect(box.querySelector(".pol-page .ui-root")?.childElementCount).toBeGreaterThan(0), { timeout: 10_000 });
  },
  30_000,
);
