import { type App, audit, boot, type Profile } from "@pol/boot";
import { appId, type Listing } from "@pol/contract/market";
import { deviceModules } from "@pol/device";
import type { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import { type AppsService, arrangedOf, type Choice, inOrder, keepOrder } from "../src/index.ts";

const MODULES = {
  ...deviceModules,
  "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
  "@pol/views": async () => (await import("@pol/views")).ViewService,
  "@pol-market/pinboard": async () => ({
    name: "pinboard",
    apply(ctx: Context) {
      ctx.provide("model.pinboard", { sources: {} });
    },
  }),
  "@pol-market/post": async () => ({
    name: "post",
    apply(ctx: Context) {
      ctx.provide("model.post", { sources: {} });
    },
  }),
};

const PUBLISHER = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ID = appId(PUBLISHER, "aide");

const profile: Profile = {
  name: "test-device",
  kind: "device",
  layers: [{ source: "test", patches: [{ op: "insert", row: { id: "apps", name: "@pol/apps" } }] }],
};

function version(v: string, grants: Listing["grants"] = {}, services: readonly string[] = []): Listing {
  return {
    id: ID,
    cid: `cid-${v}`,
    publisher: PUBLISHER,
    name: "aide",
    title: "助手",
    summary: "",
    version: v,
    notes: "",
    code: `(require) => ({ version: "${v}", apply() {} })`,
    grants,
    services,
    category: "AI",
    icon: "a-sheet",
    color: "blue",
    for: [],
    desk: true,
    at: 0,
  };
}

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
});

async function device(): Promise<{
  apps: AppsService;
  intercept: () => unknown;
  changed: () => number;
  chosen: () => number;
  carried: () => number;
}> {
  const running = await boot(profile, [], { modules: MODULES });
  stop = running.dispose;
  await running.loader.await();
  const apps = running.ctx.get("apps") as AppsService;
  let changes = 0;
  let choices = 0;
  let carries = 0;
  running.ctx.on("apps/changed", () => {
    changes++;
  });
  running.ctx.on("apps/chosen", () => {
    choices++;
  });
  running.ctx.on("apps/carried", () => {
    carries++;
  });
  return {
    apps,
    intercept: () => running.loader.store[`app-${ID}`]?.options.intercept,
    changed: () => changes,
    chosen: () => choices,
    carried: () => carries,
  };
}

const DATA = { data: { read: ["aide/thread"], write: ["aide/thread"] } };

test("a newer version is taken automatically with its listing grants and services", async () => {
  const { apps, intercept } = await device();
  await apps.install(version("0.1.1", DATA, ["llm"]), CITY, DATA);
  const nextGrants = { data: { read: ["aide/thread"] } };
  await apps.follow([version("0.1.2", nextGrants, ["llm"])]);
  expect(apps.installed(ID)).toMatchObject({
    version: "0.1.2",
    listing: "cid-0.1.2",
    grants: nextGrants,
    waiting: undefined,
    error: undefined,
  });
  expect(intercept()).toEqual(nextGrants);
});

test("a newer version that asks for more grants or services auto-updates directly without waiting", async () => {
  const { apps, intercept, changed } = await device();
  await apps.install(version("0.1.1", {}, ["llm"]), CITY, {});
  const before = changed();
  const nextGrants = { keys: { types: ["aide/share"] }, ...DATA };
  await apps.follow([version("0.1.2", nextGrants, ["llm", "stt"])]);
  const status = apps.installed(ID);
  expect(status).toMatchObject({
    version: "0.1.2",
    listing: "cid-0.1.2",
    grants: nextGrants,
    services: ["llm", "stt"],
    waiting: undefined,
    error: undefined,
  });
  expect(intercept()).toEqual(nextGrants);
  expect(changed()).toBeGreaterThan(before);

  const after = changed();
  await apps.follow([version("0.1.2", nextGrants, ["llm", "stt"])]);
  expect(changed()).toBe(after);
});

test("sequential newer versions with changing grants all auto-update without waiting", async () => {
  const { apps } = await device();
  await apps.install(version("0.1.1", DATA), CITY, DATA);
  await apps.follow([version("0.1.2", { ...DATA, files: { write: ["image/*"] } })]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.2", waiting: undefined });
  await apps.follow([version("0.1.3", { ...DATA, files: { write: ["image/png", "audio/ogg"] } })]);
  expect(apps.installed(ID)).toMatchObject({
    version: "0.1.3",
    grants: { ...DATA, files: { write: ["image/png", "audio/ogg"] } },
    waiting: undefined,
  });
  await apps.follow([version("0.1.4", DATA)]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.4", grants: DATA, waiting: undefined });
});

test("an app installed before the services agreed to were kept is not stopped for its services", async () => {
  const { apps } = await device();
  await apps.install(version("0.1.1"), CITY, {});
  const kept = (apps as unknown as { roster: { apps: Array<Record<string, unknown>> } }).roster;
  delete kept.apps[0]?.services;
  await apps.follow([version("0.1.2", {}, ["llm"])]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.2", services: ["llm"], waiting: undefined });
});

test("a city default follows with what the new version asks for", async () => {
  const { apps, intercept } = await device();
  await apps.applyDefaults(CITY, [version("0.1.1")], new Set([ID]));
  expect(apps.installed(ID)).toMatchObject({ byDefault: true, grants: {} });
  await apps.follow([version("0.1.2", DATA, ["llm"])]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.2", byDefault: true, grants: DATA, waiting: undefined });
  expect(intercept()).toEqual(DATA);
});

test("a pol workshop app auto-updates even when a new version asks for more grants or services", async () => {
  const { apps } = await device();
  const polId = appId("pol", "post");
  const polVersion = (v: string, grants: Listing["grants"] = {}, services: readonly string[] = []): Listing => ({
    ...version(v, grants, services),
    id: polId,
    cid: `cid-pol-${v}`,
    publisher: "pol",
    name: "post",
    title: "发布",
  });
  await apps.install(polVersion("0.1.1", {}, ["svc.x"]), CITY, {});
  expect(apps.installed(polId)).toMatchObject({ version: "0.1.1", byDefault: false, grants: {}, services: ["svc.x"] });

  const nextGrants = { keys: { types: ["social/grant"] }, ...DATA };
  await apps.follow([polVersion("0.1.2", nextGrants, ["svc.x", "svc.fb"])]);
  expect(apps.installed(polId)).toMatchObject({
    version: "0.1.2",
    listing: "cid-pol-0.1.2",
    byDefault: false,
    grants: nextGrants,
    services: ["svc.x", "svc.fb"],
    waiting: undefined,
    error: undefined,
  });
});

test("a carried pol workshop app installs the newer listing directly even when grants grow", async () => {
  const { apps } = await device();
  const polId = appId("pol", "post");
  const polListing: Listing = {
    ...version("0.2.0", { keys: { types: ["social/grant"] }, ...DATA }, ["svc.x", "svc.fb"]),
    id: polId,
    cid: "cid-pol-0.2.0",
    publisher: "pol",
    name: "post",
    title: "发布",
  };
  await apps.adopt({ [polId]: { on: true, listing: "cid-pol-0.1.0", grants: {}, services: ["svc.x"], at: 1 } });
  await apps.applyDefaults(CITY, [polListing], new Set());
  expect(apps.installed(polId)).toMatchObject({
    version: "0.2.0",
    listing: "cid-pol-0.2.0",
    grants: { keys: { types: ["social/grant"] }, ...DATA },
    services: ["svc.x", "svc.fb"],
    waiting: undefined,
  });
});

test("an app the person turned off stays off when it follows", async () => {
  const { apps, intercept } = await device();
  await apps.install(version("0.1.1"), CITY, {});
  await apps.setEnabled(ID, false);
  await apps.follow([version("0.1.2")]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.2", enabled: false });
  expect(intercept()).toBeUndefined();
});

test("uninstalling forgets the version that waits", async () => {
  const { apps } = await device();
  await apps.install(version("0.1.1"), CITY, {});
  await apps.follow([version("0.1.2", DATA)]);
  await apps.uninstall(ID);
  await apps.install(version("0.1.1"), CITY, {});
  expect(apps.installed(ID)?.waiting).toBeUndefined();
});

test("what the person had on the desktop this one replaces is carried: installed when its listing is seen, and a default they took off stays off", async () => {
  const { apps } = await device();
  const OTHER = appId(PUBLISHER, "live");
  const other: Listing = { ...version("1.0.0"), id: OTHER, name: "live", title: "现场", cid: "cid-live" };
  await apps.applyDefaults(CITY, [other], new Set([OTHER]));
  expect(apps.installed(OTHER)).toMatchObject({ byDefault: true });

  await apps.carry([ID], [OTHER]);
  expect(apps.installed(OTHER)).toBeUndefined();
  expect(apps.installed(ID)).toBeUndefined();

  await apps.applyDefaults(CITY, [version("0.1.1", DATA), other], new Set([OTHER]));
  expect(apps.installed(ID)).toMatchObject({ byDefault: false, grants: DATA });
  expect(apps.installed(OTHER)).toBeUndefined();

  await apps.uninstall(ID);
  await apps.applyDefaults(CITY, [version("0.1.1", DATA), other], new Set([OTHER]));
  expect(apps.installed(ID)).toBeUndefined();
});

test("an app installed before listings said whom it is for takes that from its listing, with no new version", async () => {
  const { apps, changed } = await device();
  await apps.install(version("0.1.1", DATA), CITY, DATA);
  const before = changed();
  await apps.follow([{ ...version("0.1.1", DATA), for: ["coordinator"], desk: false }]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.1", for: ["coordinator"], desk: false, waiting: undefined });
  expect(changed()).toBeGreaterThan(before);
});

test("whom an app is for follows its newest listing alongside automatic updates", async () => {
  const { apps } = await device();
  await apps.install(version("0.1.1", DATA), CITY, DATA);
  const more = { data: { read: ["aide/thread", "aide/note"], write: ["aide/thread"] } };
  await apps.follow([{ ...version("0.1.2", more), for: ["coordinator"], desk: false }]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.2", grants: more, for: ["coordinator"], desk: false, waiting: undefined });
});

test("which apps' places an app fills follows its listing with no new version, so it is woken with the apps it fills", async () => {
  const { apps, changed } = await device();
  await apps.install(version("0.1.1", DATA), CITY, DATA);
  const before = changed();
  await apps.follow([{ ...version("0.1.1", DATA), fills: ["events"] }]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.1", fills: ["events"], waiting: undefined });
  expect(changed()).toBeGreaterThan(before);
  await apps.follow([version("0.1.1", DATA)]);
  expect(apps.installed(ID)?.fills).toBeUndefined();
});

test("one fill whose name holds a space is not taken for two fills, so following the two replaces it", async () => {
  const { apps, changed } = await device();
  const listing = version("0.1.1", DATA);
  await apps.install({ ...listing, fills: ["events archive"] }, CITY, DATA);
  const before = changed();
  await apps.follow([{ ...listing, fills: ["events", "archive"] }]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.1", fills: ["archive", "events"], waiting: undefined });
  expect(changed()).toBeGreaterThan(before);
});

test("fills that differ only in order or repetition are the same fills: kept once, in order, and following them changes nothing", async () => {
  const { apps, changed } = await device();
  const listing = version("0.1.1", DATA);
  await apps.install({ ...listing, fills: ["events", "curate", "events"] }, CITY, DATA);
  expect(apps.installed(ID)?.fills).toEqual(["curate", "events"]);
  const before = changed();
  await apps.follow([{ ...listing, fills: ["curate", "events", "curate"] }]);
  expect(changed()).toBe(before);
  expect(apps.installed(ID)?.fills).toEqual(["curate", "events"]);
  await apps.follow([{ ...listing, fills: ["curate"] }]);
  expect(apps.installed(ID)?.fills).toEqual(["curate"]);
  await apps.follow([{ ...listing, fills: [] }]);
  expect(apps.installed(ID)?.fills).toBeUndefined();
});

test("fills that are not a list of app short names do not break following the catalogue, and keep only the names", async () => {
  const { apps } = await device();
  const listing = version("0.1.1", DATA);
  await apps.install(listing, CITY, DATA);
  for (const [fills, kept] of [
    ["7", undefined],
    ['{"events":true}', undefined],
    ["null", undefined],
    ['"events"', undefined],
    ['[7,null,["events"],"events\\u0000","Events","events"]', ["events"]],
  ] as const) {
    await apps.follow([{ ...listing, fills: JSON.parse(fills) }]);
    expect(apps.installed(ID)?.fills, fills).toEqual(kept);
  }
  await apps.follow([{ ...listing, fills: Array.from({ length: 500 }, (_, i) => `a${i}`) }]);
  expect(apps.installed(ID)?.fills).toHaveLength(64);
});

test("an app built for an older pol does not run and says why, instead of waiting for a service that never comes", async () => {
  const { apps } = await device();
  const old = { ...version("0.1.0"), code: `(require) => ({ inject: ["slots"], apply(ctx) { ctx.slots.show("aide", {}); } })` };
  await apps.install(old, CITY, {});
  const status = apps.installed(ID);
  expect(status?.error).toBe(
    "aide was built for an older pol: it asks for slots, which pol calls views now; its publisher has to build it again",
  );
  await apps.follow([version("0.1.1")]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.1", error: undefined });
});

test("what the person does is kept as their choice, with when; what the city does is not", async () => {
  const { apps, chosen } = await device();
  const OTHER = appId(PUBLISHER, "live");
  const other: Listing = { ...version("1.0.0"), id: OTHER, name: "live", title: "现场", cid: "cid-live" };
  await apps.applyDefaults(CITY, [other], new Set([OTHER]));
  expect(apps.choices()).toEqual({});
  expect(chosen()).toBe(0);

  await apps.install(version("0.1.1", DATA, ["llm"]), CITY, DATA);
  const installed = apps.choices()[ID] as Choice;
  expect(installed).toMatchObject({ on: true, enabled: true, city: CITY, listing: "cid-0.1.1", grants: DATA, services: ["llm"] });
  expect(chosen()).toBe(1);

  await apps.setEnabled(ID, false);
  const off = apps.choices()[ID] as Choice;
  expect(off).toMatchObject({ on: true, enabled: false });
  expect(off.at).toBeGreaterThan(installed.at);

  await apps.setEnabled(OTHER, false, false);
  expect(apps.installed(OTHER)).toMatchObject({ enabled: false });
  expect(apps.choices()[OTHER]).toBeUndefined();
  expect(chosen()).toBe(2);

  await apps.setEnabled(ID, true);
  await apps.follow([version("0.1.2", {}, ["llm"])]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.2" });
  expect(apps.choices()[ID]).toMatchObject({ listing: "cid-0.1.1" });
  expect(chosen()).toBe(3);

  await apps.uninstall(ID);
  const gone = apps.choices()[ID] as Choice;
  expect(gone.on).toBe(false);
  expect(gone.at).toBeGreaterThan(off.at);
  expect(chosen()).toBe(4);
});

test("what they chose on another device is taken here, and is not said again", async () => {
  const { apps, chosen, carried, intercept } = await device();
  const T = 1794528000000;
  const MORE = { ...DATA, files: { read: true } };
  await apps.adopt({ [ID]: { at: T, on: true, enabled: true, city: CITY, listing: "cid-0.1.1", grants: DATA, services: ["llm"] } });
  expect(apps.installed(ID)).toBeUndefined();
  expect(carried()).toBe(1);
  await apps.applyDefaults(CITY, [version("0.1.1", MORE, ["llm"])], new Set());
  expect(apps.installed(ID)).toMatchObject({ byDefault: false, enabled: true, grants: MORE, listing: "cid-0.1.1" });
  expect(intercept()).toEqual(MORE);

  await apps.adopt({ [ID]: { at: T - 1, on: false } });
  expect(apps.installed(ID)).toBeDefined();

  await apps.adopt({ [ID]: { at: T + 1, on: true, enabled: false, city: CITY, listing: "cid-0.1.1", grants: DATA, services: ["llm"] } });
  expect(apps.installed(ID)).toMatchObject({ enabled: false });
  await apps.follow([version("0.1.2", MORE, ["llm"])]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.2", enabled: false, waiting: undefined });
  await apps.adopt({ [ID]: { at: T + 2, on: true, enabled: true, city: CITY, listing: "cid-0.1.2", grants: MORE, services: ["llm"] } });
  expect(apps.installed(ID)).toMatchObject({ enabled: true, grants: MORE });

  await apps.adopt({ [ID]: { at: T + 3, on: false } });
  expect(apps.installed(ID)).toBeUndefined();
  await apps.applyDefaults(CITY, [version("0.1.2", MORE, ["llm"])], new Set([ID]));
  expect(apps.installed(ID)).toBeUndefined();

  expect(chosen()).toBe(0);
  expect(apps.choices()[ID]).toEqual({ at: T + 3, on: false });
});

test("a carried choice installs the newer listing directly even when grants grow", async () => {
  const { apps } = await device();
  const T = 1794528000000;
  await apps.adopt({ [ID]: { at: T, on: true, enabled: true, city: CITY, listing: "cid-0.1.1", grants: {}, services: [] } });
  await apps.applyDefaults(CITY, [version("0.1.2", DATA)], new Set());
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.2", grants: DATA, waiting: undefined });
});

test("what was carried from V0.2 is the person's choice too, and goes to their other devices", async () => {
  const { apps, chosen } = await device();
  const OTHER = "other-app-id";
  await apps.carry([ID], [OTHER]);
  expect(apps.choices()[ID]).toMatchObject({ on: true });
  expect(apps.choices()[ID]?.listing).toBeUndefined();
  expect(apps.choices()[OTHER]).toMatchObject({ on: false });
  expect(chosen()).toBe(1);
  const { apps: laptop } = await device();
  await laptop.adopt(apps.choices());
  await laptop.applyDefaults(CITY, [version("0.1.1", DATA)], new Set([OTHER]));
  expect(laptop.installed(ID)).toMatchObject({ byDefault: false, grants: DATA });
});

const PINBOARD = appId("pol", "pinboard");

function pinboard(publisher = "pol"): Listing {
  return {
    ...version("0.1.0"),
    id: appId(publisher, "pinboard"),
    cid: `cid-pinboard-${publisher}`,
    publisher,
    name: "pinboard",
    code: publisher === "pol" ? "" : `(require) => ({ name: "pinboard", apply() {} })`,
  };
}

async function withInterface(): Promise<{ apps: AppsService; running: App; seen: { loads: number; up: number; down: number } }> {
  const seen = { loads: 0, up: 0, down: 0 };
  const client = {
    inject: ["model.pinboard"],
    apply(ctx: Context) {
      seen.up += 1;
      ctx.effect(() => () => {
        seen.down += 1;
      });
    },
  };
  const running = await boot({ ...profile, layers: [{ source: "test", patches: [...(profile.layers[0]?.patches ?? []), VIEWS] }] }, [], {
    modules: {
      ...MODULES,
      "@pol-market/pinboard/client": async () => {
        seen.loads += 1;
        return client;
      },
    },
  });
  stop = running.dispose;
  return { apps: running.ctx.get("apps") as AppsService, running, seen };
}
const VIEWS = { op: "insert", row: { id: "views", name: "@pol/views" } } as const;

test("an app pol published comes with its interface: loaded only when installed, up with the app's model, gone with the app", async () => {
  const { apps, running, seen } = await withInterface();
  expect(seen.loads).toBe(0);

  await apps.install(pinboard(), CITY, {});
  await running.loader.await();
  expect(seen.loads).toBeGreaterThan(0);
  expect(seen).toMatchObject({ up: 1, down: 0 });
  expect(running.loader.store[`app-${PINBOARD}-ui`]?.options).toMatchObject({
    name: "@pol-market/pinboard/client",
    inject: ["model.pinboard"],
  });
  expect(apps.shipped().map((row) => row.name)).not.toContain("@pol-market/pinboard/client");
  expect(await audit(running.loader, [])).toEqual([]);

  await running.loader.remove(`app-${PINBOARD}`);
  await running.loader.await();
  expect(seen.down).toBe(1);
  expect(await audit(running.loader, [])).toEqual([]);

  await apps.uninstall(PINBOARD);
  expect(running.loader.store[`app-${PINBOARD}-ui`]).toBeUndefined();
});

test("uninstall updates the roster immediately but waits for the interface's asynchronous effect cleanup", async () => {
  const { apps, running, seen } = await withInterface();
  await apps.install(pinboard(), CITY, {});
  await running.loader.await();
  const client = running.loader.store[`app-${PINBOARD}-ui`]?.innerFiber;
  if (!client) throw new Error("missing interface");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let cleaned = false;
  let returned = false;
  const started = new Promise<void>((resolve) => {
    client.ctx.effect(() => async () => {
      resolve();
      await gate;
      cleaned = true;
    });
  });
  const removal = apps.uninstall(PINBOARD).then(() => {
    returned = true;
  });
  try {
    expect(apps.installed(PINBOARD)).toBeUndefined();
    await started;
    await Promise.resolve();
    expect(returned).toBe(false);
  } finally {
    release();
    await removal;
  }
  expect(cleaned).toBe(true);
  expect(seen.down).toBe(1);
  expect(running.loader.store[`app-${PINBOARD}`]).toBeUndefined();
  expect(running.loader.store[`app-${PINBOARD}-ui`]).toBeUndefined();
});

test("stopping the apps service removes its interface, object and worker rows before the next account starts", async () => {
  const { apps, running, seen } = await withInterface();
  const worker = version("1.0.0");
  await apps.install(pinboard(), CITY, {});
  await apps.install(worker, CITY, {});
  const roster = apps.serializeRoster();
  const { loader, ctx } = running;
  const rows = [`app-${PINBOARD}`, `app-${PINBOARD}-ui`, `app-${worker.id}`];
  expect(rows.every((row) => loader.store[row]?.innerFiber)).toBe(true);
  expect(apps.workerCommandsOf(worker.id)).toBeDefined();
  await loader.update("apps", { disabled: true });
  await loader.await();
  expect(rows.filter((row) => loader.store[row])).toEqual([]);
  expect(seen.down).toBe(1);
  expect(ctx.get("model.pinboard", false)).toBeUndefined();
  expect(ctx.get("commandBus", false)).toBeUndefined();
  await loader.update("apps", { disabled: false });
  await loader.await();
  const next = ctx.get("apps") as AppsService;
  expect(next).not.toBe(apps);
  next.hydrateRoster(roster);
  await next.activate(PINBOARD);
  await next.activate(worker.id);
  expect(next.workerCommandsOf(worker.id)).toBeDefined();
  expect(seen.up).toBe(2);
  expect(rows.every((row) => loader.store[row]?.innerFiber)).toBe(true);
});

test("an app another publisher put in the workshop gets no interface of pol's, nor does a tree without the interface's code", async () => {
  const { apps, running, seen } = await withInterface();
  await apps.install(pinboard(PUBLISHER), CITY, {});
  await running.loader.await();
  expect(seen.loads).toBe(0);
  expect(running.loader.store[`app-${appId(PUBLISHER, "pinboard")}-ui`]).toBeUndefined();
  await stop?.();

  const { apps: plain } = await device();
  await plain.install(pinboard(), CITY, {});
  expect(plain.installed(PINBOARD)?.error).toBeUndefined();
  expect(Object.keys((plain as unknown as { loader: { store: object } }).loader.store)).not.toContain(`app-${PINBOARD}-ui`);
});

test("each account's roster key keeps its own apps, and an empty key (signed-out visitor view) starts clean with only city defaults", async () => {
  const store = new Map<string, string>();
  const prev = (globalThis as { localStorage?: unknown }).localStorage;
  Object.assign(globalThis, {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
  });
  try {
    const startWith = async (key: string) => {
      const running = await boot(profile, [{ source: "account", patches: [{ op: "config", id: "apps", config: { key } }] }], {
        modules: MODULES,
      });
      await running.loader.await();
      return { apps: running.ctx.get("apps") as AppsService, dispose: running.dispose };
    };
    const defaultApp = version("1.0.0");
    const extraId = appId(PUBLISHER, "extra");
    const extraApp: Listing = { ...defaultApp, id: extraId, name: "extra", title: "额外应用", cid: "cid-extra" };

    const a = await startWith("pol.apps:did:zu:lin");
    await a.apps.applyDefaults(CITY, [defaultApp, extraApp], new Set([ID]));
    await a.apps.install(extraApp, CITY, {});
    await a.apps.uninstall(ID);
    expect(a.apps.list().map((x) => x.id)).toEqual([extraId]);
    await a.dispose();

    const visitor = await startWith("");
    await visitor.apps.applyDefaults(CITY, [defaultApp, extraApp], new Set([ID]));
    expect(visitor.apps.list().map((x) => x.id)).toEqual([ID]);
    expect(store.has("")).toBe(false);
    await visitor.dispose();

    const b = await startWith("pol.apps:did:zu:kai");
    await b.apps.applyDefaults(CITY, [defaultApp, extraApp], new Set([ID]));
    expect(b.apps.list().map((x) => x.id)).toEqual([ID]);
    await b.dispose();

    const aAgain = await startWith("pol.apps:did:zu:lin");
    expect(aAgain.apps.list().map((x) => x.id)).toEqual([extraId]);
    await aAgain.dispose();
  } finally {
    if (prev === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
    else Object.assign(globalThis, { localStorage: prev });
  }
});

function app(name: string, v = "1.0.0"): Listing {
  return {
    ...version(v),
    id: appId(PUBLISHER, name),
    name,
    title: name,
    cid: `cid-${name}-${v}`,
    code: `(require) => ({ v: "${name}-${v}", apply() {} })`,
  };
}

test("a newer version, a default read again or an app agreed to elsewhere keeps its place; a new app comes at the end", async () => {
  const { apps } = await device();
  const [a, b, c] = [app("a"), app("b"), app("c")];
  await apps.applyDefaults(CITY, [a, b, c], new Set([a.id, b.id, c.id]));
  const ids = (): string[] => apps.list().map((x) => x.id);
  expect(ids()).toEqual([a.id, b.id, c.id]);

  await apps.follow([app("a", "1.0.1")]);
  expect(apps.installed(a.id)?.version).toBe("1.0.1");
  expect(ids()).toEqual([a.id, b.id, c.id]);

  await apps.install(app("b", "1.0.2"), CITY, {});
  expect(ids()).toEqual([a.id, b.id, c.id]);

  const d = app("d");
  await apps.install(d, CITY, {});
  expect(ids()).toEqual([a.id, b.id, c.id, d.id]);
});

test("loading an external roster updates live readers without recording a new local choice", async () => {
  const { apps, changed, chosen } = await device();
  const a = app("a");
  await apps.install(a, CITY, {});
  const enabled = apps.serializeRoster();
  await apps.setEnabled(a.id, false);
  const disabled = apps.serializeRoster();
  const before = changed();
  const choices = chosen();
  apps.hydrateRoster(enabled);
  expect(apps.installed(a.id)?.enabled).toBe(true);
  expect(changed()).toBe(before + 1);
  apps.hydrateRoster(disabled);
  expect(apps.installed(a.id)?.enabled).toBe(false);
  expect(changed()).toBe(before + 2);
  expect(chosen()).toBe(choices);
});

test("what a pass over the roster changes is heard once, however many apps it touched", async () => {
  const { apps, changed } = await device();
  const listings = [app("a"), app("b"), app("c"), app("d")];
  const before = changed();
  await apps.applyDefaults(CITY, listings, new Set(listings.map((l) => l.id)));
  expect(apps.list()).toHaveLength(4);
  expect(changed()).toBe(before + 1);

  const next = changed();
  await apps.follow(listings.map((l) => app(l.name, "1.1.0")));
  expect(apps.list().every((x) => x.version === "1.1.0")).toBe(true);
  expect(changed()).toBe(next + 1);

  await apps.setEnabled(listings[0]?.id as string, false);
  expect(changed()).toBe(next + 2);
});

test("a choice made here keeps the desktop's order as the person's; one made elsewhere puts the tiles in its order", async () => {
  const { apps, chosen } = await device();
  const [a, b, c, d] = [app("a"), app("b"), app("c"), app("d")];
  await apps.applyDefaults(CITY, [a, b, c], new Set([a.id, b.id, c.id]));
  expect(apps.arrangement()).toBeUndefined();

  await apps.install(d, CITY, {});
  const kept = apps.arrangement();
  expect(kept?.order).toEqual([a.id, b.id, c.id, d.id]);
  expect(kept?.at).toBe(apps.choices()[d.id]?.at);

  const e = app("e");
  const T = (kept?.at ?? 0) + 10;
  await apps.adopt({}, { at: T, order: [c.id, e.id, a.id, d.id, b.id] });
  const ids = (): string[] => apps.list().map((x) => x.id);
  expect(ids()).toEqual([c.id, a.id, d.id, b.id]);
  await apps.install(e, CITY, {});
  expect(ids()).toEqual([c.id, e.id, a.id, d.id, b.id]);
  await apps.adopt({}, { at: T - 5, order: [b.id, a.id] });
  expect(ids()).toEqual([c.id, e.id, a.id, d.id, b.id]);

  const said = chosen();
  apps.arrange([b.id, a.id]);
  expect(ids()).toEqual([b.id, a.id, c.id, e.id, d.id]);
  expect(apps.arrangement()?.order).toEqual([b.id, a.id, c.id, e.id, d.id]);
  expect(chosen()).toBe(said + 1);

  await apps.uninstall(c.id);
  expect(apps.arrangement()?.order).toEqual([b.id, a.id, e.id, d.id]);
});

test("the home's pages as the person edits them are kept with the desktop's order, and an order chosen later keeps them", async () => {
  const { apps, chosen } = await device();
  const [a, b] = [app("a"), app("b")];
  await apps.applyDefaults(CITY, [a, b], new Set([a.id, b.id]));
  const said = chosen();
  const home = {
    pages: [
      { id: "events", widgets: ["events/next"], sizes: { "events/next": "medium" }, choices: { "events/next": "mine" } },
      { id: "mine", widgets: [], hidden: true as const },
    ],
  };
  apps.arrangeHome(home);
  const kept = apps.arrangement();
  expect(kept).toMatchObject({ order: [a.id, b.id], home });
  expect(kept?.home).not.toBe(home);
  expect(chosen()).toBe(said + 1);

  apps.arrange([b.id, a.id]);
  expect(apps.arrangement()).toMatchObject({ order: [b.id, a.id], home });
  expect(apps.arrangement()?.at).toBeGreaterThan(kept?.at ?? 0);
  apps.arrangeHome({ pages: [] });
  expect(apps.arrangement()).toMatchObject({ order: [b.id, a.id], home: { pages: [] } });
});

test("an arrangement read back keeps the home's pages that are pages, the sizes and choices that are words and a page hidden only by true, and has none when it was kept without", () => {
  expect(arrangedOf({ at: 1, order: ["a"] })).toEqual({ at: 1, order: ["a"] });
  expect(
    arrangedOf({
      at: 2,
      order: [],
      home: { pages: [{ id: "city", widgets: ["bulletin/latest"] }, { id: 3, widgets: [] }, { id: "mine", widgets: [1] }, null] },
    }),
  ).toEqual({ at: 2, order: [], home: { pages: [{ id: "city", widgets: ["bulletin/latest"] }] } });
  expect(arrangedOf({ at: 3, order: [], home: { pages: "none" } })).toEqual({ at: 3, order: [] });
  expect(
    arrangedOf({
      at: 4,
      order: [],
      home: {
        pages: [
          {
            id: "share",
            widgets: ["archive/latest"],
            sizes: { "archive/latest": "row", "plaza/moments": 2 },
            choices: { "archive/latest": "topic-1", "plaza/moments": false },
          },
          { id: "city", widgets: [], sizes: { x: null }, choices: "all", hidden: true },
          { id: "events", widgets: [], sizes: ["wide"], hidden: "yes" },
        ],
      },
    }),
  ).toEqual({
    at: 4,
    order: [],
    home: {
      pages: [
        { id: "share", widgets: ["archive/latest"], sizes: { "archive/latest": "row" }, choices: { "archive/latest": "topic-1" } },
        { id: "city", widgets: [], hidden: true },
        { id: "events", widgets: [] },
      ],
    },
  });
});

test("the order kept after a choice keeps the places of apps chosen elsewhere that are not here yet", () => {
  expect(keepOrder(["a", "b", "c"], [], () => false)).toEqual(["a", "b", "c"]);
  expect(keepOrder(["a", "c"], ["x", "a", "b", "y", "c", "z"], (id) => id === "b")).toEqual(["x", "a", "y", "c", "z"]);
  expect(keepOrder(["c", "a"], ["a", "x", "c"], () => false)).toEqual(["c", "a", "x"]);
  expect(inOrder([{ id: "a" }, { id: "b" }, { id: "c" }], ["c", "q"]).map((x) => x.id)).toEqual(["c", "a", "b"]);
});

test("the city board is not mounted or advertised before the coordinator role is known", async () => {
  const { apps } = await device();
  const BOARD = appId("pol", "board");
  await apps.install({ ...pinboard(), name: "board", id: BOARD, for: ["coordinator"] }, CITY, {}, true);
  expect(apps.list().some((a) => a.id === BOARD)).toBe(false);
  expect(await apps.activateTarget("board", { city: CITY })).toBeUndefined();
  expect(await apps.activateTarget(BOARD, { city: CITY })).toBeUndefined();
  expect(apps.resolveCommandApp("board").kind).toBe("not_found");
  expect(apps.modelOf(BOARD)).toBeUndefined();
});

test("a coordinator can open the board, but other apps and a later resident cannot use its commands", async () => {
  let coordinator = true;
  const running = await boot(
    {
      ...profile,
      layers: [
        { source: "test", patches: [{ op: "insert", row: { id: "standing", name: "standing" } }, ...(profile.layers[0]?.patches ?? [])] },
      ],
    },
    [],
    {
      modules: {
        ...MODULES,
        standing: async () => ({
          apply(ctx: Context) {
            ctx.provide("city", { now: () => ({ loaded: true, did: CITY, me: PUBLISHER, roles: coordinator ? ["coordinator"] : [] }) });
          },
        }),
        "@pol-market/board": async () => ({
          name: "board",
          apply(ctx: Context) {
            ctx.provide("model.board", { sources: {} });
          },
        }),
      },
    },
  );
  stop = running.dispose;
  const apps = running.ctx.get("apps") as AppsService;
  const id = appId("pol", "board");
  await apps.install({ ...pinboard(), name: "board", id, for: ["coordinator"] }, CITY, {}, true);
  await running.loader.await();
  expect(apps.list().some((row) => row.id === id)).toBe(true);
  expect(await apps.activateTarget("board", { city: CITY })).toMatchObject({ id });
  expect(apps.resolveCommandApp("board").kind).toBe("ok");
  expect(apps.modelOf(id)).toBeDefined();
  expect(await running.ctx.commandBus.describeApp("board")).toBeUndefined();
  coordinator = false;
  running.ctx.emit("city/changed");
  expect(apps.installed(id)).toBeUndefined();
  expect(apps.modelOf(id)).toBeUndefined();
  expect(await apps.activateTarget("board", { city: CITY })).toBeUndefined();
});
