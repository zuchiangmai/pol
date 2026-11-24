// The roster following its publishers (apps.ts, zumind 0108): a newer version
// is taken when what the person agreed to covers what it asks for; otherwise
// the installed one goes on running and the newer one waits, its status saying
// what more it asks for, until the person agrees. A city default takes what
// the new version asks for. Booted through the loader with the device's
// module table.

import { type App, audit, boot, type Profile } from "@pol/boot";
import { appId, type Listing } from "@pol/contract/market";
import { deviceModules } from "@pol/device";
import type { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import { type AppsService, type Choice, inOrder, keepOrder } from "../src/index.ts";

const MODULES = {
  ...deviceModules,
  "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
  "@pol/views": async () => (await import("@pol/views")).ViewService,
};

const PUBLISHER = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ID = appId(PUBLISHER, "aide");

const profile: Profile = {
  name: "test-device",
  kind: "device",
  layers: [{ source: "test", patches: [{ op: "insert", row: { id: "apps", name: "@pol/apps" } }] }],
};

/** One version of the app: its code says which version it is, so each version has its own CID. */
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
  /** How often the person chose on this device (apps/chosen), and how often apps were left waiting for their listings (apps/carried). */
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

test("a version that asks for no more is taken, keeping what was agreed to", async () => {
  const { apps, intercept } = await device();
  await apps.install(version("0.1.1", DATA, ["llm"]), CITY, DATA);
  await apps.follow([version("0.1.2", { data: { read: ["aide/thread"] } }, ["llm"])]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.2", listing: "cid-0.1.2", grants: DATA, waiting: undefined, error: undefined });
  expect(intercept()).toEqual(DATA);
});

test("a version that asks for more waits: the installed one runs untouched, and its status says only what is new", async () => {
  const { apps, intercept, changed } = await device();
  await apps.install(version("0.1.1", {}, ["llm"]), CITY, {});
  const before = changed();
  await apps.follow([version("0.1.2", { keys: { types: ["aide/share"] }, ...DATA }, ["llm", "stt"])]);
  const status = apps.installed(ID);
  expect(status).toMatchObject({ version: "0.1.1", listing: "cid-0.1.1", grants: {}, error: undefined });
  expect(status?.waiting).toEqual({
    version: "0.1.2",
    listing: "cid-0.1.2",
    grants: { keys: { types: ["aide/share"] }, ...DATA },
    services: ["stt"],
  });
  expect(intercept()).toEqual({});
  expect(changed()).toBe(before + 1);

  // Reading the market again changes nothing and says nothing.
  await apps.follow([version("0.1.2", { keys: { types: ["aide/share"] }, ...DATA }, ["llm", "stt"])]);
  expect(changed()).toBe(before + 1);

  // The person agrees on the workshop's page: the new version runs with what it asks for.
  await apps.update(ID);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.2", waiting: undefined, services: ["llm", "stt"], error: undefined });
  expect(intercept()).toEqual({ keys: { types: ["aide/share"] }, ...DATA });
});

test("the newest version replaces the one that waits; one that asks for no more again is taken", async () => {
  const { apps } = await device();
  await apps.install(version("0.1.1", DATA), CITY, DATA);
  await apps.follow([version("0.1.2", { ...DATA, files: { write: ["image/*"] } })]);
  expect(apps.installed(ID)?.waiting?.version).toBe("0.1.2");
  await apps.follow([version("0.1.3", { ...DATA, files: { write: ["image/png", "audio/ogg"] } })]);
  expect(apps.installed(ID)?.waiting).toMatchObject({ version: "0.1.3", grants: { files: { write: ["image/png", "audio/ogg"] } } });
  await apps.follow([version("0.1.4", DATA)]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.4", waiting: undefined });
});

test("an app installed before the services agreed to were kept is not stopped for its services", async () => {
  const { apps } = await device();
  await apps.install(version("0.1.1"), CITY, {});
  // As a roster written by the earlier version reads: no services.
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
  const OTHER = "other-app-id";
  const other: Listing = { ...version("1.0.0"), id: OTHER, name: "live", title: "现场", cid: "cid-live" };
  // The city's default came before the person's identity did.
  await apps.applyDefaults(CITY, [other], new Set([OTHER]));
  expect(apps.installed(OTHER)).toMatchObject({ byDefault: true });

  // In V0.2 they had installed 助手 themselves and taken 现场 off.
  await apps.carry([ID], [OTHER]);
  expect(apps.installed(OTHER)).toBeUndefined();
  expect(apps.installed(ID)).toBeUndefined();

  // The workshop reads its listings again: 助手 is installed as theirs, with what it asks for; 现场 does not come back.
  await apps.applyDefaults(CITY, [version("0.1.1", DATA), other], new Set([OTHER]));
  expect(apps.installed(ID)).toMatchObject({ byDefault: false, grants: DATA });
  expect(apps.installed(OTHER)).toBeUndefined();

  // Carried once: taken off afterwards, it is the person's choice and stays off.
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
  // The desktop hears of it and draws its tiles again.
  expect(changed()).toBeGreaterThan(before);
});

test("whom an app is for follows its newest listing even while that version waits for the person", async () => {
  const { apps } = await device();
  await apps.install(version("0.1.1", DATA), CITY, DATA);
  // The newer version asks for more: it waits, and the installed one runs; its tile goes by what the newest listing says.
  const more = { data: { read: ["aide/thread", "aide/note"], write: ["aide/thread"] } };
  await apps.follow([{ ...version("0.1.2", more), for: ["coordinator"], desk: false }]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.1", for: ["coordinator"], desk: false });
  expect(apps.installed(ID)?.waiting?.version).toBe("0.1.2");
});

test("an app built for an older pol does not run and says why, instead of waiting for a service that never comes", async () => {
  const { apps } = await device();
  const old = { ...version("0.1.0"), code: `(require) => ({ inject: ["slots"], apply(ctx) { ctx.slots.show("aide", {}); } })` };
  await apps.install(old, CITY, {});
  const status = apps.installed(ID);
  expect(status?.error).toBe(
    "aide was built for an older pol: it asks for slots, which pol calls views now; its publisher has to build it again",
  );
  // Its publisher builds it again: the new version runs, and the line goes.
  await apps.follow([version("0.1.1")]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.1", error: undefined });
});

// What the person chose follows them to their other devices (zumind 0163): the roster keeps each choice with when
// it was made, and takes what was chosen elsewhere.

test("what the person does is kept as their choice, with when; what the city does is not", async () => {
  const { apps, chosen } = await device();
  const OTHER = "other-app-id";
  const other: Listing = { ...version("1.0.0"), id: OTHER, name: "live", title: "现场", cid: "cid-live" };
  // A default the person never touched is no choice: each device works it out.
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

  // The city takes the default down: it stops here, and that is not the person's choice.
  await apps.setEnabled(OTHER, false, false);
  expect(apps.installed(OTHER)).toMatchObject({ enabled: false });
  expect(apps.choices()[OTHER]).toBeUndefined();
  expect(chosen()).toBe(2);

  // Following the publisher is not a choice either: the choice still names what was agreed to.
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
  // Installed elsewhere: it waits for its listing, and comes with what they agreed to there.
  await apps.adopt({ [ID]: { at: T, on: true, enabled: true, city: CITY, listing: "cid-0.1.1", grants: DATA, services: ["llm"] } });
  expect(apps.installed(ID)).toBeUndefined();
  expect(carried()).toBe(1);
  await apps.applyDefaults(CITY, [version("0.1.1", { ...DATA, files: { read: true } }, ["llm"])], new Set());
  expect(apps.installed(ID)).toMatchObject({ byDefault: false, enabled: true, grants: DATA, listing: "cid-0.1.1" });
  expect(intercept()).toEqual(DATA);

  // An older choice changes nothing.
  await apps.adopt({ [ID]: { at: T - 1, on: false } });
  expect(apps.installed(ID)).toBeDefined();

  // Turned off elsewhere: off here. Agreed to more elsewhere: agreed here, and the newer version is taken.
  await apps.adopt({ [ID]: { at: T + 1, on: true, enabled: false, city: CITY, listing: "cid-0.1.1", grants: DATA, services: ["llm"] } });
  expect(apps.installed(ID)).toMatchObject({ enabled: false });
  const MORE = { ...DATA, files: { read: true } };
  await apps.follow([version("0.1.2", MORE, ["llm"])]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.1", waiting: { version: "0.1.2" } });
  await apps.adopt({ [ID]: { at: T + 2, on: true, enabled: true, city: CITY, listing: "cid-0.1.2", grants: MORE, services: ["llm"] } });
  expect(apps.installed(ID)).toMatchObject({ enabled: true, grants: MORE });
  await apps.follow([version("0.1.2", MORE, ["llm"])]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.2", waiting: undefined });

  // Taken off elsewhere: taken off here, and it does not come back as a default.
  await apps.adopt({ [ID]: { at: T + 3, on: false } });
  expect(apps.installed(ID)).toBeUndefined();
  await apps.applyDefaults(CITY, [version("0.1.2", MORE, ["llm"])], new Set([ID]));
  expect(apps.installed(ID)).toBeUndefined();

  // None of it was chosen on this device.
  expect(chosen()).toBe(0);
  expect(apps.choices()[ID]).toEqual({ at: T + 3, on: false });
});

test("a newer version that asks for more than they agreed to anywhere is not installed here", async () => {
  const { apps } = await device();
  const T = 1794528000000;
  await apps.adopt({ [ID]: { at: T, on: true, enabled: true, city: CITY, listing: "cid-0.1.1", grants: {}, services: [] } });
  await apps.applyDefaults(CITY, [version("0.1.2", DATA)], new Set());
  expect(apps.installed(ID)).toBeUndefined();
  // A newer version that asks for no more is taken with what was agreed to.
  await apps.applyDefaults(CITY, [version("0.1.3", {})], new Set());
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.3", grants: {} });
});

test("what was carried from V0.2 is the person's choice too, and goes to their other devices", async () => {
  const { apps, chosen } = await device();
  const OTHER = "other-app-id";
  await apps.carry([ID], [OTHER]);
  expect(apps.choices()[ID]).toMatchObject({ on: true });
  expect(apps.choices()[ID]?.listing).toBeUndefined();
  expect(apps.choices()[OTHER]).toMatchObject({ on: false });
  expect(chosen()).toBe(1);
  // Another device takes it as it was carried: with what the listing asks for, as a default does.
  const { apps: laptop } = await device();
  await laptop.adopt(apps.choices());
  await laptop.applyDefaults(CITY, [version("0.1.1", DATA)], new Set([OTHER]));
  expect(laptop.installed(ID)).toMatchObject({ byDefault: false, grants: DATA });
});

// An app pol published and its interface plugin (apps.ts): the roster adds the interface's row beside the app's,
// waiting for the app's model; the interface's code is loaded only for an app installed here.
const BOARD = appId("pol", "board");

function board(publisher = "pol"): Listing {
  return {
    ...version("0.1.0"),
    id: appId(publisher, "board"),
    cid: `cid-board-${publisher}`,
    publisher,
    name: "board",
    code: `(require) => ({ name: "board", inject: ["views"], apply(ctx) { ctx.views.show("board", { sources: {} }); } })`,
  };
}

async function withInterface(): Promise<{ apps: AppsService; running: App; seen: { loads: number; up: number; down: number } }> {
  const seen = { loads: 0, up: 0, down: 0 };
  const client = {
    inject: ["model.board"],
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
      "@pol-market/board/client": async () => {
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

  await apps.install(board(), CITY, {});
  await running.loader.await();
  // (The loader asks the module table again when the row's inject is met, vendor/cordis-loader entry.ts: the page's
  // table answers both from one import.)
  expect(seen.loads).toBeGreaterThan(0);
  expect(seen).toMatchObject({ up: 1, down: 0 });
  expect(running.loader.store[`app-${BOARD}-ui`]?.options).toMatchObject({ name: "@pol-market/board/client", inject: ["model.board"] });
  // The workshop's 已装 lists what came with pol: an app's interface is the app's, not one of them.
  expect(apps.shipped().map((row) => row.name)).not.toContain("@pol-market/board/client");
  // The start's check does not count a row that waits for an app's model.
  expect(await audit(running.loader, [])).toEqual([]);

  // The app's own row goes: its model goes with it, and its interface stops by itself.
  await running.loader.remove(`app-${BOARD}`);
  await running.loader.await();
  expect(seen.down).toBe(1);
  expect(await audit(running.loader, [])).toEqual([]);

  await apps.uninstall(BOARD);
  expect(running.loader.store[`app-${BOARD}-ui`]).toBeUndefined();
});

test("an app another publisher put in the workshop gets no interface of pol's, nor does a tree without the interface's code", async () => {
  const { apps, running, seen } = await withInterface();
  await apps.install(board(PUBLISHER), CITY, {});
  await running.loader.await();
  expect(seen.loads).toBe(0);
  expect(running.loader.store[`app-${appId(PUBLISHER, "board")}-ui`]).toBeUndefined();
  await stop?.();

  const { apps: plain } = await device();
  await plain.install(board(), CITY, {});
  expect(plain.installed(BOARD)?.error).toBeUndefined();
  expect(Object.keys((plain as unknown as { loader: { store: object } }).loader.store)).not.toContain(`app-${BOARD}-ui`);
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

    // Account A installs extraApp and removes defaultApp.
    const a = await startWith("pol.apps:did:zu:lin");
    await a.apps.applyDefaults(CITY, [defaultApp, extraApp], new Set([ID]));
    await a.apps.install(extraApp, CITY, {});
    await a.apps.uninstall(ID);
    expect(a.apps.list().map((x) => x.id)).toEqual([extraId]);
    await a.dispose();

    // Signed-out visitor (`key: ""`) sees only the city default, never Account A's apps, and leaves nothing in localStorage.
    const visitor = await startWith("");
    await visitor.apps.applyDefaults(CITY, [defaultApp, extraApp], new Set([ID]));
    expect(visitor.apps.list().map((x) => x.id)).toEqual([ID]);
    expect(store.has("")).toBe(false);
    await visitor.dispose();

    // Account B sees its own clean default view, while Account A still keeps its own installed app.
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

// The desktop's tiles stand in the roster's order (zumind 0172): what the device does while it syncs keeps their places
// and is heard once; how the person arranged them follows them to their other devices.

/** Another app of the same publisher, its own ID and listing. */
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

  // The first one's publisher puts out a version that asks for no more: it is taken, and its tile does not move.
  await apps.follow([app("a", "1.0.1")]);
  expect(apps.installed(a.id)?.version).toBe("1.0.1");
  expect(ids()).toEqual([a.id, b.id, c.id]);

  await apps.install(app("b", "1.0.2"), CITY, {});
  expect(ids()).toEqual([a.id, b.id, c.id]);

  const d = app("d");
  await apps.install(d, CITY, {});
  expect(ids()).toEqual([a.id, b.id, c.id, d.id]);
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

  // What the person does here is heard at once.
  await apps.setEnabled(listings[0]?.id as string, false);
  expect(changed()).toBe(next + 2);
});

test("a choice made here keeps the desktop's order as the person's; one made elsewhere puts the tiles in its order", async () => {
  const { apps, chosen } = await device();
  const [a, b, c, d] = [app("a"), app("b"), app("c"), app("d")];
  await apps.applyDefaults(CITY, [a, b, c], new Set([a.id, b.id, c.id]));
  // Defaults the person never touched are no choice: nothing is arranged.
  expect(apps.arrangement()).toBeUndefined();

  await apps.install(d, CITY, {});
  const kept = apps.arrangement();
  expect(kept?.order).toEqual([a.id, b.id, c.id, d.id]);
  expect(kept?.at).toBe(apps.choices()[d.id]?.at);

  // Arranged on another device, later: the tiles here stand in that order. One it names that is not here yet keeps
  // its place, and takes it when it comes.
  const e = app("e");
  const T = (kept?.at ?? 0) + 10;
  await apps.adopt({}, { at: T, order: [c.id, e.id, a.id, d.id, b.id] });
  const ids = (): string[] => apps.list().map((x) => x.id);
  expect(ids()).toEqual([c.id, a.id, d.id, b.id]);
  await apps.install(e, CITY, {});
  expect(ids()).toEqual([c.id, e.id, a.id, d.id, b.id]);
  // An older arrangement changes nothing.
  await apps.adopt({}, { at: T - 5, order: [b.id, a.id] });
  expect(ids()).toEqual([c.id, e.id, a.id, d.id, b.id]);

  // Arranged here: the person's choice, said to their other devices.
  const said = chosen();
  apps.arrange([b.id, a.id]);
  expect(ids()).toEqual([b.id, a.id, c.id, e.id, d.id]);
  expect(apps.arrangement()?.order).toEqual([b.id, a.id, c.id, e.id, d.id]);
  expect(chosen()).toBe(said + 1);

  // Taken off: it leaves the arrangement.
  await apps.uninstall(c.id);
  expect(apps.arrangement()?.order).toEqual([b.id, a.id, e.id, d.id]);
});

test("the order kept after a choice keeps the places of apps chosen elsewhere that are not here yet", () => {
  expect(keepOrder(["a", "b", "c"], [], () => false)).toEqual(["a", "b", "c"]);
  expect(keepOrder(["a", "c"], ["x", "a", "b", "y", "c", "z"], (id) => id === "b")).toEqual(["x", "a", "y", "c", "z"]);
  expect(keepOrder(["c", "a"], ["a", "x", "c"], () => false)).toEqual(["c", "a", "x"]);
  expect(inOrder([{ id: "a" }, { id: "b" }, { id: "c" }], ["c", "q"]).map((x) => x.id)).toEqual(["c", "a", "b"]);
});
