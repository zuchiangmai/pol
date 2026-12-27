import { cell } from "@pol/app-kit";
import { boot, type Profile } from "@pol/boot";
import { appId, codeCid, type Listing, type ShippedEntry } from "@pol/contract/market";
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

const shippedEntry = (name: string, isDefault: boolean): ShippedEntry => ({
  name,
  title: name,
  summary: `${name} summary`,
  version: "0.1.0",
  category: "工具",
  icon: "a-sheet",
  color: "blue",
  default: isDefault,
  for: [],
  desk: true,
  cid: `cid-${name}`,
  grants: {},
  services: [],
});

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

test.each([
  ["disable", "client", "resolve"],
  ["uninstall", "client", "resolve"],
  ["disable", "client", "reject"],
  ["uninstall", "client", "reject"],
  ["disable", "model", "reject"],
  ["uninstall", "model", "reject"],
])("after %s a late %s import cannot restore a removed row or error (%s)", async (operation, target, outcome) => {
  const panelInfo = cell({ activePanelId: "shell.home", app: null, path: "/" });
  const profile: Profile = {
    name: "test-late-client",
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
  let start!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let imports = 0;
  const delay = async (part: string) => {
    if (target !== part || ++imports !== 1) return;
    start();
    await gate;
    if (outcome === "reject") throw new Error("Obsolete import");
  };
  let mounted = 0;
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
        await delay("model");
        return objectPlugin("events");
      },
      "@pol-market/events/client": async () => {
        await delay("client");
        return {
          inject: ["model.events"],
          apply(ctx: Context) {
            ctx.effect(() => {
              mounted++;
              return () => {
                mounted--;
              };
            });
          },
        };
      },
    },
  });
  stop = running.dispose;
  await running.loader.await();
  const apps = running.ctx.apps;
  const events = catalogListing("events");
  const { id } = events;
  const install = () => apps.install(events, CITY, {}, true);
  await install();
  const pending = apps.activate(id);
  await started;
  if (operation === "disable") await apps.setEnabled(id, false);
  else await apps.uninstall(id);
  await running.loader.await();
  const restore = async () => {
    if (operation === "disable") await apps.setEnabled(id, true);
    else await install();
    await apps.activate(id);
    await running.loader.await();
  };
  const row = `app-${id}-ui`;
  if (outcome === "reject") await restore();
  const replacement = running.loader.store[row];
  release();
  await pending;
  await running.loader.await();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(apps.installed(id)?.error).toBeUndefined();
  expect(running.loader.store[row] === replacement).toBe(true);
  if (outcome === "resolve") {
    expect(running.loader.store[`app-${id}`]).toBeUndefined();
    expect(Object.hasOwn(running.loader.store, row)).toBe(false);
    expect(mounted).toBe(0);
    await restore();
  }
  expect(running.loader.store[row]?.innerFiber).toBeDefined();
  expect(mounted).toBe(1);
  expect(apps.installed(id)?.error).toBeUndefined();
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

test("idle preparation registers eligible desktop bundles without evaluating or mounting them", async () => {
  vi.useFakeTimers();
  try {
    const { apps, events, companion, files, evaluate, client, unrelated, loader } = await lifecyclePage();
    const defaults = [events, companion];
    await apps.applyDefaults(CITY, defaults, new Set(defaults.map((app) => app.id)));
    await apps.setEnabled(companion.id, false);
    expect(files.prefetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2500);
    expect(files.prefetch).toHaveBeenCalledExactlyOnceWith("events");
    expect(evaluate).not.toHaveBeenCalled();
    expect(client).not.toHaveBeenCalled();
    expect(unrelated).not.toHaveBeenCalled();
    expect(loader.store[`app-${events.id}`]).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

test("a synced choice downloads files locally without evaluation, a synced removal drops them", async () => {
  const { apps, events, files, evaluate, client } = await lifecyclePage();
  const choice = { on: true, at: 10, enabled: true, city: CITY, listing: events.cid, grants: {} };
  await apps.adopt({ [events.id]: choice });
  await apps.applyDefaults(CITY, [events], new Set());
  expect(apps.choices()[events.id]).toEqual(choice);
  expect(files.prefetch).toHaveBeenCalledExactlyOnceWith("events");
  expect(evaluate).not.toHaveBeenCalled();
  expect(client).not.toHaveBeenCalled();
  await apps.adopt({ [events.id]: { at: 11, on: false } });
  expect(files.remove).toHaveBeenCalledExactlyOnceWith("events");
  expect(apps.installed(events.id)).toBeUndefined();
});

test("applyDefaults prioritizes active deep link over third-party and other catalog bundles", async () => {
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
      code: thirdCode,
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

test("applyDefaults promotes a city default previously downgraded with byDefault: false instead of freezing in waiting", async () => {
  const oldListing = catalogListing("events", { cid: "cid-events-010", version: "0.1.0", grants: {} });
  const freshListing = catalogListing("events", { cid: "cid-events-020", version: "0.2.0", grants: { keys: { types: ["form/entry"] } } });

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
    },
  });
  stop = running.dispose;
  await running.loader.await();

  const apps = running.ctx.get("apps") as AppsService;
  await apps.install(oldListing, CITY, oldListing.grants, false);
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
    const curate = catalogListing("curate", { hasTile: true });
    let online = true;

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
        "@pol-market/curate": async () => objectPlugin("curate"),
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
    const curate = catalogListing("curate", { hasTile: true });

    let importCount = 0;
    let releaseRetryGate!: () => void;
    const retryGate = new Promise<void>((resolve) => {
      releaseRetryGate = resolve;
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
        "@pol-market/curate": async () => {
          importCount++;
          if (importCount >= 2) await retryGate;
          throw new TypeError("Failed to fetch");
        },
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
    expect(importCount).toBe(2);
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
    vi.stubGlobal("caches", {
      open: async () => ({
        match: async () => undefined,
        put: async () => undefined,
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
    const objectFactoryCalls: string[] = [];
    let releaseEventsWarm!: () => void;
    const eventsGate = new Promise<void>((resolve) => {
      releaseEventsWarm = resolve;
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
    const cachedObjectChunks = new Set<string>();
    const cachedClientChunks = new Set<string>();
    const mountedClients: string[] = [];

    const profile: Profile = {
      name: "test-role-gated-warm",
      kind: "device",
      layers: [
        {
          source: "test",
          patches: [
            { op: "insert", row: { id: "test-standing", name: "test-standing" } },
            { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client" } },
            { op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "pol.apps:role-warm" } } },
          ],
        },
      ],
    };

    const makeModules = () => ({
      ...deviceModules,
      "@pol/apps/files": async () => ({
        async prefetch(name: string) {
          if (!online) throw new Error("offline");
          if (name === "events") await eventsGate;
          cachedObjectChunks.add(name);
          cachedClientChunks.add(name);
        },
        async remove(name: string) {
          cachedObjectChunks.delete(name);
          cachedClientChunks.delete(name);
        },
      }),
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
      "@pol-market/events": async () => {
        if (!online && !cachedObjectChunks.has("events")) {
          throw new TypeError("Failed to fetch dynamically imported module");
        }
        objectFactoryCalls.push("events");
        await eventsGate;
        cachedObjectChunks.add("events");
        return objectPlugin("events");
      },
      "@pol-market/curate": async () => {
        if (!online && !cachedObjectChunks.has("curate")) {
          throw new TypeError("Failed to fetch dynamically imported module");
        }
        objectFactoryCalls.push("curate");
        cachedObjectChunks.add("curate");
        return objectPlugin("curate");
      },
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
    const events = catalogListing("events");
    const curate = catalogListing("curate", { for: ["coordinator", "curator"] });

    await apps.applyDefaults(CITY, [events, curate], new Set([events.id, curate.id]));

    await vi.advanceTimersByTimeAsync(2_000);
    expect(cachedObjectChunks.has("curate")).toBe(false);
    expect(objectFactoryCalls).toEqual([]);

    currentDid = "did:zu:ada";
    citySnapshot = {
      loaded: true,
      me: "did:zu:ada",
      resident: true,
      roles: ["curator"],
    };
    running.ctx.emit("keys/loaded", "did:zu:ada");

    releaseEventsWarm();
    await vi.advanceTimersByTimeAsync(500);

    expect([...cachedObjectChunks].sort()).toEqual(["curate", "events"]);
    expect([...cachedClientChunks].sort()).toEqual(["curate", "events"]);
    expect(objectFactoryCalls).toEqual([]);
    expect(clientFactoryCalls).toEqual([]);
    expect(mountedClients).toEqual([]);

    await running.dispose();
    stop = undefined;
    online = false;
    mountedClients.length = 0;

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

test("primary route app (including /@handle garden companion) mounts inside boot() before boot settles, while / defers non-route apps", async () => {
  const eventsId = appId("pol", "events");
  const plazaId = appId("pol", "plaza");
  const gardenId = appId("pol", "garden");
  const persisted = JSON.stringify({
    apps: [
      { ...catalogListing("events"), id: eventsId, city: CITY, byDefault: true, enabled: true },
      { ...catalogListing("plaza"), id: plazaId, city: CITY, byDefault: true, enabled: true },
      { ...catalogListing("garden", { fills: ["garden"] }), id: gardenId, city: CITY, byDefault: true, enabled: true },
    ],
    removed: [],
    wanted: [],
    chosen: {},
  });

  const bootAt = async (pathname: string): Promise<string[]> => {
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => (k === "pol.apps:boot-route" ? persisted : null),
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    vi.stubGlobal("location", { pathname });
    const mountedClients: string[] = [];
    const panelInfo = cell({
      activePanelId: pathname === "/" ? ("shell.home" as string | null) : null,
      app: null as string | null,
      path: pathname,
    });
    const profile: Profile = {
      name: "test-boot-route",
      kind: "device",
      layers: [
        {
          source: "test",
          patches: [
            { op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "pol.apps:boot-route" } } },
            { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client" } },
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
        "@pol-market/plaza": async () => objectPlugin("plaza"),
        "@pol-market/garden": async () => objectPlugin("garden"),
        "@pol-market/events/client": async () => ({
          inject: ["model.events"],
          apply: () => void mountedClients.push("events"),
        }),
        "@pol-market/plaza/client": async () => ({
          inject: ["model.plaza"],
          apply: () => void mountedClients.push("plaza"),
        }),
        "@pol-market/garden/client": async () => ({
          inject: ["model.garden"],
          apply: () => void mountedClients.push("garden"),
        }),
      },
    });
    stop = running.dispose;
    const result = [...mountedClients];
    await running.dispose();
    stop = undefined;
    vi.unstubAllGlobals();
    return result;
  };

  expect(await bootAt("/")).toEqual([]);
  expect(await bootAt("/events")).toEqual(["events"]);
  expect(await bootAt("/@ada")).toEqual(["garden"]);
});

test("activate() and activateByName() await only target entries without blocking on unrelated slow loader entries", async () => {
  let releaseSlow!: () => void;
  const slowGate = new Promise<void>((resolve) => {
    releaseSlow = resolve;
  });
  const panelInfo = cell({ activePanelId: "shell.home" as string | null, app: null as string | null, path: "/" });
  const mounted: string[] = [];

  const profile: Profile = {
    name: "test-targeted-await",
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
      "slow-unrelated": async () => ({
        name: "slow-unrelated",
        async apply() {
          await slowGate;
        },
      }),
      "@pol-market/events": async () => objectPlugin("events"),
      "@pol-market/events/client": async () => ({
        inject: ["model.events"],
        apply: () => void mounted.push("events"),
      }),
    },
  });
  stop = running.dispose;
  await running.loader.await();

  const apps = running.ctx.get("apps") as AppsService;
  const events = catalogListing("events");
  await apps.applyDefaults(CITY, [events], new Set([events.id]));
  await running.loader.await();

  void running.loader.create({ name: "slow-unrelated" });
  await apps.activateByName("events");
  expect(mounted).toEqual(["events"]);

  releaseSlow();
  await running.loader.await();
});

test("under a controlling Service Worker, the events slot mounts only on navigation", async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal("caches", {
      open: async () => ({ match: async () => undefined, put: async () => undefined }),
    });
    vi.stubGlobal("navigator", { serviceWorker: { controller: { state: "activated" } } });

    const panelInfo = cell({ activePanelId: "shell.home" as string | null, app: null as string | null, path: "/" });
    const activeSlots = new Set<string>();

    const profile: Profile = {
      name: "test-instant-slot-switch",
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
        "@pol-market/events/client": async () => ({
          inject: ["model.events"],
          apply(ctx: Context) {
            ctx.effect(() => {
              activeSlots.add("events");
              return () => void activeSlots.delete("events");
            });
          },
        }),
      },
    });
    stop = running.dispose;
    await running.loader.await();

    const apps = running.ctx.get("apps") as AppsService;
    const events = catalogListing("events");
    await apps.applyDefaults(CITY, [events], new Set([events.id]));
    expect(activeSlots.has("events")).toBe(false);

    await vi.advanceTimersByTimeAsync(2_500);
    expect(activeSlots.has("events")).toBe(false);
    panelInfo.set({ activePanelId: "events", app: events.id, path: "/events" });
    await vi.advanceTimersByTimeAsync(1);
    expect(activeSlots.has("events")).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test("on the desktop, someone signed in gets the client of an app that fills a place of the desktop; other apps keep to their model or wait", async () => {
  vi.useFakeTimers();
  try {
    const events = catalogListing("events", { fills: ["desk"] });
    const curate = catalogListing("curate", { hasTile: true });
    const archive = catalogListing("archive");
    const off = catalogListing("plaza", { fills: ["desk"] });
    const panelInfo = cell({ activePanelId: "shell.home" as string | null, app: null as string | null, path: "/" });
    const models: string[] = [];
    const clients: string[] = [];
    const client = (name: string) => async () => ({
      inject: [`model.${name}`],
      apply() {
        clients.push(name);
      },
    });
    const profile: Profile = {
      name: "test-desk-cards",
      kind: "device",
      layers: [
        {
          source: "test",
          patches: [
            { op: "insert", row: { id: "test-keys", name: "test-keys" } },
            { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client" } },
            { op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "" } } },
          ],
        },
      ],
    };
    let did: string | undefined;
    const running = await boot(profile, [], {
      modules: {
        ...deviceModules,
        "test-keys": async () => ({
          apply(ctx: Context) {
            ctx.provide("keys", { did: () => did });
          },
        }),
        "@pol/ui-layout/client": async () => ({
          apply(ctx: Context) {
            ctx.provide("layout", { panelInfo });
          },
        }),
        "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
        "@pol-market/events": async () => objectPlugin("events", () => models.push("events")),
        "@pol-market/curate": async () => objectPlugin("curate", () => models.push("curate")),
        "@pol-market/archive": async () => objectPlugin("archive", () => models.push("archive")),
        "@pol-market/plaza": async () => objectPlugin("plaza", () => models.push("plaza")),
        "@pol-market/events/client": client("events"),
        "@pol-market/curate/client": client("curate"),
        "@pol-market/archive/client": client("archive"),
        "@pol-market/plaza/client": client("plaza"),
      },
    });
    stop = running.dispose;
    await running.loader.await();

    const apps = running.ctx.get("apps") as AppsService;
    await apps.applyDefaults(CITY, [events, curate, archive, off], new Set([events.id, curate.id, archive.id, off.id]));
    await apps.setEnabled(off.id, false);
    await vi.advanceTimersByTimeAsync(500);
    expect(models).toEqual([]);
    expect(clients).toEqual([]);

    did = "did:zu:ada";
    running.ctx.emit("keys/loaded", did);
    await vi.advanceTimersByTimeAsync(500);
    expect(models.sort()).toEqual(["curate", "events"]);
    expect(clients).toEqual(["events"]);
    expect(running.loader.store[`app-${archive.id}`]).toBeUndefined();
    expect(running.loader.store[`app-${off.id}`]).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

test("opening /demos keeps post lazy without ZuPost extension, and wakes post/client automatically when ZuPost extension is present", async () => {
  const dataset: Record<string, string | undefined> = {};
  const win = new EventTarget();
  const mutationCallbacks = new Set<() => void>();
  let activeObservers = 0;

  class FakeMutationObserver {
    private readonly cb: () => void;
    private observing = false;
    constructor(cb: () => void) {
      this.cb = cb;
    }
    observe(): void {
      if (!this.observing) {
        this.observing = true;
        activeObservers += 1;
        mutationCallbacks.add(this.cb);
      }
    }
    disconnect(): void {
      if (this.observing) {
        this.observing = false;
        activeObservers -= 1;
        mutationCallbacks.delete(this.cb);
      }
    }
  }

  vi.stubGlobal("window", win);
  vi.stubGlobal("document", { documentElement: { dataset } });
  vi.stubGlobal("MutationObserver", FakeMutationObserver);

  const demos = catalogListing("demos");
  const post = catalogListing("post");
  const panelInfo = cell({
    activePanelId: "demos" as string | null,
    app: demos.id as string | null,
    path: "/demos",
  });
  const loadedModels: string[] = [];
  const loadedClients: string[] = [];

  const profile: Profile = {
    name: "test-demos-zupost-wake",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [
          { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client" } },
          {
            op: "insert",
            row: {
              id: "apps",
              name: "@pol/apps",
              config: {
                key: "",
                shipped: [shippedEntry("demos", true), shippedEntry("post", false)],
              },
            },
          },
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
      "@pol-market/demos": async () => objectPlugin("demos", () => loadedModels.push("demos")),
      "@pol-market/post": async () => objectPlugin("post", () => loadedModels.push("post")),
      "@pol-market/demos/client": async () => ({
        inject: ["model.demos"],
        apply() {
          loadedClients.push("demos");
        },
      }),
      "@pol-market/post/client": async () => ({
        inject: ["model.post"],
        apply() {
          loadedClients.push("post");
        },
      }),
    },
  });
  stop = running.dispose;
  await running.loader.await();

  const apps = running.ctx.get("apps") as AppsService;
  await apps.applyDefaults(CITY, [demos, post], new Set([demos.id]));
  await running.loader.await();

  await vi.waitFor(() => expect(loadedClients).toEqual(["demos"]));
  expect(loadedModels).toEqual(["demos"]);
  expect(apps.list().map((a) => a.name)).toEqual(["demos"]);
  expect(running.loader.store[`app-${post.id}`]).toBeUndefined();
  expect(running.loader.store[`app-${post.id}-ui`]).toBeUndefined();
  expect(activeObservers).toBe(1);

  dataset.zupostExtension = "0.2.13";
  for (const cb of mutationCallbacks) cb();

  await vi.waitFor(() => expect(loadedClients).toEqual(["demos", "post"]));
  expect(loadedModels).toEqual(["demos", "post"]);
  expect(running.loader.store[`app-${post.id}-ui`]?.innerFiber).toBeDefined();
  expect(apps.list().map((a) => a.name)).toEqual(["demos"]);

  await running.dispose();
  stop = undefined;
  expect(activeObservers).toBe(0);
});

test("zupost:ready respects disabled post in roster and mounts post/client once re-enabled", async () => {
  const win = new EventTarget();
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", { documentElement: { dataset: {} } });

  const demos = catalogListing("demos");
  const post = catalogListing("post");
  const panelInfo = cell({
    activePanelId: "demos" as string | null,
    app: demos.id as string | null,
    path: "/demos",
  });
  const loadedClients: string[] = [];

  const profile: Profile = {
    name: "test-demos-zupost-roster",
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
      "@pol-market/demos": async () => objectPlugin("demos"),
      "@pol-market/post": async () => objectPlugin("post"),
      "@pol-market/demos/client": async () => ({
        inject: ["model.demos"],
        apply() {
          loadedClients.push("demos");
        },
      }),
      "@pol-market/post/client": async () => ({
        inject: ["model.post"],
        apply() {
          loadedClients.push("post");
        },
      }),
    },
  });
  stop = running.dispose;
  await running.loader.await();

  const apps = running.ctx.get("apps") as AppsService;
  await apps.applyDefaults(CITY, [demos], new Set([demos.id]));
  await apps.install(post, CITY, {}, true);
  await apps.setEnabled(post.id, false);
  await vi.waitFor(() => expect(loadedClients).toEqual(["demos"]));

  win.dispatchEvent(new Event("zupost:ready"));
  await running.loader.await();
  expect(loadedClients).toEqual(["demos"]);
  expect(running.loader.store[`app-${post.id}-ui`]).toBeUndefined();

  await apps.setEnabled(post.id, true);
  await vi.waitFor(() => expect(loadedClients).toEqual(["demos", "post"]));
  expect(running.loader.store[`app-${post.id}-ui`]?.innerFiber).toBeDefined();
});

async function lifecyclePage(path = "/", shipped: readonly ShippedEntry[] = []) {
  const events = catalogListing("events");
  const companion = catalogListing("plaza", { fills: ["events"] });
  const panelInfo = cell({
    activePanelId: path === "/" ? "shell.home" : "events",
    app: path === "/" ? null : events.id,
    path,
  });
  const files = {
    prefetch: vi.fn(async (_name: string) => {}),
    remove: vi.fn(async (_name: string) => {}),
    failed: vi.fn((_name: string) => {}),
  };
  const evaluate = vi.fn(async () => objectPlugin("events"));
  const client = vi.fn(async () => ({ inject: ["model.events"], apply() {} }));
  const unrelated = vi.fn(async () => objectPlugin("plaza"));
  const running = await boot(
    {
      name: "test-device-lifecycle",
      kind: "device",
      layers: [
        {
          source: "test",
          patches: [
            { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client" } },
            { op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "pol.apps:testing", shipped } } },
          ],
        },
      ],
    },
    [],
    {
      modules: {
        ...deviceModules,
        "@pol/ui-layout/client": async () => ({
          apply(ctx: Context) {
            ctx.provide("layout", { panelInfo });
          },
        }),
        "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
        "@pol/apps/files": async () => files,
        "@pol-market/events": evaluate,
        "@pol-market/events/client": client,
        "@pol-market/plaza": unrelated,
        "@pol-market/archive": async () => objectPlugin("archive"),
        "@pol-market/archive/client": async () => ({ inject: ["model.archive"], apply() {} }),
      },
    },
  );
  stop = running.dispose;
  return {
    events,
    companion,
    ctx: running.ctx,
    apps: running.ctx.apps,
    loader: running.loader,
    panelInfo,
    files,
    evaluate,
    client,
    unrelated,
  };
}

test("install, warm and enable only register released code, first use mounts, uninstall drops files and leaves data alone", async () => {
  const data = new Map([["events:notes", "draft"]]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
  const { apps, events, evaluate, client, files, loader } = await lifecyclePage();
  await apps.install(events, CITY, {});
  expect(files.prefetch).toHaveBeenCalledWith("events");
  apps.warmByName("events");
  expect(files.prefetch).toHaveBeenCalledTimes(2);
  expect(evaluate).not.toHaveBeenCalled();
  expect(client).not.toHaveBeenCalled();
  expect(apps.modelOf(events.id)).toBeUndefined();
  await apps.activate(events.id);
  expect(evaluate).toHaveBeenCalledOnce();
  expect(apps.modelOf(events.id)).toBeDefined();
  expect(loader.store[`app-${events.id}-ui`]?.innerFiber?.isReady).toBe(true);
  await apps.setEnabled(events.id, false);
  expect(apps.modelOf(events.id)).toBeUndefined();
  expect(await apps.activateTarget("events")).toBeUndefined();
  expect(files.remove).not.toHaveBeenCalled();
  await apps.setEnabled(events.id, true);
  expect(evaluate).toHaveBeenCalledOnce();
  await apps.activate(events.id);
  expect(apps.modelOf(events.id)).toBeDefined();
  await apps.uninstall(events.id);
  expect(files.remove).toHaveBeenCalledWith("events");
  expect(apps.modelOf(events.id)).toBeUndefined();
  expect(apps.choices()[events.id]?.on).toBe(false);
  expect(await apps.activateTarget("events")).toBeUndefined();
  expect(data.get("events:notes")).toBe("draft");
});

test.each(["/events/picnic-3489", "/events/picnic-3489/upload?via=qr"])("only Archive starts alongside Events on %s", async (path) => {
  vi.useFakeTimers();
  try {
    const { apps, events, companion, client, unrelated, loader } = await lifecyclePage(path);
    const archive = catalogListing("archive", { fills: ["events"] });
    const defaults = [companion, events, archive];
    await apps.applyDefaults(CITY, defaults, new Set(defaults.map((a) => a.id)));
    await loader.await();
    await apps.activate(events.id);
    await vi.advanceTimersByTimeAsync(5000);
    await loader.await();
    expect(client).toHaveBeenCalled();
    expect(apps.modelOf(archive.id)).toBeDefined();
    expect(loader.store[`app-${archive.id}-ui`]?.innerFiber?.isReady).toBe(true);
    expect(unrelated).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test("an event detail asks only for its own model and UI without Archive, even after idle and reconnect", async () => {
  vi.useFakeTimers();
  try {
    const { ctx, apps, events, companion, client, files, unrelated, loader } = await lifecyclePage("/events/picnic-3489");
    await apps.applyDefaults(CITY, [companion, events], new Set([events.id, companion.id]));
    await loader.await();
    await apps.activate(events.id);
    ctx.emit("link/state", "up", "down", "https://example.com");
    await vi.advanceTimersByTimeAsync(5000);
    expect(client).toHaveBeenCalled();
    expect(unrelated).not.toHaveBeenCalled();
    expect(files.prefetch).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test("interrupted native update leaves old choice and live model, failed activation restores previous version", async () => {
  const { apps, events, files, client, loader } = await lifecyclePage();
  await apps.install(events, CITY, {});
  await apps.activate(events.id);
  const old = apps.modelOf(events.id);
  const choices = apps.choices();
  const next = { ...events, version: "0.2.0", cid: "events-next" };
  files.prefetch.mockRejectedValueOnce(new Error("interrupted"));
  await expect(apps.install(next, CITY, {})).rejects.toThrow("interrupted");
  expect(apps.modelOf(events.id)).toBe(old);
  expect(apps.choices()).toEqual(choices);
  expect(files.failed).not.toHaveBeenCalled();
  client.mockRejectedValueOnce(new Error("bad client"));
  await expect(apps.install(next, CITY, {})).rejects.toThrow("bad client");
  expect(apps.choices()).toEqual(choices);
  expect(apps.installed(events.id)).toMatchObject({ version: events.version, error: undefined });
  expect(apps.modelOf(events.id)).toBeDefined();
  expect(loader.store[`app-${events.id}-ui`]?.innerFiber?.isReady).toBe(true);
  expect(files.failed).toHaveBeenCalledExactlyOnceWith("events");
  await apps.install(next, CITY, {});
  expect(apps.installed(events.id)).toMatchObject({ version: next.version, error: undefined });
  expect(apps.choices()[events.id]?.listing).toBe(next.cid);
});

test("cancel during native registration cannot resurrect a plugin or trigger a release rollback", async () => {
  const { apps, events, files, evaluate } = await lifecyclePage();
  let release!: () => void;
  const gate = new Promise<void>((done) => {
    release = done;
  });
  files.prefetch.mockReturnValueOnce(gate);
  const pending = apps.install(events, CITY, {});
  await apps.uninstall(events.id);
  release();
  await pending;
  expect(apps.installed(events.id)).toBeUndefined();
  expect(files.failed).not.toHaveBeenCalled();
  expect(evaluate).not.toHaveBeenCalled();
});

test("a page cannot advertise a different listing for its shipped factory", async () => {
  const { events, apps, files } = await lifecyclePage("/", [shippedEntry("events", false)]);
  await apps.install(events, CITY, {});
  const incoming = { ...events, cid: "later", version: "2.0.0" };
  await expect(apps.install(incoming, CITY, {})).rejects.toThrow(/release/i);
  expect(apps.installed(events.id)?.version).toBe(events.version);
  const code = '(require) => ({ name: "events", apply() {} })';
  const external = { ...events, id: appId(THIRD, events.name), publisher: THIRD, code, cid: codeCid(code) };
  await apps.install(external, CITY, {});
  expect(apps.installed(external.id)?.listing).toEqual(external.cid);
  expect(files.prefetch).toHaveBeenCalledOnce();
});

test("a synced install on an event detail waits for local registration after leaving the detail", async () => {
  const { apps, files, companion, panelInfo, ctx } = await lifecyclePage("/events/picnic");
  const choice = { on: true, at: 10, enabled: false, city: CITY, listing: companion.cid, grants: {} };
  await apps.adopt({ [companion.id]: choice });
  await apps.applyDefaults(CITY, [companion], new Set());
  expect(files.prefetch).not.toHaveBeenCalled();
  expect(apps.installed(companion.id)).toBeUndefined();
  expect(apps.choices()[companion.id]).toEqual(choice);
  const rerun = vi.fn(() => void apps.applyDefaults(CITY, [companion], new Set()));
  ctx.on("apps/carried", rerun);
  panelInfo.set({ activePanelId: "shell.home", app: null, path: "/" });
  await vi.waitFor(() => expect(apps.installed(companion.id)?.enabled).toBe(false));
  expect(rerun).toHaveBeenCalledOnce();
  expect(files.prefetch).toHaveBeenCalledWith("plaza");
});

test("offline events leave missing companions pending and can mount them once available", async () => {
  vi.stubGlobal("navigator", { onLine: false });
  const { apps, events, companion, files, unrelated, panelInfo } = await lifecyclePage("/events/picnic");
  await apps.applyDefaults(CITY, [events, companion], new Set([events.id, companion.id]));
  files.prefetch.mockRejectedValue(new Error("not on device"));
  panelInfo.set({ activePanelId: "events", app: events.id, path: "/events" });
  await apps.activate(events.id);
  await vi.waitFor(() => expect(files.prefetch).toHaveBeenCalledWith("plaza"));
  expect(unrelated).not.toHaveBeenCalled();
  expect(files.failed).not.toHaveBeenCalled();
  expect(apps.modelOf(events.id)).toBeDefined();
  files.prefetch.mockResolvedValue();
  await apps.activate(events.id);
  await vi.waitFor(() => expect(apps.modelOf(companion.id)).toBeDefined());
});

test("a local download keeps default grants, choices, active fibers and disabled apps untouched", async () => {
  const { apps, files, events, evaluate, client } = await lifecyclePage();
  await apps.install(events, CITY, { read: ["local"] }, true);
  expect(apps.installed(events.id)?.downloadable).toBe(true);
  await apps.activate(events.id);
  const active = apps.modelOf(events.id);
  expect(active).toBeDefined();
  evaluate.mockClear();
  client.mockClear();
  const original = apps.installed(events.id);
  await apps.download(events.id);
  expect(files.prefetch).toHaveBeenCalledWith("events");
  expect(apps.choices()).toEqual({});
  expect(apps.modelOf(events.id)).toBe(active);
  expect(apps.installed(events.id)).toEqual(original);
  await apps.setEnabled(events.id, false);
  const choices = apps.choices();
  await apps.download(events.id);
  expect(files.prefetch).toHaveBeenCalledTimes(2);
  expect(apps.installed(events.id)?.enabled).toBe(false);
  expect(apps.choices()).toEqual(choices);
  expect(evaluate).not.toHaveBeenCalled();
  expect(client).not.toHaveBeenCalled();
  await apps.uninstall(events.id);
  await expect(apps.download(events.id)).rejects.toThrow();
});
