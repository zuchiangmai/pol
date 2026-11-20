// 日志 on a device with no host: the records it lists, the file it writes and
// reads back (same CIDs, every record checked again), a file with a record
// tampered with, and checking again after a key is no longer the signer's.

import type { LogApi } from "@pol/app-kit/views/log";
import { KeyService, RecordClient, ViewService } from "@pol/device";
import {
  base64Decode,
  base64Encode,
  bodyCid,
  decode,
  encode,
  fromHex,
  type Header,
  type RecordInput,
  ResolveError,
  recordCid,
  secretKeySigner,
  signRecord,
  type ValueMap,
} from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import * as log from "../src/index.ts";

// RFC 8032 test keys: public, never for real data.
const alice = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const bob = secretKeySigner(fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"));
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bobbobbobbobbobbobbobbob";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const T = 1794528000000;

const devices: Context[] = [];
afterEach(async () => {
  for (const device of devices.splice(0)) await device.fiber.dispose();
});

/** A device with no host: keys (Alice unlocked), the store in memory, the slots, and 日志. `keys` says whose keys are whose. */
async function device(keys: Record<string, string[]>): Promise<{ ctx: Context; store: RecordClient; api: LogApi }> {
  const ctx = new Context();
  devices.push(ctx);
  ctx.on("store/is-key", async (by, pub) => (keys[by] ?? []).includes(pub));
  await ctx.plugin(KeyService, { sensitive: [] });
  ctx.keys.load({ did: ALICE, signer: alice });
  await ctx.plugin(RecordClient, { directory: "http://directory.test", dev: false, keep: "memory", name: "test" });
  await ctx.plugin(ViewService, { open: [] });
  await ctx.plugin(log);
  const shown = ctx.views.shown().find((s) => s.view === "log");
  expect(shown?.plugin).toBe("app-log");
  return { ctx, store: ctx.store, api: shown?.api as LogApi };
}

const KEYS = (): Record<string, string[]> => ({ [ALICE]: [alice.pub], [BOB]: [bob.pub] });

async function signed(signer: typeof alice, input: Omit<RecordInput, "body">, body: ValueMap | null) {
  const header = await signRecord({ ...input, body: body ? bodyCid(body) : null }, signer);
  return { header, body: body ?? undefined, id: recordCid(header).toString() };
}

/** Three records: two of Alice's (a note, and a removal that follows it) and one of Bob's. */
async function three() {
  const note = await signed(alice, { by: ALICE, to: CITY, type: "note/text", key: "a", at: T }, { text: "你好" });
  const gone = await signed(alice, { by: ALICE, to: CITY, type: "note/text", key: "a", at: T + 1, prev: [recordCid(note.header)] }, null);
  const other = await signed(bob, { by: BOB, type: "notice/post", key: "b", at: T + 2 }, { text: "布告" });
  return [note, gone, other];
}

const settle = async (api: LogApi, n: number): Promise<void> => {
  for (let i = 0; i < 50 && api.list().length !== n; i++) await new Promise((resolve) => setTimeout(resolve, 10));
};

test("the list is every record held, oldest first, with what it follows and whether it is a removal", async () => {
  const { store, api } = await device(KEYS());
  const recs = await three();
  for (const r of recs) expect(await store.accept(r.header, r.body)).toBe("kept");
  await settle(api, 3);
  expect(api.list().map((r) => r.id)).toEqual(recs.map((r) => r.id));
  const [note, gone] = api.list();
  expect(note).toMatchObject({ type: "note/text", by: ALICE, to: CITY, at: T, removal: false, pending: false, refused: undefined });
  expect(gone?.prev).toEqual([note?.id]);
  expect(gone?.removal).toBe(true);
  expect(api.stats()).toEqual({ authors: 2, mine: 2, pending: 0, refused: 0 });
  expect(api.json(note?.id ?? "")).toMatchObject({ cid: note?.id, header: { by: ALICE, type: "note/text" } });
});

test("a file written by 导出全部 is read back on another device: the same CIDs, every one checked", async () => {
  const first = await device(KEYS());
  const recs = await three();
  for (const r of recs) await first.store.accept(r.header, r.body);
  await settle(first.api, 3);
  const file = await first.api.exportText("all");
  expect(JSON.parse(file)).toMatchObject({ format: "pol/records", v: 1, by: ALICE });

  const second = await device(KEYS());
  const read = await second.api.importText(file);
  expect(read).toEqual({ kept: 3, held: 0, refused: [] });
  expect(second.api.list().map((r) => r.id)).toEqual(recs.map((r) => r.id));
  // The bodies came along: Bob's notice reads as it was signed (the note's was dropped by the removal that follows it).
  expect((await second.store.query({ by: BOB, type: "notice/post" })).map((r) => r.body?.text)).toEqual(["布告"]);
  expect(await second.api.check()).toEqual({ passed: 3, failed: [], unchecked: 0 });
  // The same file again: nothing new.
  expect(await second.api.importText(file)).toEqual({ kept: 0, held: 3, refused: [] });
});

test("导出本人签名的记录 holds only the person's own", async () => {
  const { store, api } = await device(KEYS());
  for (const r of await three()) await store.accept(r.header, r.body);
  await settle(api, 3);
  const file = JSON.parse(await api.exportText("mine")) as { records: { cid: string }[] };
  expect(file.records.map((r) => r.cid)).toEqual(
    api
      .list()
      .filter((r) => r.by === ALICE)
      .map((r) => r.id),
  );
});

test("a record tampered with is refused, with why; the others are kept", async () => {
  const first = await device(KEYS());
  const recs = await three();
  for (const r of recs) await first.store.accept(r.header, r.body);
  await settle(first.api, 3);
  const file = JSON.parse(await first.api.exportText("all")) as { records: { cid?: string; header: string; body?: string }[] };
  const [note, , other] = file.records;
  if (!note || !other) throw new Error("the file holds three records");
  // Bob's signature, one bit changed: the header still reads, the signature does not check.
  const header = decode(base64Decode(other.header)) as Header;
  header.sig = header.sig.map((byte, i) => (i === 0 ? byte ^ 1 : byte));
  other.header = base64Encode(encode(header));
  delete other.cid;
  // The note's body swapped for another: it does not match the CID its header names.
  note.body = base64Encode(new TextEncoder().encode("not the body"));

  const second = await device(KEYS());
  const read = await second.api.importText(JSON.stringify(file));
  expect(read.kept).toBe(1);
  expect(read.refused.map((r) => [r.index, r.why])).toEqual([
    [0, "正文和它的指纹对不上。"],
    [2, "签名对不上。"],
  ]);
  expect(second.api.list().map((r) => r.id)).toEqual([recs[1]?.id]);
});

test("a file that is not 日志's is refused whole", async () => {
  const { api } = await device(KEYS());
  await expect(api.importText("not json")).rejects.toThrow("这不是 JSON。");
  await expect(api.importText(JSON.stringify({ type: "sibian-os/facts", v: 2, records: [] }))).rejects.toThrow(
    "这不是 pol 导出的记录文件。",
  );
});

test("checking again finds a record whose key is no longer the signer's, and counts apart what it could not check", async () => {
  const keys = KEYS();
  const { ctx, store, api } = await device(keys);
  for (const r of await three()) await store.accept(r.header, r.body);
  await settle(api, 3);
  keys[BOB] = [];
  const checked = await api.check();
  expect(checked.passed).toBe(2);
  expect(checked.failed).toEqual([{ id: api.list()[2]?.id, type: "notice/post", why: "签名的钥匙不是签名者的钥匙。" }]);
  // No network: Bob's keys cannot be read now; that is not counted as a failure.
  ctx.on("store/is-key", (by) => (by === BOB ? Promise.reject(new ResolveError("unavailable", "offline")) : undefined), true);
  expect(await api.check()).toEqual({ passed: 2, failed: [], unchecked: 1 });
});

test("当面发送 and 当面接收 say they wait for a transport", async () => {
  const { api } = await device(KEYS());
  await expect(api.give()).rejects.toThrow("当面传递");
  await expect(api.take()).rejects.toThrow("当面传递");
});

test("an entry the city keeps from V0.2 says the type it stands for", async () => {
  const { store, api } = await device(KEYS());
  // Bob stands for the city here: a reading by the city, to the city, of the type it stands for with v02- before it (kinds/v02.ts).
  const entry = await signed(
    bob,
    { by: BOB, to: BOB, type: "v02-ev/event", key: "as-1", at: T },
    {
      type: "ev/event",
      key: "talk",
      author: "a".repeat(64),
      at: T - 1,
      body: { title: "旧版活动", v02: { id: "e1", at: T - 1 } },
      from: ["e1"],
    },
  );
  const note = await signed(alice, { by: ALICE, to: CITY, type: "note/text", key: "a", at: T + 1 }, { text: "你好" });
  // One of the type every reading had before zumind 0159, still on a device that fetched it then: a record like any other.
  const before = await signed(bob, { by: BOB, to: BOB, type: "v02/as", key: "as-0", at: T + 2 }, { type: "ev/event", key: "old" });
  for (const r of [entry, note, before]) expect(await store.accept(r.header, r.body)).toBe("kept");
  await settle(api, 3);
  expect(api.list().map((r) => [r.type, r.stands])).toEqual([
    ["v02-ev/event", "ev/event"],
    ["note/text", undefined],
    ["v02/as", undefined],
  ]);
});

test("signer names the app here that signs a kind, for the list to name a kind no word covers; one that signs more of the prefix wins", async () => {
  const { ctx, api } = await device(KEYS());
  ctx.provide("apps");
  ctx.set("apps", {
    list: () => [
      { title: "回声", publisher: "pol", name: "echo", grants: { keys: { types: ["echo/plan", "tape/part"] } } },
      { title: "录制", publisher: "pol", name: "tape", grants: { keys: { types: ["tape/part", "tape/clip"] } } },
      { title: "备忘录", publisher: "did:zu:someone", name: "memo", grants: { keys: { types: ["memo/note"] } } },
    ],
    // The upgrade signs many kinds and has no page: it names none.
    shipped: () => [{ id: "upgrade", title: "升级", home: undefined, grants: { keys: { types: ["note/text"] } } }],
  });
  expect(api.signer("tape/part")).toEqual({ title: "录制", name: "tape" });
  // A resident's app: its title as they wrote it, with no short name to say it by.
  expect(api.signer("memo/note")).toEqual({ title: "备忘录" });
  expect(api.signer("note/text")).toBeUndefined();
});

test("nothing is read while nobody looks; the first look reads once, and records that arrive together are read once", async () => {
  const { store, api } = await device(KEYS());
  let reads = 0;
  const query = store.query.bind(store);
  store.query = async (q) => {
    if (q.all === true && q.type === undefined) reads++;
    return query(q);
  };
  // A new device takes in the city's records: the log's page is not open, so 日志 reads nothing.
  for (const r of await three()) await store.accept(r.header, r.body);
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(reads).toBe(0);
  // Someone opens the page: one reading.
  let told = 0;
  const stop = api.watch(() => {
    told++;
  });
  await settle(api, 3);
  expect(reads).toBe(1);
  // While it is open, a burst of records is read together, not once each.
  const t = T + 10;
  for (let i = 0; i < 5; i++) {
    const r = await signed(alice, { by: ALICE, to: CITY, type: "note/text", key: `burst-${i}`, at: t + i }, { text: String(i) });
    await store.accept(r.header, r.body);
  }
  await settle(api, 8);
  expect(api.list()).toHaveLength(8);
  expect(reads).toBeLessThanOrEqual(3);
  expect(told).toBeGreaterThan(0);
  stop();
});
