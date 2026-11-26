// @vitest-environment happy-dom
//
// The city's parts on the page as the page starts it (apps/web main.ts): the
// page profile through the loader, with no network at all (zumind 0143), and
// the renderer mounted on <main id="app">. A page with the shell's bar (an
// app's page with none of its own, here an app not installed) draws it and the city's line from ui-city's factories; with no
// way to the city the bar's mark says 离线 and the line how old what is here
// is; the line moves while the device and the city read each other's records
// for the first time, shows green as that ends and then goes; and the city's
// mark opens the city's sheet over the page, which lists the cities this
// device keeps.

import { createServer, type Server, type Socket } from "node:net";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import type { SyncStatus } from "@pol/device";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { profiles } from "../src/profiles.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let page: App | undefined;
let silent: Server | undefined;
const sockets = new Set<Socket>();

afterEach(async () => {
  await page?.dispose();
  page = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => (silent ? silent.close(() => resolve()) : resolve()));
  silent = undefined;
  history.replaceState(null, "", "/");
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

/** The way out to the city's host goes nowhere: every request through ctx.link fails as a browser with no network fails it. */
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
      { op: "config", id: "app-workshop", config: { catalog: `${nowhere}/market/index.json`, followAfterMs: 0 } },
    ],
  };
}

const MODULES = {
  ...deviceModules,
  ...pageModules,
  "@pol/app-hall": () => import("@pol/app-hall"),
  "@pol/app-workshop": () => import("@pol/app-workshop"),
  "test-offline": async () => OFFLINE,
};

async function open(address: string): Promise<{ ctx: Context; app: HTMLElement }> {
  history.replaceState(null, "", address);
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  page = await boot(profiles.page, [layer(await silentHost())], { modules: MODULES });
  const app = Object.assign(document.createElement("main"), { id: "app" });
  document.body.append(app);
  const { ctx } = page;
  ctx.inject(["uiRenderer"], (c: Context) => {
    c.effect(() => c.uiRenderer.mount(app), "page.mount");
  });
  return { ctx, app };
}

test("with no way to the city the page is drawn all the same, the bar's end says 离线, and the line under it how old what is here is", async () => {
  const { ctx, app } = await open("/app/nothing");
  await vi.waitFor(() => expect(app.querySelector(".pol-page .v2bar .city-bar-word")).not.toBeNull(), { timeout: 10_000 });
  // Only the desktop switches cities: a page's bar has no city's mark.
  expect(app.querySelector(".pol-page .v2bar .sigil")).toBeNull();
  vi.spyOn(ctx.sync, "status").mockReturnValue({ ...ctx.sync.status(), link: "down", syncedAt: undefined });
  ctx.emit("sync/status");
  // Said once it has held a moment (ui-city steady.ts): a network that comes and goes does not flip it.
  await vi.waitFor(() => expect(app.querySelector(".v2bar .city-bar-word .city-word")?.textContent).toBe("离线"), { timeout: 3000 });
  expect(app.querySelector(".v2bar + .city-line")?.getAttribute("data-flow")).toBe("off");
  expect(app.querySelector(".city-line .city-line-bar")?.className).toBe("city-line-bar off");
  expect(document.documentElement.dataset.link).toBe("down");
});

test("the line moves while records are read for the first time, shows green as that ends, then goes", async () => {
  const { ctx, app } = await open("/app/nothing");
  await vi.waitFor(() => expect(app.querySelector(".pol-page .v2bar + .city-line")).not.toBeNull(), { timeout: 10_000 });
  const status = vi.spyOn(ctx.sync, "status");
  const base: SyncStatus = { ...ctx.sync.status(), link: "up", pending: 0, held: undefined };
  status.mockReturnValue({ ...base, first: { done: 2, of: 5 } });
  ctx.emit("sync/status");
  const line = (): Element | null => app.querySelector(".v2bar + .city-line");
  await vi.waitFor(() => expect(line()?.textContent).toBe("同步中"));
  expect(line()?.querySelector(".city-line-bar")?.className).toBe("city-line-bar both");
  status.mockReturnValue({ ...base, first: undefined, syncedAt: Date.now() });
  ctx.emit("sync/status");
  // Over once no set has been read for the first time for a moment (ui-city state.ts).
  await vi.waitFor(() => expect(line()?.querySelector(".city-line-bar")?.className).toBe("city-line-bar done"), { timeout: 5000 });
  // Then the road's hairline, saying nothing (the line is always there, so that it moves nothing).
  await vi.waitFor(() => expect(line()?.hasAttribute("data-flow")).toBe(false), { timeout: 3000 });
});

test("the desktop's city button opens the city's sheet over the page, listing this city and the others this device keeps", async () => {
  const { ctx, app } = await open("/");
  await vi.waitFor(() => expect(app.querySelector(".pol-page .city-btn")).not.toBeNull(), { timeout: 10_000 });
  ctx.places.add({ did: "did:zu:otherotherotherotherother", host: "https://other.example", name: "另一座城" });
  (app.querySelector(".city-btn") as HTMLElement).click();
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet.city-sheet")).not.toBeNull());
  const rows = [...document.querySelectorAll(".city-sheet-cities > .city-list > li")].map((li) => li.textContent ?? "");
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatch(/✓$/);
  expect(rows[1]).toContain("另一座城");
  // Only visited: it can be removed from the list.
  expect(document.querySelector(".city-drop")?.getAttribute("aria-label")).toBe("从列表中移除 另一座城");
});
