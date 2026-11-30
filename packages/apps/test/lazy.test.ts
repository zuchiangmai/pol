import { cell } from "@pol/app-kit";
import { boot, type Profile } from "@pol/boot";
import { appId, codeCid, type Listing } from "@pol/contract/market";
import { deviceModules } from "@pol/device";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import type { AppsService } from "../src/index.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const THIRD = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
  vi.unstubAllGlobals();
});

function catalogListing(name: string, extra: Partial<Listing> = {}): Listing {
  return {
    id: appId("pol", name),
    cid: `cid-${name}`,
    publisher: "pol",
    name,
    title: name,
    summary: "",
    version: "0.1.0",
    notes: "",
    code: "",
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

function objectPlugin(name: string, onLoad?: () => void) {
  return {
    name,
    apply(ctx: Context) {
      onLoad?.();
      ctx.provide(`model.${name}`, { sources: {} });
    },
  };
}

test("precompiled catalog defaults defer object and client loading on /, expose types, and activate on route navigation with companions", async () => {
  const panelInfo = cell({
    activePanelId: "shell.home" as string | null,
    app: null as string | null,
    path: "/",
  });
  const importedObjects: string[] = [];
  const importedClients: string[] = [];

  const profile: Profile = {
    name: "test-page",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [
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
      "@pol/ui-layout/client": async () => ({
        apply(ctx: Context) {
          ctx.provide("layout", { panelInfo });
        },
      }),
      "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
      "@pol-market/events": async () => {
        importedObjects.push("events");
        return objectPlugin("events");
      },
      "@pol-market/sola": async () => {
        importedObjects.push("sola");
        return objectPlugin("sola");
      },
      "@pol-market/garden": async () => {
        importedObjects.push("garden");
        return objectPlugin("garden");
      },
      "@pol-market/events/client": async () => clientPlugin("events"),
      "@pol-market/sola/client": async () => clientPlugin("sola"),
      "@pol-market/garden/client": async () => clientPlugin("garden"),
    },
  });
  stop = running.dispose;
  await running.loader.await();

  const apps = running.ctx.get("apps") as AppsService;
  const events = catalogListing("events", {
    types: [{ type: "ev/event", word: "活动", reach: "public", growth: "state" }],
  });
  const sola = catalogListing("sola", { desk: false, fills: ["events"] });
  const garden = catalogListing("garden", { fills: ["garden"] });

  await apps.applyDefaults(CITY, [events, sola, garden], new Set([events.id, sola.id, garden.id]));
  await running.loader.await();

  expect(apps.list().map((a) => a.name)).toEqual(["events", "sola", "garden"]);
  expect(apps.types().get("ev/event")).toMatchObject({ appTitle: "events", reach: "public" });
  expect(importedObjects).toEqual([]);
  expect(importedClients).toEqual([]);

  panelInfo.set({ activePanelId: "events", app: events.id, path: "/events" });
  await vi.waitFor(() => expect(importedClients.sort()).toEqual(["events", "sola"]));
  expect(importedObjects.sort()).toEqual(["events", "sola"]);
  expect(running.loader.store[`app-${garden.id}`]).toBeUndefined();

  panelInfo.set({ activePanelId: "garden.person", app: null, path: "/@ada" });
  await vi.waitFor(() => expect(importedClients).toContain("garden"));
});

test("activate() resolves as soon as the primary app mounts without blocking on slow slot companions", async () => {
  let releaseCompanion!: () => void;
  const companionGate = new Promise<void>((resolve) => {
    releaseCompanion = resolve;
  });

  const panelInfo = cell({ activePanelId: "shell.home" as string | null, app: null as string | null, path: "/" });
  const mounted: string[] = [];
  const profile: Profile = {
    name: "test-two-stage-activate",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [
          { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client" } },
          { op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "" } } },
        ],
      },
    ],
  };
  const running = await boot(profile, [], {
    modules: {
      ...deviceModules,
      "@pol/ui-layout/client": async () => ({
        apply(ctx: Context) {
          ctx.provide("layout", { panelInfo });
        },
      }),
      "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
      "@pol-market/events": async () => objectPlugin("events"),
      "@pol-market/sola": async () => {
        await companionGate;
        return objectPlugin("sola");
      },
      "@pol-market/events/client": async () => ({
        inject: ["model.events"],
        apply() {
          mounted.push("events");
        },
      }),
      "@pol-market/sola/client": async () => ({
        inject: ["model.sola"],
        apply() {
          mounted.push("sola");
        },
      }),
    },
  });
  stop = running.dispose;
  await running.loader.await();

  const apps = running.ctx.get("apps") as AppsService;
  const events = catalogListing("events");
  const sola = catalogListing("sola", { desk: false, fills: ["events"] });
  await apps.applyDefaults(CITY, [events, sola], new Set([events.id, sola.id]));
  await running.loader.await();

  await apps.activate(events.id);
  await running.loader.await();
  expect(mounted).toEqual(["events"]);

  releaseCompanion();
  await vi.waitFor(() => expect(mounted).toEqual(["events", "sola"]));
});

test("transient module import failure does not permanently wedge an app and recovers cleanly on link recovery", async () => {
  let failImport = true;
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
          { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client" } },
          { op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "" } } },
        ],
      },
    ],
  };

  const running = await boot(profile, [], {
    modules: {
      ...deviceModules,
      "@pol/ui-layout/client": async () => ({
        apply(ctx: Context) {
          ctx.provide("layout", { panelInfo });
        },
      }),
      "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
      "@pol-market/plaza": async () => {
        if (failImport) throw new Error("failed to load plaza (502)");
        return objectPlugin("plaza");
      },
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
  const plaza = catalogListing("plaza");
  await apps.applyDefaults(CITY, [plaza], new Set([plaza.id]));
  await running.loader.await();

  panelInfo.set({ activePanelId: "plaza", app: plaza.id, path: "/plaza" });
  await vi.waitFor(() => expect(apps.installed(plaza.id)?.error).toContain("502"));
  expect(importedClients).toEqual([]);

  failImport = false;
  running.ctx.emit("link/state", "up", "down", "https://zuchiangmai.com");
  await vi.waitFor(() => expect(importedClients).toEqual(["plaza"]));
  expect(apps.installed(plaza.id)?.error).toBeUndefined();
});

test("idle warm-up pre-imports enabled visible pol modules (skipping disabled and role-gated ones)", async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal("caches", {
      open: async () => ({ match: async () => undefined, put: async () => undefined }),
    });

    const panelInfo = cell({
      activePanelId: "shell.home" as string | null,
      app: null as string | null,
      path: "/",
    });
    const objectFactoryCalls: string[] = [];
    const clientFactoryCalls: string[] = [];
    const mountedClients: string[] = [];

    const profile: Profile = {
      name: "test-page-warm",
      kind: "device",
      layers: [
        {
          source: "test",
          patches: [
            { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client" } },
            { op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "" } } },
          ],
        },
      ],
    };

    const running = await boot(profile, [], {
      modules: {
        ...deviceModules,
        "@pol/ui-layout/client": async () => ({
          apply(ctx: Context) {
            ctx.provide("layout", { panelInfo });
          },
        }),
        "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
        "@pol-market/events": async () => {
          objectFactoryCalls.push("events");
          return objectPlugin("events");
        },
        "@pol-market/plaza": async () => {
          objectFactoryCalls.push("plaza");
          return objectPlugin("plaza");
        },
        "@pol-market/garden": async () => {
          objectFactoryCalls.push("garden");
          return objectPlugin("garden");
        },
        "@pol-market/embassy": async () => {
          objectFactoryCalls.push("embassy");
          return objectPlugin("embassy");
        },
        "@pol-market/events/client": async () => {
          clientFactoryCalls.push("events");
          return { inject: ["model.events"], apply: () => void mountedClients.push("events") };
        },
        "@pol-market/plaza/client": async () => {
          clientFactoryCalls.push("plaza");
          return { inject: ["model.plaza"], apply: () => void mountedClients.push("plaza") };
        },
        "@pol-market/garden/client": async () => {
          clientFactoryCalls.push("garden");
          return { inject: ["model.garden"], apply: () => void mountedClients.push("garden") };
        },
        "@pol-market/embassy/client": async () => {
          clientFactoryCalls.push("embassy");
          return { inject: ["model.embassy"], apply: () => void mountedClients.push("embassy") };
        },
      },
    });
    stop = running.dispose;
    await running.loader.await();

    const apps = running.ctx.get("apps") as AppsService;
    const events = catalogListing("events");
    const plaza = catalogListing("plaza");
    const garden = catalogListing("garden");
    const embassy = catalogListing("embassy", { for: ["coordinator"] });

    await apps.applyDefaults(CITY, [events, plaza, garden, embassy], new Set([events.id, plaza.id, garden.id, embassy.id]));
    await apps.setEnabled(garden.id, false);

    expect(objectFactoryCalls).toEqual([]);
    expect(mountedClients).toEqual([]);

    await vi.advanceTimersByTimeAsync(2_500);

    expect([...new Set(objectFactoryCalls)].sort()).toEqual(["events", "plaza"]);
    expect([...new Set(clientFactoryCalls)].sort()).toEqual(["events", "plaza"]);
    expect(mountedClients).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

test("idle warm-up skips unopened pol modules on app deep-links or when a Service Worker controls the page", async () => {
  vi.useFakeTimers();
  try {
    const runScenario = async (scenario: {
      panel: { activePanelId: string | null; app: string | null; path: string };
      swControlling: boolean;
    }): Promise<{ objectCalls: string[]; clientCalls: string[] }> => {
      vi.stubGlobal("caches", {
        open: async () => ({ match: async () => undefined, put: async () => undefined }),
      });
      if (scenario.swControlling) {
        vi.stubGlobal("navigator", { serviceWorker: { controller: { state: "activated" } } });
      }

      const panelInfo = cell(scenario.panel);
      const objectCalls: string[] = [];
      const clientCalls: string[] = [];
      const profile: Profile = {
        name: "test-page-warm-skip-client",
        kind: "device",
        layers: [
          {
            source: "test",
            patches: [
              { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client" } },
              { op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "" } } },
            ],
          },
        ],
      };

      const running = await boot(profile, [], {
        modules: {
          ...deviceModules,
          "@pol/ui-layout/client": async () => ({
            apply(ctx: Context) {
              ctx.provide("layout", { panelInfo });
            },
          }),
          "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
          "@pol-market/events": async () => {
            objectCalls.push("events");
            return objectPlugin("events");
          },
          "@pol-market/plaza": async () => {
            objectCalls.push("plaza");
            return objectPlugin("plaza");
          },
          "@pol-market/events/client": async () => {
            clientCalls.push("events");
            return { inject: ["model.events"], apply: () => undefined };
          },
          "@pol-market/plaza/client": async () => {
            clientCalls.push("plaza");
            return { inject: ["model.plaza"], apply: () => undefined };
          },
        },
      });
      stop = running.dispose;
      await running.loader.await();

      const apps = running.ctx.get("apps") as AppsService;
      const events = catalogListing("events");
      const plaza = catalogListing("plaza");
      await apps.applyDefaults(CITY, [events, plaza], new Set([events.id, plaza.id]));

      await vi.advanceTimersByTimeAsync(2_500);
      await running.dispose();
      stop = undefined;
      vi.unstubAllGlobals();
      return { objectCalls: [...new Set(objectCalls)].sort(), clientCalls: [...new Set(clientCalls)].sort() };
    };

    const eventsId = appId("pol", "events");
    const deepLink = await runScenario({
      panel: { activePanelId: "events", app: eventsId, path: "/events" },
      swControlling: false,
    });
    expect(deepLink.objectCalls).toEqual(["events"]);
    expect(deepLink.clientCalls).toEqual(["events"]);

    const swControlled = await runScenario({
      panel: { activePanelId: "shell.home", app: null, path: "/" },
      swControlling: true,
    });
    expect(swControlled.objectCalls).toEqual([]);
    expect(swControlled.clientCalls).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

test("scheduleBundleWarm waits for data-pol-ready when boot is in progress for third-party bundles, while applyDefaults prioritizes active deep link", async () => {
  vi.useFakeTimers();
  try {
    const dataset: Record<string, string | undefined> = { polBoot: "0.3" };
    vi.stubGlobal("document", { documentElement: { dataset } });
    vi.stubGlobal("caches", {
      open: async () => ({
        match: async () => undefined,
        put: async () => undefined,
      }),
    });
    const thirdCode = `(require) => ({ name: "memo", apply() {} })`;
    const fetchedUrls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const s = String(url);
      fetchedUrls.push(s);
      return new Response(thirdCode, { status: 200 });
    });

    const panelInfo = cell({
      activePanelId: null as string | null,
      app: null as string | null,
      path: "/bulletin",
    });

    const loadedOrder: string[] = [];
    const profile: Profile = {
      name: "test-ready-gate",
      kind: "device",
      layers: [
        {
          source: "test",
          patches: [
            { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client" } },
            { op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "" } } },
          ],
        },
      ],
    };

    const running = await boot(profile, [], {
      modules: {
        ...deviceModules,
        "@pol/ui-layout/client": async () => ({
          apply(ctx: Context) {
            ctx.provide("layout", { panelInfo });
          },
        }),
        "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
        "@pol-market/archive": async () => {
          loadedOrder.push("archive");
          return objectPlugin("archive");
        },
        "@pol-market/bulletin": async () => {
          loadedOrder.push("bulletin");
          return objectPlugin("bulletin");
        },
      },
    });
    stop = running.dispose;
    await running.loader.await();

    const archive = catalogListing("archive");
    const bulletin = catalogListing("bulletin");
    const thirdMemo: Listing = {
      ...catalogListing("memo"),
      id: appId(THIRD, "memo"),
      publisher: THIRD,
      cid: codeCid(thirdCode),
      code: "",
      codeUrl: "https://example.org/memo.js",
    };
    const apps = running.ctx.get("apps") as AppsService;
    await apps.applyDefaults(CITY, [archive, bulletin], new Set([archive.id, bulletin.id]));

    expect(loadedOrder).toEqual(["bulletin"]);

    await apps.adopt({ [thirdMemo.id]: { at: 10, on: true, enabled: true, city: CITY, listing: thirdMemo.cid, grants: {} } });
    await apps.follow([thirdMemo]);
    await running.ctx.get("apps")?.applyDefaults(CITY, [thirdMemo], new Set());
    expect(apps.installed(thirdMemo.id)).toBeDefined();
  } finally {
    vi.useRealTimers();
  }
});

test("loadCode rejects poisoned pol-app-code-v1 cache and stale fetched bundle whose SHA-256 CID disagrees with listing.cid, retrying with ?cid=", async () => {
  const staleCode = `(require) => ({ name: "events", inject: ["views"], apply(ctx) { ctx.views.show("events", { sources: {}, ping: () => "old" }); } })`;
  const freshCode = `(require) => ({ name: "events", inject: ["views"], apply(ctx) { ctx.views.show("events", { sources: {}, ping: () => "new", submitForm: async () => ({ id: "1", key: "k" }) }); } })`;
  const eventsListing = catalogListing("events", freshCode);

  const codeStore = new Map<string, string>([[`https://pol.bundle/${eventsListing.cid}`, staleCode]]);
  vi.stubGlobal("caches", {
    open: async (name: string) => ({
      match: async (key: string) => {
        if (name !== "pol-app-code-v1") return undefined;
        const text = codeStore.get(key);
        return text === undefined ? undefined : new Response(text, { status: 200 });
      },
      put: async (key: string, res: Response) => {
        if (name === "pol-app-code-v1") codeStore.set(key, await res.text());
      },
    }),
  });

  const seenRequests: { url: string; cache: string | undefined }[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seenRequests.push({ url, cache: init?.cache });
    if (url.includes(`cid=${encodeURIComponent(eventsListing.cid)}`)) {
      return new Response(freshCode, { status: 200 });
    }
    return new Response(staleCode, { status: 200 });
  });

  const panelInfo = cell({
    activePanelId: "events" as string | null,
    app: eventsListing.id as string | null,
    path: "/events/host-apply",
  });
  const profile: Profile = {
    name: "test-cid-verify",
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
    },
  });
  stop = running.dispose;
  await running.loader.await();

  const apps = running.ctx.get("apps") as AppsService;
  await apps.applyDefaults(CITY, [eventsListing], new Set([eventsListing.id]));
  await vi.waitFor(() => expect(running.ctx.get("model.events")).toBeDefined());

  const model = running.ctx.get("model.events") as { submitForm?: unknown; ping?: () => string };
  expect(typeof model.submitForm).toBe("function");
  expect(model.ping?.()).toBe("new");
  expect(seenRequests.some((r) => r.url.includes(`cid=${encodeURIComponent(eventsListing.cid)}`) && r.cache === "no-store")).toBe(true);
  await vi.waitFor(() => expect(codeStore.get(`https://pol.bundle/${eventsListing.cid}`)).toBe(freshCode));
});

test("applyDefaults promotes a city default previously downgraded with byDefault: false instead of freezing in waiting", async () => {
  const oldCode = `(require) => ({ name: "events", inject: ["views"], apply(ctx) { ctx.views.show("events", { sources: {} }); } })`;
  const freshCode = `(require) => ({ name: "events", grants: { keys: { types: ["form/entry"] } }, inject: ["views"], apply(ctx) { ctx.views.show("events", { sources: {}, submitForm: async () => ({ id: "1", key: "k" }) }); } })`;
  const oldListing = catalogListing("events", oldCode, { version: "0.1.0", grants: {} });
  const freshListing = catalogListing("events", freshCode, { version: "0.2.0", grants: { keys: { types: ["form/entry"] } } });

  vi.stubGlobal("caches", {
    open: async () => ({
      match: async () => undefined,
      put: async () => undefined,
    }),
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/events.js") || url.includes("/events.js?")) return new Response(freshCode, { status: 200 });
    return new Response("missing", { status: 404 });
  });

  const panelInfo = cell({
    activePanelId: "events" as string | null,
    app: freshListing.id as string | null,
    path: "/events",
  });
  const profile: Profile = {
    name: "test-promote-default",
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
    },
  });
  stop = running.dispose;
  await running.loader.await();

  const apps = running.ctx.get("apps") as AppsService;
  await apps.install({ ...oldListing, code: oldCode }, CITY, oldListing.grants, false);
  expect(apps.installed(oldListing.id)).toMatchObject({ byDefault: false, version: "0.1.0" });

  await apps.applyDefaults(CITY, [freshListing], new Set([freshListing.id]));
  await apps.follow([freshListing]);
  await running.loader.await();

  expect(apps.installed(freshListing.id)).toMatchObject({
    byDefault: true,
    version: "0.2.0",
    waiting: undefined,
    grants: { keys: { types: ["form/entry"] } },
  });
});

test("cached tile bundle whose ./client UI chunk fails to import offline records error, emits apps/changed, and recovers on link/state up", async () => {
  vi.useFakeTimers();
  try {
    const curateCode = `(require) => ({ name: "curate", inject: ["views"], apply(ctx) { ctx.views.show("curate", { sources: {} }); } })`;
    const curate = catalogListing("curate", curateCode, { hasTile: true });

    const codeStore = new Map<string, string>();
    vi.stubGlobal("caches", {
      open: async (name: string) => ({
        match: async (key: string) => {
          if (name !== "pol-app-code-v1") return undefined;
          const text = codeStore.get(key);
          return text === undefined ? undefined : new Response(text, { status: 200 });
        },
        put: async (key: string, res: Response) => {
          if (name === "pol-app-code-v1") codeStore.set(key, await res.text());
        },
      }),
    });

    let online = true;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      if (!online) throw new TypeError("Failed to fetch");
      const url = String(input);
      if (url.endsWith("/curate.js")) return new Response(curateCode, { status: 200 });
      return new Response("", { status: 404 });
    });

    const panelInfo = cell({
      activePanelId: "shell.home" as string | null,
      app: null as string | null,
      path: "/",
    });
    const clientImports: string[] = [];
    const mountedClients: string[] = [];

    const profile: Profile = {
      name: "test-offline-client-chunk",
      kind: "device",
      layers: [
        {
          source: "test",
          patches: [
            { op: "insert", row: { id: "views", name: "@pol/views" } },
            { op: "insert", row: { id: "test-keys", name: "test-keys" } },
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
        "test-keys": async () => ({
          apply(ctx: Context) {
            ctx.provide("keys", { did: () => "did:zu:ada" });
          },
        }),
        "@pol/ui-layout/client": async () => ({
          apply(ctx: Context) {
            ctx.provide("layout", { panelInfo });
          },
        }),
        "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
        "@pol-market/curate/client": async () => {
          clientImports.push("curate");
          if (!online) throw new TypeError("Failed to fetch dynamically imported module");
          return {
            inject: ["model.curate"],
            apply() {
              mountedClients.push("curate");
            },
          };
        },
      },
    });
    stop = running.dispose;
    await running.loader.await();

    const apps = running.ctx.get("apps") as AppsService;
    await apps.applyDefaults(CITY, [curate], new Set([curate.id]));

    await vi.advanceTimersByTimeAsync(500);
    expect(running.ctx.get("model.curate")).toBeDefined();
    expect(codeStore.get(`https://pol.bundle/${encodeURIComponent(curate.cid)}`)).toBe(curateCode);
    expect(clientImports).toEqual([]);

    online = false;
    let changes = 0;
    running.ctx.on("apps/changed", () => {
      changes++;
    });

    panelInfo.set({ activePanelId: "curate", app: curate.id, path: "/curate" });
    await vi.advanceTimersByTimeAsync(50);

    expect(apps.installed(curate.id)?.error).toContain("Failed to fetch dynamically imported module");
    expect(changes).toBeGreaterThan(0);
    expect(mountedClients).toEqual([]);

    const changesAfterOfflineFailure = changes;
    online = true;
    running.ctx.emit("link/state", "up", "down", "https://zuchiangmai.com");
    await vi.advanceTimersByTimeAsync(50);

    expect(mountedClients).toEqual(["curate"]);
    expect(apps.installed(curate.id)?.error).toBeUndefined();
    expect(changes).toBeGreaterThan(changesAfterOfflineFailure);
  } finally {
    vi.useRealTimers();
  }
});

test("repeated identical offline bundle error still emits apps/changed after retry clears error", async () => {
  vi.useFakeTimers();
  try {
    const curateCode = `(require) => ({ name: "curate", inject: ["views"], apply(ctx) { ctx.views.show("curate", { sources: {} }); } })`;
    const curate = catalogListing("curate", curateCode, { hasTile: true });

    let fetchCount = 0;
    let releaseRetryGate!: () => void;
    const retryGate = new Promise<void>((resolve) => {
      releaseRetryGate = resolve;
    });

    vi.stubGlobal("fetch", async () => {
      fetchCount++;
      if (fetchCount >= 2) await retryGate;
      throw new TypeError("Failed to fetch");
    });

    const panelInfo = cell({
      activePanelId: "shell.home" as string | null,
      app: null as string | null,
      path: "/",
    });

    const profile: Profile = {
      name: "test-repeated-offline-error",
      kind: "device",
      layers: [
        {
          source: "test",
          patches: [
            { op: "insert", row: { id: "views", name: "@pol/views" } },
            { op: "insert", row: { id: "test-keys", name: "test-keys" } },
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
        "test-keys": async () => ({
          apply(ctx: Context) {
            ctx.provide("keys", { did: () => "did:zu:ada" });
          },
        }),
        "@pol/ui-layout/client": async () => ({
          apply(ctx: Context) {
            ctx.provide("layout", { panelInfo });
          },
        }),
        "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
        "@pol-market/curate/client": async () => ({
          inject: ["model.curate"],
          apply() {},
        }),
      },
    });
    stop = running.dispose;
    await running.loader.await();

    const apps = running.ctx.get("apps") as AppsService;
    await apps.applyDefaults(CITY, [curate], new Set([curate.id]));

    await vi.advanceTimersByTimeAsync(500);
    expect(apps.installed(curate.id)?.error).toBe("Failed to fetch");

    let changesAfterTileWarm = 0;
    running.ctx.on("apps/changed", () => {
      changesAfterTileWarm++;
    });

    panelInfo.set({ activePanelId: "curate", app: curate.id, path: "/curate" });
    await vi.advanceTimersByTimeAsync(10);
    expect(fetchCount).toBe(2);
    expect(apps.installed(curate.id)?.error).toBeUndefined();

    releaseRetryGate();
    await vi.advanceTimersByTimeAsync(50);

    expect(apps.installed(curate.id)?.error).toBe("Failed to fetch");
    expect(changesAfterTileWarm).toBeGreaterThan(0);
  } finally {
    vi.useRealTimers();
  }
});

test("role-gated default app warms once keys/loaded arrives including mid-runBundleWarm", async () => {
  vi.useFakeTimers();
  try {
    const eventsCode = `(require) => ({ name: "events", inject: ["views"], apply(ctx) { ctx.views.show("events", { sources: {} }); } })`;
    const curateCode = `(require) => ({ name: "curate", inject: ["views"], apply(ctx) { ctx.views.show("curate", { sources: {} }); } })`;

    const codeStore = new Map<string, string>();
    vi.stubGlobal("caches", {
      open: async (name: string) => ({
        match: async (key: string) => {
          if (name !== "pol-app-code-v1") return undefined;
          const text = codeStore.get(key);
          return text === undefined ? undefined : new Response(text, { status: 200 });
        },
        put: async (key: string, res: Response) => {
          if (name === "pol-app-code-v1") codeStore.set(key, await res.text());
        },
      }),
    });

    const localData = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => localData.get(k) ?? null,
      setItem: (k: string, v: string) => {
        localData.set(k, v);
      },
      removeItem: (k: string) => {
        localData.delete(k);
      },
    });

    let online = true;
    const fetched: string[] = [];
    let releaseEventsFetch!: () => void;
    const eventsGate = new Promise<void>((resolve) => {
      releaseEventsFetch = resolve;
    });

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      if (!online) throw new TypeError("Failed to fetch");
      const url = String(input);
      fetched.push(url);
      if (url.endsWith("/events.js")) {
        await eventsGate;
        return new Response(eventsCode, { status: 200 });
      }
      if (url.endsWith("/curate.js")) {
        return new Response(curateCode, { status: 200 });
      }
      return new Response("", { status: 404 });
    });

    let currentDid: string | undefined;
    let citySnapshot = {
      loaded: true,
      me: undefined as string | undefined,
      resident: false,
      roles: [] as readonly string[],
    };

    const panelInfo = cell({
      activePanelId: "shell.home" as string | null,
      app: null as string | null,
      path: "/",
    });
    const clientFactoryCalls: string[] = [];
    const cachedClientChunks = new Set<string>();
    const mountedClients: string[] = [];

    const profile: Profile = {
      name: "test-role-gated-warm",
      kind: "device",
      layers: [
        {
          source: "test",
          patches: [
            { op: "insert", row: { id: "views", name: "@pol/views" } },
            { op: "insert", row: { id: "test-standing", name: "test-standing" } },
            { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client" } },
            { op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "pol.apps:role-warm" } } },
          ],
        },
      ],
    };

    const makeModules = () => ({
      ...deviceModules,
      "@pol/views": async () => (await import("@pol/views")).ViewService,
      "test-standing": async () => ({
        apply(ctx: Context) {
          ctx.provide("keys", { did: () => currentDid });
          ctx.provide("city", { now: () => citySnapshot });
        },
      }),
      "@pol/ui-layout/client": async () => ({
        apply(ctx: Context) {
          ctx.provide("layout", { panelInfo });
        },
      }),
      "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
      "@pol-market/events/client": async () => {
        if (!online && !cachedClientChunks.has("events")) {
          throw new TypeError("Failed to fetch dynamically imported module");
        }
        cachedClientChunks.add("events");
        clientFactoryCalls.push("events");
        return {
          inject: ["model.events"],
          apply: () => void mountedClients.push("events"),
        };
      },
      "@pol-market/curate/client": async () => {
        if (!online && !cachedClientChunks.has("curate")) {
          throw new TypeError("Failed to fetch dynamically imported module");
        }
        cachedClientChunks.add("curate");
        clientFactoryCalls.push("curate");
        return {
          inject: ["model.curate"],
          apply: () => void mountedClients.push("curate"),
        };
      },
    });

    const running = await boot(profile, [], { modules: makeModules() });
    stop = running.dispose;
    await running.loader.await();

    const apps = running.ctx.get("apps") as AppsService;
    const events = catalogListing("events", eventsCode);
    const curate = catalogListing("curate", curateCode, { for: ["coordinator", "curator"] });

    await apps.applyDefaults(CITY, [events, curate], new Set([events.id, curate.id]));

    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetched).toEqual(["https://zuchiangmai.com/market/events.js"]);

    currentDid = "did:zu:ada";
    citySnapshot = {
      loaded: true,
      me: "did:zu:ada",
      resident: true,
      roles: ["curator"],
    };
    running.ctx.emit("keys/loaded", "did:zu:ada");

    releaseEventsFetch();
    await vi.advanceTimersByTimeAsync(500);

    expect(fetched.sort()).toEqual(["https://zuchiangmai.com/market/curate.js", "https://zuchiangmai.com/market/events.js"]);
    expect(codeStore.get(`https://pol.bundle/${encodeURIComponent(events.cid)}`)).toBe(eventsCode);
    expect(codeStore.get(`https://pol.bundle/${encodeURIComponent(curate.cid)}`)).toBe(curateCode);
    expect(clientFactoryCalls.sort()).toEqual(["curate", "events"]);
    expect(mountedClients).toEqual([]);

    await running.dispose();
    stop = undefined;
    online = false;

    const offlineSession = await boot(profile, [], { modules: makeModules() });
    stop = offlineSession.dispose;
    await offlineSession.loader.await();

    const offlineApps = offlineSession.ctx.get("apps") as AppsService;
    panelInfo.set({ activePanelId: "curate", app: curate.id, path: "/curate" });
    await vi.advanceTimersByTimeAsync(50);

    expect(mountedClients).toEqual(["curate"]);
    expect(offlineApps.installed(curate.id)?.error).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});
