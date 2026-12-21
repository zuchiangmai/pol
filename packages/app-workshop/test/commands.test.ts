import { checkCommandSchemas, checkCommandsOffline } from "@pol/app-kit/testing";
import type { AppStatus } from "@pol/apps";
import { appId, LISTING_TYPE, type Listing, listingBody } from "@pol/contract/market";
import { KeyService, ProjectionService, RecordClient } from "@pol/device";
import { bodyCid, fromHex, ROLE_TYPE, recordCid, secretKeySigner, signRecord } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { workshopCommands } from "../src/commands.ts";
import * as workshop from "../src/index.ts";
import type { WorkshopModel } from "../src/model.ts";
import * as data from "./screens/data.ts";

const CITY = data.CITY;
const contexts: Context[] = [];

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose();
});

async function setup(shippedListings: readonly Listing[] = [data.NOTES]) {
  const ctx = new Context();
  contexts.push(ctx);
  await ctx.use(KeyService);
  await ctx.use(RecordClient, { directory: "http://directory.test", dev: false, keep: "memory", name: "test" });
  await ctx.use(ProjectionService);

  const installedApps = new Map<string, AppStatus>();
  const download = vi.fn(async (_id: string) => {});

  ctx.provide("apps");
  const removed = new Set<string>();
  ctx.set("apps", {
    list: () => [...installedApps.values()],
    download,
    choices: () => Object.fromEntries([...removed].map((id) => [id, { on: false }])),
    shipped: () => [],
    catalog: () => ({ listings: shippedListings, defaults: new Set<string>(), catalogued: new Set<string>(), optional: new Map() }),
    retire: () => {},
    follow: async () => {},
    applyDefaults: async () => {},
    installed: (id: string) => installedApps.get(id),
    install: async (l: Listing, city: string, grants: Readonly<Record<string, unknown>>, byDefault = false) => {
      removed.delete(l.id);
      installedApps.set(l.id, {
        id: l.id,
        name: l.name,
        title: l.title,
        version: l.version,
        publisher: l.publisher,
        city,
        icon: l.icon,
        color: l.color,
        byDefault,
        enabled: true,
        grants,
        services: l.services,
        code: l.code,
        error: undefined,
        waiting: undefined,
        client: false,
        listing: l.cid,
      });
      ctx.emit("apps/changed");
    },
    uninstall: async (id: string) => {
      installedApps.delete(id);
      removed.add(id);
      ctx.emit("apps/changed");
    },
    setEnabled: async (id: string, on: boolean) => {
      const prev = installedApps.get(id);
      if (prev) installedApps.set(id, { ...prev, enabled: on });
      ctx.emit("apps/changed");
    },
    update: async () => {},
  } as never);

  ctx.provide("services");
  ctx.set("services", {
    list: () => [{ name: "ai", active: { version: "1" } }],
  } as never);

  await ctx.use(workshop, { city: CITY, label: "ZuChiangMai" });
  const model = ctx.get("model.workshop") as WorkshopModel;
  await model.open();
  return { ctx, model, installedApps, download };
}

test("workshop commands pass checkCommandSchemas and checkCommandsOffline with a dead host", async () => {
  const { model } = await setup();
  expect(checkCommandSchemas("workshop", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("workshop", model.commands)).toEqual([]);
});

test("workshop commands support list, search, short-name install/disable/enable/remove, and structured not_found errors", async () => {
  const { model } = await setup();

  const listed = await model.commands.list.run({ search: "notes" });
  expect(listed.ok).toBe(true);
  if (listed.ok) {
    expect(listed.data.apps.map((a) => a.name)).toEqual(["notes"]);
    expect(listed.data.apps[0]?.installed).toBe(false);
  }

  const inst = await model.commands.install.run({ app: "notes" });
  expect(inst).toEqual({ ok: true, data: { id: data.NOTES.id, name: "notes", installed: true } });

  const dev = await model.commands.installed.run({});
  expect(dev.ok).toBe(true);
  if (dev.ok) {
    expect(dev.data.apps.map((a) => ({ name: a.name, enabled: a.enabled }))).toEqual([{ name: "notes", enabled: true }]);
    expect(dev.data.services).toEqual(["ai"]);
  }

  const disabled = await model.commands.disable.run({ app: "notes" });
  expect(disabled).toEqual({ ok: true, data: { id: data.NOTES.id, enabled: false } });

  const enabledOnly = await model.commands.installed.run({ enabledOnly: true });
  expect(enabledOnly.ok).toBe(true);
  if (enabledOnly.ok) expect(enabledOnly.data.apps).toEqual([]);

  const enabled = await model.commands.enable.run({ app: "notes" });
  expect(enabled).toEqual({ ok: true, data: { id: data.NOTES.id, enabled: true } });

  const missingInstall = await model.commands.install.run({ app: "does-not-exist" });
  expect(missingInstall.ok).toBe(false);
  if (!missingInstall.ok) {
    expect(missingInstall.error.code).toBe("not_found");
    expect(missingInstall.error.nextStep).toBeTruthy();
  }

  expect(model.commands.remove.confirm).toBe(true);
  expect(model.commands.setDown.confirm).toBe(true);
  const removed = await model.commands.remove.run({ app: "notes" });
  expect(removed).toEqual({ ok: true, data: { id: data.NOTES.id, removed: true } });

  const afterRemove = await model.commands.installed.run({});
  expect(afterRemove.ok).toBe(true);
  if (afterRemove.ok) expect(afterRemove.data.apps).toEqual([]);
});

test("cold headless workshop commands hydrate local listings with a dead host and return not_found when zero apps are installed", async () => {
  const citySigner = secretKeySigner(fromHex("11".repeat(32)));
  const aliceSigner = secretKeySigner(fromHex("22".repeat(32)));
  const alice = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
  const ctx = new Context();
  contexts.push(ctx);
  ctx.on("store/is-key", async (by, pub) => {
    if (by === CITY) return pub === citySigner.pub;
    if (by === alice) return pub === aliceSigner.pub;
    return false;
  });
  await ctx.use(KeyService);
  ctx.keys.load({ did: alice, signer: aliceSigner });
  await ctx.use(RecordClient, { directory: "http://directory.test", dev: false, keep: "memory", name: "test" });

  const t0 = Date.now() - 10_000;
  const joinBody = { who: alice, kind: "resident", ok: true };
  const joinHeader = await signRecord({ by: alice, to: CITY, type: ROLE_TYPE, key: "r0", at: t0, body: bodyCid(joinBody) }, aliceSigner);
  await ctx.store.accept(joinHeader, joinBody);
  const admitHeader = await signRecord(
    { by: CITY, to: CITY, type: ROLE_TYPE, key: "r1", at: t0 + 1, prev: [recordCid(joinHeader)], body: bodyCid(joinBody) },
    citySigner,
  );
  await ctx.store.accept(admitHeader, joinBody);
  const appBody = listingBody({
    name: "notes",
    title: "Notes",
    summary: "Quick notes",
    version: "1.0.0",
    notes: "",
    code: data.NOTES.code,
    grants: {},
    services: [],
    category: "工具",
    icon: "a-sheet",
    color: "blue",
  });
  const listHeader = await signRecord(
    { by: alice, to: CITY, type: LISTING_TYPE, key: "notes", at: t0 + 2, body: bodyCid(appBody) },
    aliceSigner,
  );
  await ctx.store.accept(listHeader, appBody);
  ctx.store.want = () => new Promise<void>(() => {});

  await ctx.use(ProjectionService);
  ctx.provide("link");
  ctx.set("link", { state: "down", origin: "https://dead.test" } as never);
  ctx.provide("apps");
  ctx.set("apps", {
    list: () => [],
    shipped: () => [],
    catalog: () => ({ listings: [], defaults: new Set<string>(), catalogued: new Set<string>(), optional: new Map() }),
    retire: () => {},
    follow: async () => {},
    applyDefaults: async () => {},
    installed: () => undefined,
    install: async () => {},
    uninstall: async () => {},
    setEnabled: async () => {},
    update: async () => {},
  } as never);
  ctx.provide("services");
  ctx.set("services", { list: () => [] } as never);

  await ctx.use(workshop, { city: CITY, label: "ZuChiangMai" });
  const model = ctx.get("model.workshop") as WorkshopModel;

  const listed = await model.commands.list.run({});
  expect(listed.ok).toBe(true);
  if (listed.ok) {
    expect(listed.data.read).toBe(true);
    expect(listed.data.apps.map((a) => a.name)).toEqual(["notes"]);
  }

  for (const name of ["disable", "enable", "remove", "update"] as const) {
    const res = await model.commands[name].run({ app: "nonexistent" });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("not_found");
      expect(res.error.nextStep).toBeTruthy();
    }
  }
});

test("workshop commands declare ret schemas, enforce runtime ret validation, and paginate list and installed", async () => {
  const { model } = await setup();
  for (const spec of Object.values(model.commands)) {
    expect(spec.ret?.type).toBe("map");
  }

  const mkListing = (id: string, name: string): Listing => ({
    ...data.NOTES,
    id,
    name,
    title: name.toUpperCase(),
  });
  const mkInstalled = (id: string, name: string): AppStatus => ({
    id,
    name,
    title: name.toUpperCase(),
    version: "1.0.0",
    publisher: "pol",
    city: CITY,
    icon: "a-sheet",
    color: "blue",
    byDefault: false,
    enabled: true,
    grants: {},
    services: [],
    code: data.NOTES.code,
    error: undefined,
    waiting: undefined,
    client: false,
    listing: data.NOTES.cid,
  });

  const cmds = workshopCommands({
    cities: () => model.sources.cities.getSnapshot(),
    market: () => ({
      ...model.sources.market.getSnapshot(),
      city: CITY,
      read: true,
      listings: [mkListing("id-a", "alpha"), mkListing("id-b", "beta"), mkListing("id-c", "gamma")],
      down: [],
      defaults: new Set(),
      desk: new Set(),
    }),
    device: () => ({
      ...model.sources.device.getSnapshot(),
      apps: [mkInstalled("id-a", "alpha"), mkInstalled("id-b", "beta"), mkInstalled("id-c", "gamma")],
      services: new Set(["ai", "stt"]),
    }),
    open: async () => {},
    visit: async () => {},
    install: async () => undefined,
    uninstall: async () => undefined,
    setEnabled: async () => undefined,
    update: async () => undefined,
    setDefault: async () => {},
    setDesk: async () => {},
    setDown: async () => {},
  });

  const l1 = await cmds.list.run({ limit: 2 });
  expect(l1.ok).toBe(true);
  if (!l1.ok) return;
  expect(l1.data.apps.map((a) => a.id)).toEqual(["id-a", "id-b"]);
  expect(l1.data.nextCursor).toBe("id-b");

  const l2 = await cmds.list.run({ limit: 2, cursor: l1.data.nextCursor ?? "" });
  expect(l2.ok).toBe(true);
  if (!l2.ok) return;
  expect(l2.data.apps.map((a) => a.id)).toEqual(["id-c"]);
  expect(l2.data.nextCursor).toBeUndefined();

  const i1 = await cmds.installed.run({ limit: 2 });
  expect(i1.ok).toBe(true);
  if (!i1.ok) return;
  expect(i1.data.apps.map((a) => a.id)).toEqual(["id-a", "id-b"]);
  expect(i1.data.services).toEqual(["ai", "stt"]);
  expect(i1.data.nextCursor).toBe("2");

  const i2 = await cmds.installed.run({ limit: 2, cursor: i1.data.nextCursor ?? "" });
  expect(i2.ok).toBe(true);
  if (!i2.ok) return;
  expect(i2.data.apps.map((a) => a.id)).toEqual(["id-c"]);
  expect(i2.data.services).toEqual([]);
  expect(i2.data.nextCursor).toBeUndefined();

  const broken: ReturnType<typeof workshopCommands> = Reflect.apply(workshopCommands, undefined, [
    {
      market: () => ({ read: true }),
      visit: async () => {},
      device: () => JSON.parse('{"apps":[{"id":123}],"services":[]}'),
    },
  ]);
  const rejected = await broken.installed.run({});
  expect(rejected.ok).toBe(false);
  if (!rejected.ok) expect(rejected.error.code).toBe("invalid");
});

test("install waits for an in-flight market read and returns not_found instead of succeeding silently when missing", async () => {
  const { model } = await setup();
  let marketRead = false;
  let marketLoading = true;
  let listings: readonly Listing[] = [];
  let opened = 0;
  let installArg: string | undefined;

  const cmds = workshopCommands({
    cities: () => model.sources.cities.getSnapshot(),
    market: () => ({
      ...model.sources.market.getSnapshot(),
      read: marketRead,
      loading: marketLoading,
      listings,
    }),
    device: () => model.sources.device.getSnapshot(),
    open: async () => {
      opened += 1;
      marketRead = true;
      marketLoading = false;
      listings = [data.NOTES];
    },
    visit: async () => {},
    install: async (id) => {
      installArg = id;
      return undefined;
    },
    uninstall: async () => undefined,
    setEnabled: async () => undefined,
    update: async () => undefined,
    setDefault: async () => {},
    setDesk: async () => {},
    setDown: async () => {},
  });

  const installed = await cmds.install.run({ app: data.NOTES.id });
  expect(opened).toBe(1);
  expect(installArg).toBe(data.NOTES.id);
  expect(installed).toEqual({ ok: true, data: { id: data.NOTES.id, name: "notes", installed: true } });

  const missing = await cmds.install.run({ app: "missing-app" });
  expect(missing.ok).toBe(false);
  if (!missing.ok) {
    expect(missing.error.code).toBe("not_found");
  }
});

test("signed-out Workshop hides the city board and refuses its direct link", async () => {
  const { model } = await setup([{ ...data.NOTES, id: appId("pol", "board"), name: "board", publisher: "pol", for: ["coordinator"] }]);
  const apps = await model.commands.list.run({});
  expect(apps.ok && apps.data.apps.some((item) => item.name === "board")).toBe(false);
  expect(await model.openForLink({ name: "board" })).toEqual({ status: "missing" });
  expect(await model.openForLink({ id: appId("pol", "board") })).toEqual({ status: "missing" });
  expect((await model.commands.install.run({ app: "board" })).ok).toBe(false);
});

test("a deep link cannot undo the user's explicit uninstall", async () => {
  const { model, ctx, installedApps } = await setup();
  await model.commands.install.run({ app: "notes" });
  await ctx.apps.uninstall(data.NOTES.id);
  expect((await model.openForLink({ name: "notes" })).status).toEqual("confirm");
  expect(installedApps.size).toBe(0);
});

test("files-only installs require an existing device app and never enable it", async () => {
  const { ctx, model, installedApps, download } = await setup([data.EVENTS]);
  const input = { app: "events", filesOnly: true };
  expect((await model.commands.install.run(input)).ok).toBe(false);
  expect(installedApps.size).toBe(0);
  const entry = data.APPS.find((a) => a.id === data.EVENTS.id);
  if (!entry) throw new Error("Expected Events");
  const disabled = { ...entry, enabled: false, downloadable: true };
  installedApps.set(entry.id, disabled);
  ctx.emit("apps/changed");
  expect((await model.commands.install.run(input)).ok).toBe(true);
  expect(download).toHaveBeenCalledWith(entry.id);
  expect(installedApps.get(entry.id)).toBe(disabled);
  download.mockRejectedValueOnce(new Error("Offline"));
  expect((await model.commands.install.run(input)).ok).toBe(false);
  expect(installedApps.get(entry.id)).toBe(disabled);
});
