// @vitest-environment happy-dom
//
// A closed city (zumind 0184, phase two) as the device's page shows it, with
// no network at all: the page profile through the loader, the kernel's own
// ctx.city, and the city's card on this device. Every page says once, under
// its bar, that the city closed and can only be viewed; 设置 › 城 has only the
// rows of a closed city. When the city's next card opens it again, the line
// goes and the page is as before, with no reload.

import { createServer, type Server, type Socket } from "node:net";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { bodyCid, randomSecretKey, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { profiles } from "../src/profiles.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const CLOSED_AT = Date.UTC(2026, 10, 20, 9);
const city = secretKeySigner(randomSecretKey());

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

/** A host that takes the connection and never answers. */
function silentHost(): Promise<string> {
  return new Promise((resolve, reject) => {
    silent = createServer((socket) => sockets.add(socket)).listen(0, "127.0.0.1", () => {
      const address = silent?.address();
      if (typeof address === "object" && address !== null) resolve(`http://127.0.0.1:${address.port}`);
      else reject(new Error("no port"));
    });
  });
}

/** Every request to the city's host fails as a browser with no network fails it. */
const OFFLINE = {
  name: "offline",
  apply(ctx: Context) {
    ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    // The city's key is known here without asking the directory, which cannot be reached.
    ctx.on("store/is-key", (by, pub) => (by === CITY ? Promise.resolve(pub === city.pub) : undefined));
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
      { op: "config", id: "city", config: { city: CITY, label: "海边村" } },
      { op: "config", id: "ui-city", config: { city: CITY, label: "海边村" } },
      { op: "config", id: "sync", config: { city: CITY, firstReadMs: 0 } },
    ],
  };
}

/** The page's module table, as apps/web main.ts has it, with 设置 and the passport (which tells 设置 how long a stay was). */
const MODULES = {
  ...deviceModules,
  ...pageModules,
  "@pol/app-hall": () => import("@pol/app-hall"),
  "@pol/app-passport": () => import("@pol/app-passport"),
  "test-offline": async () => OFFLINE,
};

/** The city signs its card: closed at `closed`, or open when it is undefined. */
async function card(ctx: Context, at: number, closed?: number): Promise<void> {
  const body: ValueMap = closed === undefined ? { name: "海边村" } : { name: "海边村", closed };
  const header = await signRecord({ by: CITY, to: CITY, type: "pol/city", key: "card", at, body: bodyCid(body) }, city);
  expect(await ctx.get("store")?.accept(header, body)).toBe("kept");
}

function mounted(ctx: Context): HTMLElement {
  const box = document.createElement("main");
  document.body.append(box);
  ctx.effect(() => ctx.uiRenderer.mount(box), "test.mount");
  return box;
}

test("with no network, a closed city's pages say so once under the bar and 设置 › 城 has its four rows; reopened, both go back", async () => {
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  page = await boot(profiles.page, [layer(await silentHost())], { modules: MODULES });
  const { ctx } = page;
  ctx.get("keys")?.load({ did: ME, signer: secretKeySigner(randomSecretKey()) });
  await card(ctx, CLOSED_AT, CLOSED_AT);
  // The kernel's own city knows it from the card on this device.
  await vi.waitFor(() => expect(ctx.city.now().closed).toBe(CLOSED_AT));

  const box = mounted(ctx);
  ctx.layout.go(`/settings/hall/cities/${encodeURIComponent(CITY)}`);
  const note = (): string | null | undefined => box.querySelector(".city-closed-note")?.textContent;
  await vi.waitFor(() => expect(note()).toBe("这座城已于 2026年11月20日关闭，只能查看。"), { timeout: 5000 });
  // Drawn once, by the shell's bar.
  expect(box.querySelectorAll(".city-closed-note")).toHaveLength(1);
  await vi.waitFor(() => expect(box.textContent).toContain("导出这座城的数据"), { timeout: 5000 });
  expect(box.querySelector('.hl-rows [role="switch"]')).toBeNull();
  expect(box.textContent).not.toContain("离开这座城");

  // The city opens again: its next card has no `closed`. The same page, not loaded again, follows.
  const bar = box.querySelector(".v2bar");
  await card(ctx, CLOSED_AT + 60_000);
  await vi.waitFor(() => expect(ctx.city.now().closed).toBeUndefined());
  await vi.waitFor(() => expect(box.querySelector(".city-closed-note")).toBeNull(), { timeout: 5000 });
  await vi.waitFor(() => expect(box.textContent).not.toContain("导出这座城的数据"), { timeout: 5000 });
  expect(box.querySelector('.hl-rows [role="switch"]')).not.toBeNull();
  expect(box.querySelector(".v2bar")).toBe(bar);
}, 30_000);
