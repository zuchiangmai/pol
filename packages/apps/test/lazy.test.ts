// On-demand activation of precompiled catalog apps on browser pages (`ui-layout` present):
// default installs sit unmounted on `/` (zero `.js` bundle fetches and zero client imports), expose precompiled
// `types()` immediately, and mount their object + client rows (plus `fills` companions) as soon as navigated to.

import { cell } from "@pol/app-kit";
import { boot, type Profile } from "@pol/boot";
import { appId, codeCid, type Listing } from "@pol/contract/market";
import { deviceModules } from "@pol/device";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import type { AppsService } from "../src/index.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
  vi.unstubAllGlobals();
});

function catalogListing(name: string, code: string, extra: Partial<Listing> = {}): Listing {
  return {
    id: appId("pol", name),
    cid: codeCid(code),
    publisher: "pol",
    name,
    title: name,
    summary: "",
    version: "0.1.0",
    notes: "",
    code: "",
    codeUrl: `https://zuchiangmai.com/market/${name}.js`,
    grants: {},
    services: [],
    category: "活动",
    icon: "p-theatre",
    color: "rose",
    for: [],
    desk: true,
    at: 0,
    ...extra,
  };
}

test("precompiled catalog defaults defer bundle and client loading on /, expose types, and activate on route navigation with companions", async () => {
  const eventsCode = `(require) => ({ name: "events", inject: ["views"], apply(ctx) { ctx.views.show("events", { sources: {} }); } })`;
  const solaCode = `(require) => ({ name: "sola", inject: ["views"], apply(ctx) { ctx.views.show("sola", { sources: {} }); } })`;
  const gardenCode = `(require) => ({ name: "garden", inject: ["views"], apply(ctx) { ctx.views.show("garden", { sources: {} }); } })`;

  const fetched: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    fetched.push(url);
    if (url.endsWith("/events.js")) return new Response(eventsCode, { status: 200 });
    if (url.endsWith("/sola.js")) return new Response(solaCode, { status: 200 });
    if (url.endsWith("/garden.js")) return new Response(gardenCode, { status: 200 });
    return new Response("", { status: 404 });
  });

  const panelInfo = cell({
    activePanelId: "shell.home" as string | null,
    app: null as string | null,
    path: "/",
  });
  const importedClients: string[] = [];

  const profile: Profile = {
    name: "test-page",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [
          { op: "insert", row: { id: "views", name: "@pol/views" } },
          { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client" } },
          { op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "" } } },
        ],
      },
    ],
  };

  const clientPlugin = (name: string) => ({
    inject: [`model.${name}`],
    apply(ctx: Context) {
      importedClients.push(name);
      void ctx;
    },
  });

  const running = await boot(profile, [], {
    modules: {
      ...deviceModules,
      "@pol/views": async () => (await import("@pol/views")).ViewService,
      "@pol/ui-layout/client": async () => ({
        apply(ctx: Context) {
          ctx.provide("layout", { panelInfo });
        },
      }),
      "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
      "@pol-market/events/client": async () => clientPlugin("events"),
      "@pol-market/sola/client": async () => clientPlugin("sola"),
      "@pol-market/garden/client": async () => clientPlugin("garden"),
    },
  });
  stop = running.dispose;
  await running.loader.await();

  const apps = running.ctx.get("apps") as AppsService;
  const events = catalogListing("events", eventsCode, {
    types: [{ type: "ev/event", word: "活动", reach: "public", growth: "state" }],
  });
  const sola = catalogListing("sola", solaCode, { desk: false, fills: ["events"] });
  const garden = catalogListing("garden", gardenCode, { fills: ["garden"] });

  await apps.applyDefaults(CITY, [events, sola, garden], new Set([events.id, sola.id, garden.id]));
  await running.loader.await();

  // On Desktop (`/`): all three apps are installed in the roster and their declared types are known, with zero `.js` fetches.
  expect(apps.list().map((a) => a.name)).toEqual(["events", "sola", "garden"]);
  expect(apps.types().get("ev/event")).toMatchObject({ appTitle: "events", reach: "public" });
  expect(fetched).toEqual([]);
  expect(importedClients).toEqual([]);

  // Navigating to `/events` mounts `events` and its slot companion `sola`, while leaving `garden` untouched.
  panelInfo.set({ activePanelId: "events", app: events.id, path: "/events" });
  await vi.waitFor(() => expect(importedClients.sort()).toEqual(["events", "sola"]));
  expect(fetched.sort()).toEqual(["https://zuchiangmai.com/market/events.js", "https://zuchiangmai.com/market/sola.js"]);
  expect(running.loader.store[`app-${garden.id}`]).toBeUndefined();

  // Navigating to `/@ada` (`garden.person`) activates `garden` via its `fills: ["garden"]` declaration.
  panelInfo.set({ activePanelId: "garden.person", app: null, path: "/@ada" });
  await vi.waitFor(() => expect(importedClients).toContain("garden"));
});

test("transient 502 on bundle fetch does not permanently wedge an app and recovers cleanly on retry or link recovery", async () => {
  const plazaCode = `(require) => ({ name: "plaza", inject: ["views"], apply(ctx) { ctx.views.show("plaza", { sources: {} }); } })`;
  let failFetch = true;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/plaza.js")) {
      return failFetch ? new Response("Bad Gateway", { status: 502 }) : new Response(plazaCode, { status: 200 });
    }
    return new Response("", { status: 404 });
  });

  const panelInfo = cell({
    activePanelId: "shell.home" as string | null,
    app: null as string | null,
    path: "/",
  });
  const importedClients: string[] = [];

  const profile: Profile = {
    name: "test-page-retry",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [
          { op: "insert", row: { id: "views", name: "@pol/views" } },
          { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client" } },
          { op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "" } } },
        ],
      },
    ],
  };

  const running = await boot(profile, [], {
    modules: {
      ...deviceModules,
      "@pol/views": async () => (await import("@pol/views")).ViewService,
      "@pol/ui-layout/client": async () => ({
        apply(ctx: Context) {
          ctx.provide("layout", { panelInfo });
        },
      }),
      "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
      "@pol-market/plaza/client": async () => ({
        inject: ["model.plaza"],
        apply() {
          importedClients.push("plaza");
        },
      }),
    },
  });
  stop = running.dispose;
  await running.loader.await();

  const apps = running.ctx.get("apps") as AppsService;
  const plaza = catalogListing("plaza", plazaCode);
  await apps.applyDefaults(CITY, [plaza], new Set([plaza.id]));
  await running.loader.await();

  // First click hits 502: records the error instead of crashing.
  panelInfo.set({ activePanelId: "plaza", app: plaza.id, path: "/plaza" });
  await vi.waitFor(() => expect(apps.installed(plaza.id)?.error).toContain("502"));
  expect(importedClients).toEqual([]);

  // Server recovers and link comes back up: dead row is unmounted and plaza mounts cleanly without reload.
  failFetch = false;
  running.ctx.emit("link/state", "up", "down", "https://zuchiangmai.com");
  await vi.waitFor(() => expect(importedClients).toEqual(["plaza"]));
  expect(apps.installed(plaza.id)?.error).toBeUndefined();
});
