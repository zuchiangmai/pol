// @vitest-environment happy-dom

import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { appSurface } from "@pol/boot/sandbox";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { cell, type Source } from "@pol/contract/source";
import { appId, type CityView, codeCid, type Listing, manifestOf, type RecordClient } from "@pol/device";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { type Context, Service } from "cordis";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { buildApp } from "../../../scripts/build-market.ts";
import { profiles } from "../src/profiles.ts";

vi.hoisted(() => {
  Object.defineProperty(globalThis.navigator, "languages", { value: ["zh-Hans"], configurable: true });
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const MARKET = join(import.meta.dirname, "..", "..", "..", "market");
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const VISITOR = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const STALE_CODE = `(require) => ({ name: "events", grants: {}, inject: ["views"], apply(ctx) { ctx.views.show("events", { sources: {} }); } })`;

let page: App | undefined;
let silent: Server | undefined;
const sockets = new Set<Socket>();

afterEach(async () => {
  vi.unstubAllGlobals();
  globalThis.localStorage?.clear();
  await page?.dispose();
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

class StandInVisitorCity extends Service {
  readonly [appSurface] = ["now", "refresh", "settled", "source"];
  readonly source: Source<CityView>;
  constructor(ctx: Context) {
    super(ctx, "city");
    const c = cell<CityView>(this.now());
    this.source = { getSnapshot: () => c.getSnapshot(), subscribe: (fn) => c.subscribe(fn) };
    ctx.on("keys/loaded", () => c.set(this.now()));
  }
  now(): CityView {
    return {
      did: CITY,
      label: "测试城",
      me: VISITOR,
      resident: false,
      roles: [],
      residents: [],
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

const OFFLINE = {
  name: "offline",
  apply(ctx: Context) {
    ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  },
};

function setField(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto = Object.getPrototypeOf(el) as { value?: PropertyDescriptor };
  const desc = Object.getOwnPropertyDescriptor(proto, "value");
  desc?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

test("profiles.page recovers from stale poisoned events bundle and lets visitor submit /events/host-apply via UI", async () => {
  const built = await buildApp(join(MARKET, "events"));
  const manifest = manifestOf(built.code);
  const freshListing: Listing = {
    id: appId("pol", built.name),
    cid: codeCid(built.code),
    publisher: "pol",
    name: built.name,
    title: built.title,
    summary: built.summary,
    version: built.version,
    notes: "",
    code: "",
    codeUrl: "https://pol.local/market/events.js",
    grants: manifest.grants,
    services: [],
    category: built.category,
    icon: built.icon,
    color: built.color,
    for: [],
    desk: built.desk,
    at: 0,
  };

  const poisoned = new Map<string, string>([[`https://pol.bundle/${freshListing.cid}`, STALE_CODE]]);
  vi.stubGlobal("caches", {
    open: async (name: string) => ({
      match: async (key: string) => {
        if (name !== "pol-app-code-v1") return undefined;
        const text = poisoned.get(key);
        return text === undefined ? undefined : new Response(text, { status: 200 });
      },
      put: async (key: string, res: Response) => {
        if (name === "pol-app-code-v1") poisoned.set(key, await res.text());
      },
    }),
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://pol.local/market/events.js")) {
      if (url.includes(`cid=${encodeURIComponent(freshListing.cid)}`)) return new Response(built.code, { status: 200 });
      return new Response(STALE_CODE, { status: 200 });
    }
    return Promise.reject(new TypeError("Failed to fetch"));
  });

  const nowhere = await silentHost();
  const layer: Layer = {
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

  page = await boot(profiles.page, [layer], {
    modules: {
      ...deviceModules,
      "@pol/device/city": async () => StandInVisitorCity,
      "test-offline": async () => OFFLINE,
      ...pageModules,
    },
  });
  page.ctx.get("keys")?.load({ did: VISITOR, signer: secretKeySigner(randomSecretKey()) });

  const staleListing: Listing = { ...freshListing, code: STALE_CODE, cid: codeCid(STALE_CODE), version: "0.1.0", grants: {} };
  const apps = page.ctx.get("apps");
  await apps?.install(staleListing, CITY, {}, false);
  await page.loader.await();
  expect(typeof (page.ctx.get("model.events") as { submitForm?: unknown } | undefined)?.submitForm).toBe("undefined");

  await apps?.applyDefaults(CITY, [freshListing], new Set([freshListing.id]));
  await page.loader.await();
  const runningPage = page;
  await vi.waitFor(() =>
    expect(typeof (runningPage.ctx.get("model.events") as { submitForm?: unknown } | undefined)?.submitForm).toBe("function"),
  );

  const box = document.createElement("main");
  document.body.append(box);
  runningPage.ctx.effect(() => runningPage.ctx.uiRenderer.mount(box), "test.mount");
  runningPage.ctx.layout.go("/events/host-apply");

  await vi.waitFor(() => expect(box.querySelector('input[data-field="name"]')).not.toBeNull(), { timeout: 10_000 });
  await act(async () => {
    setField(box.querySelector('input[data-field="name"]') as HTMLInputElement, "Real Page Visitor");
    setField(box.querySelector('select[data-field="contact-channel"]') as HTMLSelectElement, "WhatsApp");
    setField(box.querySelector('input[data-field="contact-value"]') as HTMLInputElement, "+66819998888");
    setField(box.querySelector('textarea[data-field="background"]') as HTMLTextAreaElement, "Built civic labs");
    setField(box.querySelector('textarea[data-field="topic"]') as HTMLTextAreaElement, "Community Demo");
  });
  await act(async () => {
    (box.querySelector('button[type="submit"]') as HTMLButtonElement).click();
  });

  await vi.waitFor(
    () => {
      expect(document.body.textContent).not.toContain("暂不支持提交表单");
      expect(box.textContent).toContain("申请已提交");
      expect(box.textContent).toContain("Community Demo");
    },
    { timeout: 10_000 },
  );

  const held = await (page.ctx.get("store") as RecordClient).query({ to: CITY, type: "form/entry" });
  expect(held.some((rec) => rec.header.by === VISITOR)).toBe(true);
}, 30_000);
