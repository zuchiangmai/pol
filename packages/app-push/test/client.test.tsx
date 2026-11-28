// @vitest-environment happy-dom
//
// 出品 as the device's page runs it: the page profile through the loader with
// the page's module table, whose bundle carries 出品's interface row
// (app-push-ui), with no network at all. Its page is drawn in `main` at /push; a resident picks an
// app file and publishes it, which is kept on this device, and the page says
// it is not sent yet; a new version too; unloading 出品's row takes the model
// away, and the page and its address with it.
//
// The city is a stand-in for who lives in it: the person is a resident.
// Whether someone is a resident is the kernel's reading of the city's
// records, tested where it is done (packages/device); 出品 with a real city
// and its host is in push.test.ts.

import { createServer, type Server, type Socket } from "node:net";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { profiles } from "@pol/cli";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";

vi.hoisted(() => {
  Object.defineProperty(globalThis.navigator, "languages", { value: ["zh-Hans"], configurable: true });
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";

vi.mock("@pol/contract/city", async (original) => {
  const city = await original<typeof import("@pol/contract/city")>();
  return {
    ...city,
    // The stand-in: the city as the records here say it, with the person living in it.
    readCity: async (...args: Parameters<typeof city.readCity>) => {
      const read = await city.readCity(...args);
      return { ...read, state: { ...read.state, residents: new Set([...read.state.residents, ME]) } };
    },
    readCityLocal: async (...args: Parameters<typeof city.readCityLocal>) => {
      const read = await city.readCityLocal(...args);
      return { ...read, state: { ...read.state, residents: new Set([...read.state.residents, ME]) } };
    },
  };
});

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
      { op: "config", id: "app-push", config: { city: CITY, label: "本城" } },
    ],
  };
}

const bundle = (inject: string[], grants: object): string =>
  `(require) => ({ inject: ${JSON.stringify(inject)}, grants: ${JSON.stringify(grants)}, apply(ctx) {} })`;
const MINUTES = bundle(["views"], { data: { read: ["minutes/note"], write: ["minutes/note"] } });

/** The renderer mounted on a box in the body, as the page mounts it on <main id="app">. */
function mounted(ctx: Context): HTMLElement {
  const box = document.createElement("main");
  document.body.append(box);
  ctx.effect(() => ctx.uiRenderer.mount(box), "test.mount");
  return box;
}

/** The button whose text is `label`. */
const button = (box: HTMLElement, label: string): HTMLButtonElement | undefined =>
  [...box.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement | undefined;

/** Types into the input of the field captioned `label`. */
function type(box: HTMLElement, label: string, value: string): void {
  const field = [...box.querySelectorAll("label.fld")].find((l) => l.querySelector(".cap")?.textContent === label);
  const input = field?.querySelector("input") as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Picks an app file in the file box, as the browser's file input hands it over. */
function pick(box: HTMLElement, name: string, text: string): void {
  const input = box.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [new File([text], name, { type: "text/javascript" })], configurable: true });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

test("with no network, 出品's page is drawn at /push, an app is published and says it is not sent; unloaded, it is gone", async () => {
  // No network at all: what does not go through ctx.link (the page's catalogue) fails as the browser's fetch would.
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  page = await boot(profiles.page, [layer(await silentHost())], {
    modules: {
      ...deviceModules,
      ...pageModules,
      "test-offline": async () => OFFLINE,
      "@pol/app-push": () => import("../src/index.ts"),
      "@pol/app-push/client": () => import("../src/client/index.ts"),
    },
  });
  const { ctx, loader } = page;
  ctx.get("keys")?.load({ did: ME, signer: secretKeySigner(randomSecretKey()) });

  const box = mounted(ctx);
  ctx.layout.go("/push");
  expect(ctx.layout.panelInfo.getSnapshot()).toMatchObject({ activePanelId: "push", path: "/push" });
  const pushPages = () => ctx.slots.entriesOfSlot("main").filter((e) => e.options.key === "push");
  await vi.waitFor(() => expect(pushPages()).toHaveLength(1));
  await vi.waitFor(() => expect(box.querySelector(".push .empty b")?.textContent).toBe("你还没有发布应用"), { timeout: 5000 });

  (button(box, "新应用") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector('input[type="file"]')).not.toBeNull());
  pick(box, "minutes-1.2.0.js", MINUTES);
  await vi.waitFor(() => expect(box.querySelector(".file b")?.textContent).toBe("minutes-1.2.0.js"));
  type(box, "名称", "会议纪要");
  await vi.waitFor(() => expect(button(box, "发布")?.disabled).toBe(false));
  (button(box, "发布") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector(".hero h3")?.textContent).toBe("会议纪要"), { timeout: 5000 });
  await vi.waitFor(() => expect(box.querySelector(".hero .unsent")).not.toBeNull());
  expect(await ctx.get("store")?.query({ to: CITY, type: "app/listing" })).toMatchObject([{ pending: true }]);

  // A new version: the number is to be written.
  (button(box, "发新版本") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(button(box, "发布")?.disabled).toBe(true));
  type(box, "版本", "1.2.1");
  await vi.waitFor(() => expect(button(box, "发布 1.2.1")?.disabled).toBe(false));
  (button(box, "发布 1.2.1") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector(".facts")?.textContent).toContain("1.2.1"), { timeout: 5000 });
  expect(box.querySelector(".hero .unsent")).not.toBeNull();

  loader.remove("app-push");
  await loader.await();
  await vi.waitFor(() => expect(box.querySelector(".push")).toBeNull());
  expect(pushPages()).toHaveLength(0);
  expect(ctx.layout.panelInfo.getSnapshot().activePanelId).toBeNull();
}, 30_000);

test("with no identity on the device, 新应用 opens the form, and publishing goes to the store, which asks for one and refuses", async () => {
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  page = await boot(profiles.page, [layer(await silentHost())], {
    modules: {
      ...deviceModules,
      ...pageModules,
      "test-offline": async () => OFFLINE,
      "@pol/app-push": () => import("../src/index.ts"),
      "@pol/app-push/client": () => import("../src/client/index.ts"),
    },
  });
  const { ctx } = page;
  const asked: string[] = [];
  ctx.on("store/no-identity", (type) => {
    asked.push(type);
    return undefined;
  });
  const box = mounted(ctx);
  ctx.layout.go("/push");
  // Nothing of theirs to read yet: the list is empty, and a new app may be started.
  await vi.waitFor(() => expect(box.querySelector(".push .empty b")?.textContent).toBe("你还没有发布应用"), { timeout: 5000 });
  (button(box, "新应用") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector('input[type="file"]')).not.toBeNull());
  pick(box, "minutes-1.2.0.js", MINUTES);
  await vi.waitFor(() => expect(box.querySelector(".file b")?.textContent).toBe("minutes-1.2.0.js"));
  type(box, "名称", "会议纪要");
  await vi.waitFor(() => expect(button(box, "发布")?.disabled).toBe(false));
  (button(box, "发布") as HTMLButtonElement).click();

  // The store asked for an identity before it refused; the form says why, as it says any refusal.
  await vi.waitFor(() => expect(asked).toEqual(["app/listing"]), { timeout: 5000 });
  await vi.waitFor(() => expect(box.querySelector(".push .err")?.textContent).toBe("这台设备上还没有打开身份。"));
  expect(await ctx.get("store")?.query({ to: CITY, type: "app/listing" })).toEqual([]);
}, 30_000);
