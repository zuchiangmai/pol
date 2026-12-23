// @vitest-environment happy-dom

import { createServer, type Server, type Socket } from "node:net";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import type { SyncStatus } from "@pol/device";
import { profiles } from "@pol/profiles";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";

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

test("with no way to the city the page is drawn all the same, the bar's end shows the offline capsule, and the line stays quiet", async () => {
  const { ctx, app } = await open("/app/nothing");
  await vi.waitFor(() => expect(app.querySelector(".pol-page .v2bar .city-bar-word")).not.toBeNull(), { timeout: 10_000 });
  expect(app.querySelector(".pol-page .v2bar .sigil")).toBeNull();
  vi.spyOn(ctx.sync, "status").mockReturnValue({ ...ctx.sync.status(), link: "down", syncedAt: undefined });
  ctx.emit("sync/status");
  await vi.waitFor(
    () => expect(app.querySelector(".v2bar .city-bar-word .city-status-pill.off .city-status-label")?.textContent).toBe("离线"),
    { timeout: 3000 },
  );
  expect(app.querySelector(".v2bar + .city-line")?.getAttribute("aria-hidden")).toBe("true");
  expect(app.querySelector(".v2bar + .city-line")?.textContent).toBe("");
  expect(document.documentElement.dataset.link).toBe("down");
});

test("the status capsule shows syncing progress while records are read for the first time, then done, then clears", async () => {
  const { ctx, app } = await open("/app/nothing");
  await vi.waitFor(() => expect(app.querySelector(".pol-page .v2bar + .city-line")).not.toBeNull(), { timeout: 10_000 });
  const status = vi.spyOn(ctx.sync, "status");
  const base: SyncStatus = { ...ctx.sync.status(), link: "up", pending: 0, held: undefined };
  status.mockReturnValue({ ...base, first: { done: 2, of: 5 } });
  ctx.emit("sync/status");
  const pill = (): Element | null => app.querySelector(".v2bar .city-bar-word .city-status-pill");
  await vi.waitFor(() => expect(pill()?.className).toBe("city-status-pill both"));
  expect(pill()?.querySelector(".city-status-label")?.textContent).toBe("同步中 40%");
  expect(pill()?.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("40");
  expect(app.querySelector(".v2bar + .city-line")?.textContent).toBe("");
  status.mockReturnValue({ ...base, first: undefined, syncedAt: Date.now() });
  ctx.emit("sync/status");
  await vi.waitFor(() => expect(pill()?.className).toBe("city-status-pill done"), { timeout: 5000 });
  await vi.waitFor(() => expect(pill()).toBeNull(), { timeout: 3000 });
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
  expect(document.querySelector(".city-drop")?.getAttribute("aria-label")).toBe("从列表中移除 另一座城");
});
