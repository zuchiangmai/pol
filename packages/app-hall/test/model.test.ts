// 设置's model on a device with no host: what the device keeps, counted, and
// counted again as records change, reading this device alone; the person's
// newest signed records, named by the app that signs each; the person's
// space, asked for only when 数据 asks; reading again from the city's host,
// which says so when there is none; and the page's cities, with their dot,
// leaving one and taking one off the list.

import { KeyService, ProjectionService, RecordClient } from "@pol/device";
import PodService, { parsePodArchive } from "@pol/pod";
import { bodyCid, fromHex, type RecordInput, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as hall from "../src/index.ts";
import type { Hall, HallModel } from "../src/model.ts";

// RFC 8032 test keys: public, never for real data.
const alice = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const bob = secretKeySigner(fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"));
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bobbobbobbobbobbobbobbob";
const T = 1794528000000;

const devices: Context[] = [];
afterEach(async () => {
  for (const device of devices.splice(0)) await device.fiber.dispose();
});

async function device(): Promise<{ ctx: Context; store: RecordClient; model: HallModel }> {
  const ctx = new Context();
  devices.push(ctx);
  ctx.on("store/is-key", async (by, pub) => (by === ALICE ? pub === alice.pub : pub === bob.pub));
  await ctx.plugin(KeyService, { sensitive: [] });
  ctx.keys.load({ did: ALICE, signer: alice });
  await ctx.plugin(RecordClient, { directory: "http://directory.test", dev: false, keep: "memory", name: "test" });
  await ctx.plugin(ProjectionService);
  await ctx.plugin(hall);
  const model = ctx.get("model.hall");
  if (!model) throw new Error("no model.hall");
  return { ctx, store: ctx.store, model };
}

async function keep(store: RecordClient, signer: typeof alice, input: Omit<RecordInput, "body">, body: ValueMap): Promise<string> {
  const header = await signRecord({ ...input, body: bodyCid(body) }, signer);
  await store.accept(header, body);
  return recordCid(header).toString();
}

const now = (model: HallModel): Hall => model.sources.hall.getSnapshot();

test("数据 counts the records this device holds and the person's own, and again as records change", async () => {
  const { store, model } = await device();
  await keep(store, alice, { by: ALICE, type: "note/text", key: "a", at: T }, { text: "一" });
  await keep(store, bob, { by: BOB, type: "note/text", key: "b", at: T + 1 }, { text: "二" });
  await vi.waitFor(() => expect(now(model).data.records).toBe(2));
  expect(now(model).settled).toBe(true);
  expect(now(model).data).toEqual({ records: 2, mine: 1, pending: 0, refused: 0 });
  expect(now(model).files).toEqual({ kept: 0, pending: 0 });
});

test("数据 is not known until the records are counted once: the page says nothing rather than 0 条", async () => {
  const ctx = new Context();
  devices.push(ctx);
  let open = (): void => {};
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  // A store that is slow to answer, as one with thousands of records is on a cold start.
  ctx.provide("store");
  ctx.set("store", {
    query: async () => {
      await gate;
      return [];
    },
    refused: () => [],
    watch: () => () => {},
  } as never);
  await ctx.plugin(hall);
  const model = ctx.get("model.hall") as HallModel;
  expect(now(model).settled).toBe(false);
  expect(now(model).files).toBeUndefined();
  open();
  await vi.waitFor(() => expect(now(model).settled).toBe(true));
  expect(now(model).data.records).toBe(0);
});

test("a part that did not change keeps its reference: a record of someone else changes the counts, not the person's newest", async () => {
  const { store, model } = await device();
  await keep(store, alice, { by: ALICE, type: "note/text", key: "a", at: T }, { text: "一" });
  await vi.waitFor(() => expect(now(model).signed).toHaveLength(1));
  const before = now(model);
  await keep(store, bob, { by: BOB, type: "note/text", key: "b", at: T + 1 }, { text: "二" });
  await vi.waitFor(() => expect(now(model).data.records).toBe(2));
  expect(now(model).signed).toBe(before.signed);
  expect(now(model).cities).toBe(before.cities);
});

test("数据 lists the person's newest signed records, newest first, three of them", async () => {
  const { store, model } = await device();
  await keep(store, alice, { by: ALICE, type: "note/text", key: "a", at: T }, { text: "一" });
  await keep(store, bob, { by: BOB, type: "note/text", key: "b", at: T + 1 }, { text: "二" });
  await keep(store, alice, { by: ALICE, type: "ev/join", key: "c", at: T + 2 }, { text: "三" });
  await vi.waitFor(() => expect(now(model).signed).toHaveLength(2));
  expect(now(model).signed).toEqual([
    { type: "ev/join", at: T + 2 },
    { type: "note/text", at: T },
  ]);
  for (const key of ["d", "e", "f"]) await keep(store, alice, { by: ALICE, type: "note/text", key, at: T + 10 }, { text: key });
  await vi.waitFor(() => expect(now(model).data.mine).toBe(5));
  expect(now(model).signed).toHaveLength(3);
});

test("the space is asked for only when 数据 asks, and is unknown without the city's garden or when it cannot be read", async () => {
  const { ctx, model } = await device();
  await vi.waitFor(() => expect(now(model).settled).toBe(true));
  const mine = vi.fn(async () => ({ used: 88_000, quota: 200_000_000 }));
  // Without the garden, asking says nothing.
  await model.readSpace();
  expect(now(model).space).toBeUndefined();
  ctx.provide("garden");
  ctx.set("garden", { mine } as never);
  expect(mine).not.toHaveBeenCalled();
  await model.readSpace();
  expect(now(model).space).toEqual({ used: 88_000, quota: 200_000_000 });
  mine.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await model.readSpace();
  expect(now(model).space).toBeUndefined();
});

test("最近签过的 names the app on this device that signs each kind; one that signs more of the prefix wins", async () => {
  const { ctx, store, model } = await device();
  ctx.provide("apps");
  ctx.set("apps", {
    list: () => [
      { title: "回声", publisher: "pol", name: "echo", grants: { keys: { types: ["echo/plan", "arc/item"] } } },
      { title: "档案馆", publisher: "pol", name: "archive", grants: { keys: { types: ["arc/item", "arc/file", "arc/hide"] } } },
      // A resident's app: its title is as they wrote it, with no short name to say it by.
      { title: "备忘录", publisher: "did:zu:someone", name: "memo", grants: { keys: { types: ["memo/note"] } } },
    ],
    // The upgrade signs many kinds and has no page: it names none.
    shipped: () => [
      { id: "upgrade", title: "升级", home: undefined, grants: { keys: { types: ["note/text"] } } },
      { id: "app-passport", title: "护照", home: "/passport", grants: { keys: { types: ["city/role"] } } },
    ],
  });
  await keep(store, alice, { by: ALICE, type: "memo/note", key: "a", at: T }, { title: "一" });
  await keep(store, alice, { by: ALICE, type: "arc/item", key: "b", at: T + 1 }, { title: "二" });
  await keep(store, alice, { by: ALICE, type: "city/role", key: "c", at: T + 2 }, { who: ALICE });
  await keep(store, alice, { by: ALICE, type: "note/text", key: "d", at: T + 3 }, { text: "四" });
  await vi.waitFor(() => expect(now(model).data.mine).toBe(4));
  expect(now(model).signed).toEqual([
    { type: "note/text", at: T + 3 },
    { type: "city/role", at: T + 2, app: "护照", appName: "passport" },
    { type: "arc/item", at: T + 1, app: "档案馆", appName: "archive" },
  ]);
  expect(now(model).signed[0]).not.toHaveProperty("app");
});

test("从城的服务器找回 says the host cannot be reached when there is no sync, in source words", async () => {
  const { model } = await device();
  await expect(model.recover()).rejects.toThrow("无法连接到本城，请联网后再试。");
});

test("从城的服务器找回 asks the sync for the person's own records and compares every set, and counts what came", async () => {
  const { ctx, store, model } = await device();
  const asked: unknown[] = [];
  ctx.provide("sync");
  ctx.set("sync", {
    want: async (q: unknown) => {
      asked.push(["want", q]);
    },
    now: async () => {
      asked.push(["now"]);
      await keep(store, alice, { by: ALICE, type: "note/text", key: "c", at: T + 2 }, { text: "回来了" });
    },
  });
  expect(await model.recover()).toEqual({ before: 0, after: 1 });
  // The store asks too, for each query it answers (with no set to read): those are left out here.
  expect(asked.filter((a) => JSON.stringify(a) !== '["want",{"all":true}]')).toEqual([["want", { by: ALICE }], ["now"]]);
});

test("counting again as records change asks the city's host nothing", async () => {
  const { ctx, store, model } = await device();
  const want = vi.fn(async (_q: unknown) => {});
  const sync = vi.fn(async () => {});
  ctx.provide("sync");
  ctx.set("sync", { want, now: sync });
  const mine = vi.fn(async () => undefined);
  ctx.provide("garden");
  ctx.set("garden", { mine } as never);
  await keep(store, alice, { by: ALICE, type: "note/text", key: "a", at: T }, { text: "一" });
  await keep(store, alice, { by: ALICE, type: "note/text", key: "b", at: T + 1 }, { text: "二" });
  await vi.waitFor(() => expect(now(model).data.records).toBe(2));
  expect(sync).not.toHaveBeenCalled();
  expect(mine).not.toHaveBeenCalled();
  expect(want.mock.calls.filter(([q]) => JSON.stringify(q) !== '{"all":true}')).toEqual([]);
});

test("城 lists the page's cities with how much of each this device holds; their dot, taking one off, leaving one", async () => {
  const ctx = new Context();
  devices.push(ctx);
  // A store that holds one record of the person's, written to a city the page keeps.
  ctx.provide("store");
  ctx.set("store", {
    query: async () => [{ header: { by: ALICE, type: "note/text", key: "a", at: T, to: "did:zu:there" }, body: undefined }],
    refused: () => [],
    watch: () => () => {},
  } as never);
  ctx.provide("keys");
  ctx.set("keys", { did: () => ALICE } as never);
  const kept = [
    { did: "did:zu:here", name: "这里", standing: "coordinator", own: true, shown: true, quiet: false },
    { did: "did:zu:there", name: "", handle: "there", standing: "resident", own: false, shown: false, quiet: false },
    { did: "did:zu:visited00", name: "", standing: "visitor", own: false, shown: false, quiet: true },
  ];
  const calls: string[] = [];
  ctx.provide("places");
  ctx.set("places", {
    list: () => kept,
    cityOf: (did: string) =>
      did === "did:zu:there"
        ? { now: () => ({ holders: { coordinator: [ALICE] } }), refresh: async () => void calls.push(`refresh ${did}`) }
        : undefined,
    note: (did: string, said: object) => void calls.push(`note ${did} ${JSON.stringify(said)}`),
    remove: (did: string) => {
      calls.push(`remove ${did}`);
      return did === "did:zu:visited00";
    },
  } as never);
  await ctx.plugin(hall);
  const model = ctx.get("model.hall") as HallModel;
  await vi.waitFor(() => expect(now(model).settled).toBe(true));
  expect(now(model).cities).toEqual([
    { did: "did:zu:here", name: "这里", standing: "coordinator", own: true, shown: true, quiet: false, records: 0, lastCoordinator: false },
    { did: "did:zu:there", name: "there", standing: "resident", own: false, shown: false, quiet: false, records: 1, lastCoordinator: true },
    {
      did: "did:zu:visited00",
      name: "…ited00",
      standing: "visitor",
      own: false,
      shown: false,
      quiet: true,
      records: 0,
      lastCoordinator: false,
    },
  ]);
  // The page's places changed: the list is read again, the records are not counted again.
  const before = now(model);
  kept[2] = { ...(kept[2] as (typeof kept)[number]), quiet: false };
  ctx.emit("places/changed");
  expect(now(model).cities[2]?.quiet).toBe(false);
  expect(now(model).data).toBe(before.data);

  await model.quiet("did:zu:there", true);
  expect(await model.forgetCity("did:zu:visited00")).toBe(true);
  expect(await model.forgetCity("did:zu:here")).toBe(false);
  // Leaving is the passport's to sign; with no passport here it cannot be done.
  await expect(model.leave("did:zu:there")).rejects.toThrow("无法连接到本城");
  const left: string[] = [];
  ctx.provide("passport");
  ctx.set("passport", { leave: async (did: string) => void left.push(did) } as never);
  await model.leave("did:zu:there");
  expect(left).toEqual(["did:zu:there"]);
  expect(calls).toEqual(['note did:zu:there {"quiet":true}', "remove did:zu:visited00", "remove did:zu:here", "refresh did:zu:there"]);
});

test("with no network at all the model comes up and counts what is here; unloaded, it is gone", async () => {
  const ctx = new Context();
  devices.push(ctx);
  ctx.on("store/is-key", async (by, pub) => by === ALICE && pub === alice.pub);
  // Every way out to a host fails, as a browser with no network fails it.
  ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  await ctx.plugin(KeyService, { sensitive: [] });
  ctx.keys.load({ did: ALICE, signer: alice });
  await ctx.plugin(RecordClient, { directory: "http://127.0.0.1:9", dev: false, keep: "memory", name: "offline" });
  await ctx.plugin(ProjectionService);
  const row = ctx.plugin(hall);
  await row;
  await keep(ctx.store, alice, { by: ALICE, type: "note/text", key: "a", at: T }, { text: "一" });
  const model = ctx.get("model.hall") as HallModel;
  await vi.waitFor(() => expect(now(model).data.records).toBe(1));
  await row.dispose();
  expect(ctx.get("model.hall")).toBeUndefined();
});

test("a closed city: how long the person lived there, its export holds its records only, removing it leaves the others; offline", async () => {
  const ctx = new Context();
  devices.push(ctx);
  const SEASIDE = "did:zu:seasideseasideseasidesea";
  const OPEN = "did:zu:openopenopenopenopenopen";
  const CLOSED_AT = T + 90 * 86_400_000;
  const seaside = secretKeySigner(fromHex("c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7"));
  const keys: Record<string, string> = { [ALICE]: alice.pub, [BOB]: bob.pub, [SEASIDE]: seaside.pub };
  ctx.on("store/is-key", async (by, pub) => keys[by] === pub);
  // No network at all: everything here is read from this device.
  ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  await ctx.plugin(KeyService, { sensitive: [] });
  ctx.keys.load({ did: ALICE, signer: alice });
  await ctx.plugin(RecordClient, { directory: "http://127.0.0.1:9", dev: false, keep: "memory", name: "closed" });
  await ctx.plugin(ProjectionService);
  await ctx.plugin(PodService, { anchor: OPEN });
  ctx.provide("places");
  ctx.set("places", {
    list: () => [
      { did: OPEN, name: "开着的", standing: "resident", own: true, shown: true, quiet: false },
      { did: SEASIDE, name: "海边村", standing: "resident", own: false, shown: false, quiet: true, closed: CLOSED_AT },
    ],
    get: (did: string) => (did === SEASIDE ? { did, closed: CLOSED_AT } : { did }),
    cityOf: () => undefined,
  } as never);
  // The person became a resident on T + 10 days and never left: the stay ends on the day it closed.
  ctx.provide("passport");
  ctx.set("passport", { stay: async (did: string) => (did === SEASIDE ? { from: T + 10 * 86_400_000 } : undefined) } as never);
  await ctx.plugin(hall);
  await keep(ctx.store, seaside, { by: SEASIDE, to: SEASIDE, type: "pol/city", key: "card", at: T }, { name: "海边村", closed: CLOSED_AT });
  await keep(ctx.store, alice, { by: ALICE, to: SEASIDE, type: "note/text", key: "a1", at: T + 1 }, { text: "海边" });
  await keep(ctx.store, bob, { by: BOB, to: SEASIDE, type: "note/text", key: "b1", at: T + 2 }, { text: "鲍勃" });
  await keep(ctx.store, alice, { by: ALICE, to: OPEN, type: "note/text", key: "a2", at: T + 3 }, { text: "开着的城" });
  const model = ctx.get("model.hall") as HallModel;
  await vi.waitFor(() => expect(now(model).cities.find((c) => c.did === SEASIDE)?.records).toBe(3));
  expect(now(model).cities.find((c) => c.did === SEASIDE)).toMatchObject({ closed: CLOSED_AT, days: 80 });
  expect(now(model).cities.find((c) => c.did === OPEN)).not.toHaveProperty("closed");

  const chunks = await model.exportCity(SEASIDE);
  const archive = parsePodArchive(new Uint8Array(chunks.flatMap((c) => [...c])));
  expect(archive.records.map((r) => r.header.key).sort()).toEqual(["a1", "b1", "card"]);

  // An open city has no such page: neither is done for it.
  await expect(model.exportCity(OPEN)).rejects.toThrow("只有已关闭的城可以这样做。");
  await expect(model.removeCity(OPEN)).rejects.toThrow("只有已关闭的城可以这样做。");

  expect(await model.removeCity(SEASIDE)).toBe(2);
  expect((await ctx.store.localQuery({ to: SEASIDE })).map((r) => r.header.key)).toEqual(["card"]);
  expect((await ctx.store.localQuery({ to: OPEN })).map((r) => r.header.key)).toEqual(["a2"]);
  await vi.waitFor(() => expect(now(model).cities.find((c) => c.did === SEASIDE)?.records).toBe(1));
});

test("the device's records are not folded for 设置 until something reads it; after that a change folds only its path", async () => {
  const { store, model } = await device();
  const asked: { readonly key?: string; readonly type?: string }[] = [];
  const one = store.localQuery.bind(store);
  const many = store.localQueryAll.bind(store);
  store.localQuery = async (q) => {
    asked.push(q);
    return one(q);
  };
  store.localQueryAll = async (qs) => {
    asked.push(...qs);
    return many(qs);
  };
  await keep(store, alice, { by: ALICE, type: "note/text", key: "a", at: T }, { text: "一" });
  await new Promise((r) => setTimeout(r, 50));
  expect(asked).toEqual([]);

  expect(now(model).settled).toBe(false);
  await vi.waitFor(() => expect(now(model).data.records).toBe(1));
  expect(asked.some((q) => q.key === undefined)).toBe(true);

  asked.length = 0;
  await keep(store, bob, { by: BOB, type: "note/text", key: "b", at: T + 1 }, { text: "二" });
  await keep(store, alice, { by: ALICE, type: "note/text", key: "a", at: T + 2 }, { text: "一again" });
  await vi.waitFor(() => expect(now(model).data).toEqual({ records: 3, mine: 2, pending: 0, refused: 0 }));
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.every((q) => q.key !== undefined)).toBe(true);
});

test("setSyncCity allows only open resident cities, blocks closed/visitor/waiting cities, and detaches cleanly when leaving the last city", async () => {
  const ctx = new Context();
  devices.push(ctx);
  const C1 = "did:zu:cityonecityonecityonecit";
  const C2 = "did:zu:citytwocitytwocitytwocit";
  const VISITED = "did:zu:visitedvisitedvisitedvis";
  const WAITING = "did:zu:waitingwaitingwaitingwai";
  const CLOSED = "did:zu:closedclosedclosedclosed";
  ctx.on("store/is-key", async (by, pub) => by === ALICE && pub === alice.pub);
  ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  await ctx.plugin(KeyService, { sensitive: [] });
  ctx.keys.load({ did: ALICE, signer: alice });
  await ctx.plugin(RecordClient, { directory: "http://127.0.0.1:9", dev: false, keep: "memory", name: "sync-hall" });
  await ctx.plugin(ProjectionService);
  await ctx.plugin(PodService, { anchor: C1 });

  let keptList = [
    { did: C1, name: "甲城", standing: "resident", own: true, shown: true, quiet: false },
    { did: C2, name: "乙城", standing: "curator", own: false, shown: false, quiet: false },
    { did: VISITED, name: "大理", standing: "visitor", own: false, shown: false, quiet: true },
    { did: WAITING, name: "兰纳", standing: "waiting", own: false, shown: false, quiet: false },
    { did: CLOSED, name: "海边村", standing: "resident", own: false, shown: false, quiet: true, closed: T },
  ];
  ctx.provide("places");
  ctx.set("places", {
    shown: C1,
    carrier: (to?: string) => to ?? C1,
    list: () => keptList,
    get: (did: string) => keptList.find((c) => c.did === did),
    setAnchor: () => ctx.emit("places/changed"),
    syncOf: () => undefined,
    cityOf: () => undefined,
  } as never);
  ctx.provide("passport");
  ctx.set("passport", {
    leave: async (did: string) => {
      keptList = keptList.map((c) => (c.did === did ? { ...c, standing: "visitor" } : c));
    },
  } as never);

  await ctx.plugin(hall);
  const model = ctx.get("model.hall") as HallModel;
  await vi.waitFor(() => expect(now(model).settled).toBe(true));
  expect(now(model).syncCity).toBe(C1);

  await expect(model.setSyncCity(VISITED)).rejects.toThrow("只能选择你是居民且仍在开放的城用于同步。");
  await expect(model.setSyncCity(WAITING)).rejects.toThrow("只能选择你是居民且仍在开放的城用于同步。");
  await expect(model.setSyncCity(CLOSED)).rejects.toThrow("只能选择你是居民且仍在开放的城用于同步。");
  await expect(model.setSyncCity("")).rejects.toThrow("只能选择你是居民且仍在开放的城用于同步。");

  await model.setSyncCity(C2);
  expect(now(model).syncCity).toBe(C2);
  expect(ctx.pod.anchor()).toBe(C2);

  await model.leave(C2);
  expect(now(model).syncCity).toBe(C1);

  await model.leave(C1);
  expect(now(model).syncCity).toBe("");
  expect(ctx.pod.anchor()).toBe("");
});

test("removeCity on a closed Sync city asks to switch Sync first when another open resident city exists, or detaches when none exist", async () => {
  const ctx = new Context();
  devices.push(ctx);
  const CLOSED = "did:zu:closedanchorclosedanchor";
  const OPEN = "did:zu:openresidentopenresident";
  const closedKey = secretKeySigner(fromHex("c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7"));
  ctx.on("store/is-key", async (by, pub) => (by === ALICE ? pub === alice.pub : by === CLOSED && pub === closedKey.pub));
  ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  await ctx.plugin(KeyService, { sensitive: [] });
  ctx.keys.load({ did: ALICE, signer: alice });
  await ctx.plugin(RecordClient, { directory: "http://127.0.0.1:9", dev: false, keep: "memory", name: "closed-sync" });
  await ctx.plugin(ProjectionService);
  await ctx.plugin(PodService, { anchor: CLOSED });

  let keptList = [
    { did: OPEN, name: "常驻城", standing: "resident", own: true, shown: true, quiet: false },
    { did: CLOSED, name: "停服城", standing: "resident", own: false, shown: false, quiet: true, closed: T },
  ];
  ctx.provide("places");
  ctx.set("places", {
    shown: OPEN,
    carrier: (to?: string) => to ?? CLOSED,
    list: () => keptList,
    get: (did: string) => keptList.find((c) => c.did === did),
    setAnchor: () => ctx.emit("places/changed"),
    syncOf: () => undefined,
    cityOf: () => undefined,
  } as never);
  await ctx.plugin(hall);
  await keep(ctx.store, closedKey, { by: CLOSED, to: CLOSED, type: "pol/city", key: "card", at: T }, { name: "停服城", closed: T });
  await keep(ctx.store, alice, { by: ALICE, to: CLOSED, type: "note/text", key: "n1", at: T + 1 }, { text: "旧记录" });
  const model = ctx.get("model.hall") as HallModel;
  await vi.waitFor(() => expect(now(model).settled).toBe(true));

  await expect(model.removeCity(CLOSED)).rejects.toThrow("请先更换同步所在的城，再从本机移除这座城。");

  keptList = [{ did: CLOSED, name: "停服城", standing: "resident", own: false, shown: false, quiet: true, closed: T }];
  ctx.emit("places/changed");
  expect(await model.removeCity(CLOSED)).toBe(1);
  expect(now(model).syncCity).toBe("");
  expect(ctx.pod.anchor()).toBe("");
});
