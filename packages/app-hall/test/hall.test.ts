// 设置's 语言 and 数据 on a device with no host: what the device keeps,
// counted; the rows on the settings page that lead to the sections; reading
// again from the city's host goes to the sync, and says so when there is none.

import type { HallApi } from "@pol/app-kit/views/hall";
import { KeyService, RecordClient, SlotService, type View } from "@pol/device";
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

/** The links in a view. */
function links(view: View, found: string[] = []): string[] {
  if (Array.isArray(view)) for (const child of view as readonly View[]) links(child, found);
  else if (view !== null && typeof view === "object" && "tag" in view) {
    if (view.tag === "a" && view.props.href) found.push(view.props.href);
    for (const child of view.children) links(child, found);
  }
  return found;
}

test("数据 counts the records this device holds, and the person's own", async () => {
  const { store, api } = await device();
  await keep(store, alice, { by: ALICE, type: "note/text", key: "a", at: T }, { text: "一" });
  await keep(store, bob, { by: BOB, type: "note/text", key: "b", at: T + 1 }, { text: "二" });
  await until(() => api.data().records === 2);
  expect(api.data()).toEqual({ records: 2, mine: 1, pending: 0, refused: 0 });
  expect(await api.files()).toEqual({ kept: 0, pending: 0 });
});

test("the settings page has a row for 语言, 数据 and 日志, each leading to its page", async () => {
  const { ctx } = await device();
  const drawn = ctx.slots.draw("settings.pages");
  expect(drawn.map((d) => d.plugin)).toEqual(["app-hall"]);
  expect(links(drawn[0]?.view)).toEqual(["/settings/hall/lang", "/settings/hall/data", "/settings/log"]);
  expect(JSON.stringify(drawn[0]?.view)).toContain("这台设备存着 0 条记录");
});

test("从城的服务器找回 says the host cannot be reached when there is no sync", async () => {
  const { api } = await device();
  await expect(api.recover()).rejects.toThrow("现在连不上本城的主机");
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
