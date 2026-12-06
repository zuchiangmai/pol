// @vitest-environment happy-dom

import { createServer, type Server, type Socket } from "node:net";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { viewport } from "@pol/page-testing";
import type { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { profiles } from "../src/profiles.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";

let page: App | undefined;
let silent: Server | undefined;
const sockets = new Set<Socket>();

beforeEach(() => viewport("phone"));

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

test("with no network and no identity here: 登录 stands at the top's end and leads to ui-identity's 登录; without that row it is gone", async () => {
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  page = await boot(profiles.page, [layer(await silentHost())], {
    modules: { ...deviceModules, "test-offline": async () => OFFLINE, ...pageModules },
  });
  const { ctx, loader } = page;
  const box = Object.assign(document.createElement("main"), { id: "app" });
  document.body.append(box);
  ctx.effect(() => ctx.uiRenderer.mount(box), "test.mount");
  ctx.layout.go("/");
  const login = (): HTMLButtonElement | null => box.querySelector<HTMLButtonElement>("#desk-classic .me-slot > button.login-btn");
  const signup = (): HTMLButtonElement | null => box.querySelector<HTMLButtonElement>("#desk-classic .me-slot > button.signup-btn");
  await vi.waitFor(() => expect(login()?.textContent).toBe("登录"), { timeout: 5000 });
  expect(signup()?.textContent).toBe("注册");
  expect(box.querySelector("#desk-classic .me-btn")).toBeNull();

  (login() as HTMLButtonElement).click();
  expect(ctx.layout.panelInfo.getSnapshot()).toMatchObject({ path: "/receive" });
  ctx.layout.go("/");
  await vi.waitFor(() => expect(signup()).not.toBeNull());
  (signup() as HTMLButtonElement).click();
  expect(ctx.layout.panelInfo.getSnapshot()).toMatchObject({ path: "/new" });
  ctx.layout.go("/");
  await vi.waitFor(() => expect(login()).not.toBeNull());

  await loader.update("ui-identity", { disabled: true });
  await vi.waitFor(() => expect(login()).toBeNull());
  expect(signup()).toBeNull();
  expect(box.querySelector("#desk-classic .grid .tile")).not.toBeNull();
}, 30_000);
