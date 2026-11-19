// 设置's 语言 and 数据 on a device with no host: what the device keeps,
// counted; the person's newest signed records; reading again from the city's
// host goes to the sync, and says so when there is none.

import type { HallApi } from "@pol/app-kit/views/hall";
import { KeyService, RecordClient, SlotService } from "@pol/device";
import { bodyCid, fromHex, type RecordInput, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import * as hall from "../src/index.ts";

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

async function device(): Promise<{ ctx: Context; store: RecordClient; api: HallApi }> {
  const ctx = new Context();
  devices.push(ctx);
  ctx.on("store/is-key", async (by, pub) => (by === ALICE ? pub === alice.pub : pub === bob.pub));
  await ctx.plugin(KeyService, { sensitive: [] });
  ctx.keys.load({ did: ALICE, signer: alice });
  await ctx.plugin(RecordClient, { directory: "http://directory.test", dev: false, keep: "memory", name: "test" });
  await ctx.plugin(SlotService, { open: ["settings.pages"] });
  await ctx.plugin(hall);
  const shown = ctx.slots.shown().find((s) => s.view === "hall");
  expect(shown?.plugin).toBe("app-hall");
  return { ctx, store: ctx.store, api: shown?.api as HallApi };
}

async function keep(store: RecordClient, signer: typeof alice, input: Omit<RecordInput, "body">, body: ValueMap): Promise<string> {
  const header = await signRecord({ ...input, body: bodyCid(body) }, signer);
  await store.accept(header, body);
  return recordCid(header).toString();
}

const until = async (ok: () => boolean): Promise<void> => {
  for (let i = 0; i < 50 && !ok(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
};

test("数据 counts the records this device holds, and the person's own", async () => {
  const { store, api } = await device();
  await keep(store, alice, { by: ALICE, type: "note/text", key: "a", at: T }, { text: "一" });
  await keep(store, bob, { by: BOB, type: "note/text", key: "b", at: T + 1 }, { text: "二" });
  await until(() => api.data().records === 2);
  expect(api.data()).toEqual({ records: 2, mine: 1, pending: 0, refused: 0 });
  expect(await api.files()).toEqual({ kept: 0, pending: 0 });
});

test("数据 is not known until the records are counted once: the view says nothing rather than 0 条", async () => {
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
  await ctx.plugin(SlotService, { open: ["settings.pages"] });
  await ctx.plugin(hall);
  const api = ctx.slots.shown().find((s) => s.view === "hall")?.api as HallApi;
  expect(api.settled()).toBe(false);
  open();
  await until(() => api.settled());
  expect(api.data().records).toBe(0);
});

test("数据 lists the person's newest signed records, newest first; the space is unknown without the city's garden", async () => {
  const { store, api } = await device();
  await keep(store, alice, { by: ALICE, type: "note/text", key: "a", at: T }, { text: "一" });
  await keep(store, bob, { by: BOB, type: "note/text", key: "b", at: T + 1 }, { text: "二" });
  await keep(store, alice, { by: ALICE, type: "ev/join", key: "c", at: T + 2 }, { text: "三" });
  await until(() => api.signed(5).length === 2);
  expect(api.signed(5)).toEqual([
    { type: "ev/join", at: T + 2 },
    { type: "note/text", at: T },
  ]);
  expect(api.signed(1)).toHaveLength(1);
  expect(await api.space()).toBeUndefined();
  expect(api.apps()).toBe(0);
});

test("最近签过的 names the app on this device that signs each kind; one that signs more of the prefix wins", async () => {
  const { ctx, store, api } = await device();
  ctx.provide("apps");
  ctx.set("apps", {
    list: () => [
      { title: "回声", publisher: "pol", name: "echo", grants: { keys: { types: ["echo/plan", "arc/item"] } } },
      { title: "档案馆", publisher: "pol", name: "archive", grants: { keys: { types: ["arc/item", "arc/file", "arc/hide"] } } },
      // A resident's app: its title is as they wrote it, with no short name to say it by.
      { title: "黑客松", publisher: "did:zu:someone", name: "hack", grants: { keys: { types: ["hack/project"] } } },
    ],
    // The upgrade signs many kinds and has no page: it names none.
    shipped: () => [
      { id: "upgrade", title: "升级", home: undefined, grants: { keys: { types: ["note/text"] } } },
      { id: "app-passport", title: "护照", home: "/passport", grants: { keys: { types: ["city/role"] } } },
    ],
  });
  await keep(store, alice, { by: ALICE, type: "hack/project", key: "a", at: T }, { title: "一" });
  await keep(store, alice, { by: ALICE, type: "arc/item", key: "b", at: T + 1 }, { title: "二" });
  await keep(store, alice, { by: ALICE, type: "city/role", key: "c", at: T + 2 }, { who: ALICE });
  await keep(store, alice, { by: ALICE, type: "note/text", key: "d", at: T + 3 }, { text: "四" });
  await until(() => api.signed(5).length === 4);
  expect(api.signed(5)).toEqual([
    { type: "note/text", at: T + 3 },
    { type: "city/role", at: T + 2, app: "护照", appName: "passport" },
    { type: "arc/item", at: T + 1, app: "档案馆", appName: "archive" },
    { type: "hack/project", at: T, app: "黑客松" },
  ]);
  expect(api.signed(5)[0]).not.toHaveProperty("app");
});

test("从城的服务器找回 says the host cannot be reached when there is no sync", async () => {
  const { api } = await device();
  await expect(api.recover()).rejects.toThrow("无法连接到本城");
});

test("从城的服务器找回 asks the sync for the person's own records and compares every set, and counts what came", async () => {
  const { ctx, store, api } = await device();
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
  expect(await api.recover()).toEqual({ before: 0, after: 1 });
  // The store asks too, for each query it answers (with no set to read): those are left out here.
  expect(asked.filter((a) => JSON.stringify(a) !== '["want",{"all":true}]')).toEqual([["want", { by: ALICE }], ["now"]]);
});
