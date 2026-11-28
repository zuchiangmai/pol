// 日志's model on a device with no host: the records it lists, the file it
// writes and reads back (same CIDs, every record checked again), a file with
// a record tampered with, checking again after a key is no longer the
// signer's, and nothing read while nobody looks.

import { KeyService, ProjectionService, RecordClient } from "@pol/device";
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
import { afterEach, expect, test, vi } from "vitest";
import * as log from "../src/index.ts";
import type { LogBook, LogModel } from "../src/model.ts";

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

interface Device {
  readonly ctx: Context;
  readonly store: RecordClient;
  readonly model: LogModel;
  /** The book now. */
  book(): LogBook;
  /** Looks at the records, as the page does while it is open; what it returns stops looking. */
  look(): () => void;
}

/** A device with no host: keys (Alice unlocked), the store in memory, and 日志. `keys` says whose keys are whose. */
async function device(keys: Record<string, string[]>): Promise<Device> {
  const ctx = new Context();
  devices.push(ctx);
  ctx.on("store/is-key", async (by, pub) => (keys[by] ?? []).includes(pub));
  await ctx.plugin(KeyService, { sensitive: [] });
  ctx.keys.load({ did: ALICE, signer: alice });
  await ctx.plugin(RecordClient, { directory: "http://directory.test", dev: false, keep: "memory", name: "test" });
  await ctx.plugin(ProjectionService);
  await ctx.plugin(log);
  const model = ctx.get("model.log");
  if (!model) throw new Error("no model.log");
  const book = model.sources.book;
  return { ctx, store: ctx.store, model, book: book.getSnapshot, look: () => book.subscribe(() => {}) };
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

/** Waits until the book holds `n` records. */
const settle = async (d: Device, n: number): Promise<void> => {
  await vi.waitFor(() => expect(d.book().records).toHaveLength(n));
};

test("the book is every record held, oldest first, with what it follows, whether it is a removal, and the counts", async () => {
  const d = await device(KEYS());
  d.look();
  const recs = await three();
  for (const r of recs) expect(await d.store.accept(r.header, r.body)).toBe("kept");
  await settle(d, 3);
  expect(d.book().records.map((r) => r.id)).toEqual(recs.map((r) => r.id));
  const [note, gone] = d.book().records;
  expect(note).toMatchObject({ type: "note/text", by: ALICE, to: CITY, at: T, removal: false, pending: false, refused: undefined });
  expect(gone?.prev).toEqual([note?.id]);
  expect(gone?.removal).toBe(true);
  expect(d.book().byId.get(note?.id ?? "")).toBe(note);
  expect(d.book().stats).toEqual({ authors: 2, mine: 2, pending: 0, refused: 0 });
  expect(await d.model.json(note?.id ?? "")).toMatchObject({ cid: note?.id, header: { by: ALICE, type: "note/text" } });
  expect(await d.model.json("bafynothere")).toBeUndefined();
});

test("a record that arrives keeps the rows of the others as they were; a reading that changes nothing tells no one", async () => {
  const d = await device(KEYS());
  d.look();
  const [note, gone, other] = await three();
  if (!note || !gone || !other) throw new Error("three records");
  await d.store.accept(note.header, note.body);
  await settle(d, 1);
  const before = d.book();
  await d.store.accept(other.header, other.body);
  await settle(d, 2);
  const after = d.book();
  expect(after.records[0]).toBe(before.records[0]);
  // Read again with nothing new: the same book.
  const told = vi.fn();
  const stop = d.model.sources.book.subscribe(told);
  await d.model.check();
  expect(d.book()).toBe(after);
  expect(told).not.toHaveBeenCalled();
  stop();
});

test("a file written by 导出全部 is read back on another device: the same CIDs, every one checked", async () => {
  const first = await device(KEYS());
  const recs = await three();
  for (const r of recs) await first.store.accept(r.header, r.body);
  const file = await first.model.exportText("all");
  expect(JSON.parse(file)).toMatchObject({ format: "pol/records", v: 1, by: ALICE });

  const second = await device(KEYS());
  const read = await second.model.importText(file);
  expect(read).toEqual({ kept: 3, held: 0, refused: [] });
  expect(second.book().records.map((r) => r.id)).toEqual(recs.map((r) => r.id));
  // The bodies came along: Bob's notice reads as it was signed (the note's was dropped by the removal that follows it).
  expect((await second.store.query({ by: BOB, type: "notice/post" })).map((r) => r.body?.text)).toEqual(["布告"]);
  expect(await second.model.check()).toEqual({ passed: 3, failed: [], unchecked: 0 });
  // The same file again: nothing new.
  expect(await second.model.importText(file)).toEqual({ kept: 0, held: 3, refused: [] });
});

test("导出本人签名的记录 holds only the person's own", async () => {
  const d = await device(KEYS());
  for (const r of await three()) await d.store.accept(r.header, r.body);
  const file = JSON.parse(await d.model.exportText("mine")) as { records: { cid: string }[] };
  expect(file.records.map((r) => r.cid)).toEqual(
    d
      .book()
      .records.filter((r) => r.by === ALICE)
      .map((r) => r.id),
  );
});

test("a record tampered with is refused, with why; the others are kept", async () => {
  const first = await device(KEYS());
  const recs = await three();
  for (const r of recs) await first.store.accept(r.header, r.body);
  const file = JSON.parse(await first.model.exportText("all")) as { records: { cid?: string; header: string; body?: string }[] };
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
  const read = await second.model.importText(JSON.stringify(file));
  expect(read.kept).toBe(1);
  expect(read.refused.map((r) => [r.index, r.why])).toEqual([
    [0, "正文和它的指纹对不上。"],
    [2, "签名对不上。"],
  ]);
  expect(second.book().records.map((r) => r.id)).toEqual([recs[1]?.id]);
});

test("a file that is not 日志's is refused whole", async () => {
  const { model } = await device(KEYS());
  await expect(model.importText("not json")).rejects.toThrow("这不是 JSON。");
  await expect(model.importText(JSON.stringify({ type: "sibian-os/facts", v: 2, records: [] }))).rejects.toThrow(
    "这不是 pol 导出的记录文件。",
  );
});

test("checking again finds a record whose key is no longer the signer's, and counts apart what it could not check", async () => {
  const keys = KEYS();
  const d = await device(keys);
  for (const r of await three()) await d.store.accept(r.header, r.body);
  keys[BOB] = [];
  const checked = await d.model.check();
  expect(checked.passed).toBe(2);
  expect(checked.failed).toEqual([{ id: d.book().records[2]?.id, type: "notice/post", why: "签名的钥匙不是签名者的钥匙。" }]);
  // No network: Bob's keys cannot be read now; that is not counted as a failure.
  d.ctx.on("store/is-key", (by) => (by === BOB ? Promise.reject(new ResolveError("unavailable", "offline")) : undefined), true);
  expect(await d.model.check()).toEqual({ passed: 2, failed: [], unchecked: 1 });
});

test("当面发送 and 当面接收 say they wait for a transport", async () => {
  const { model } = await device(KEYS());
  await expect(model.give()).rejects.toThrow("当面传递");
  await expect(model.take()).rejects.toThrow("当面传递");
});

test("an entry the city keeps from V0.2 is listed as its own type, as any record is", async () => {
  const d = await device(KEYS());
  d.look();
  // Bob stands for the city here: a reading by the city, to the city, of the record's own type (kinds/v02.ts, zumind 0165).
  const entry = await signed(
    bob,
    { by: BOB, to: BOB, type: "ev/event", key: "as-1", at: T },
    { title: "去年的活动", v02: { id: "e1", at: T - 1, by: "a".repeat(64), key: "talk", from: ["e1"], listed: true } },
  );
  const note = await signed(alice, { by: ALICE, to: CITY, type: "note/text", key: "a", at: T + 1 }, { text: "你好" });
  // One of the type every reading had before zumind 0159, still on a device that fetched it then: a record like any other.
  const before = await signed(bob, { by: BOB, to: BOB, type: "v02/as", key: "as-0", at: T + 2 }, { type: "ev/event", key: "old" });
  for (const r of [entry, note, before]) expect(await d.store.accept(r.header, r.body)).toBe("kept");
  await settle(d, 3);
  expect(d.book().records.map((r) => r.type)).toEqual(["ev/event", "note/text", "v02/as"]);
});

test("the book names the app here that signs a kind; one that signs more of the prefix wins; an app installed later is heard", async () => {
  const d = await device(KEYS());
  const rows = [
    { title: "回声", publisher: "pol", name: "echo", grants: { keys: { types: ["echo/plan", "tape/take"] } } },
    { title: "录制", publisher: "pol", name: "tape", grants: { keys: { types: ["tape/take", "tape/clip"] } } },
  ];
  d.ctx.provide("apps");
  d.ctx.set("apps", {
    list: () => rows,
    // The upgrade signs many kinds and has no page: it names none.
    shipped: () => [{ id: "upgrade", title: "升级", home: undefined, grants: { keys: { types: ["note/text"] } } }],
  });
  d.look();
  const part = await signed(alice, { by: ALICE, to: CITY, type: "tape/take", key: "p", at: T }, { n: 1 });
  const memo = await signed(alice, { by: ALICE, to: CITY, type: "memo/note", key: "m", at: T + 1 }, { text: "备忘" });
  const note = await signed(alice, { by: ALICE, to: CITY, type: "note/text", key: "a", at: T + 2 }, { text: "你好" });
  for (const r of [part, memo, note]) await d.store.accept(r.header, r.body);
  await settle(d, 3);
  expect(d.book().signers).toEqual({ "tape/take": { title: "录制", name: "tape" } });
  // A resident's app, installed now: its title as they wrote it, with no short name to say it by.
  rows.push({ title: "备忘录", publisher: "did:zu:someone", name: "memo", grants: { keys: { types: ["memo/note"] } } });
  d.ctx.emit("apps/changed");
  expect(d.book().signers).toEqual({ "tape/take": { title: "录制", name: "tape" }, "memo/note": { title: "备忘录" } });
});

test("nothing is read while nobody looks; the first look reads once, and records that arrive together are read once", async () => {
  const d = await device(KEYS());
  let reads = 0;
  const localQuery = d.store.localQuery.bind(d.store);
  d.store.localQuery = async (q) => {
    if (q.all === true && q.type === undefined) reads++;
    return localQuery(q);
  };
  // A new device takes in the city's records: the log's page is not open, so 日志 reads nothing.
  for (const r of await three()) await d.store.accept(r.header, r.body);
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(reads).toBe(0);
  // Someone opens the page: one reading.
  let told = 0;
  const stop = d.model.sources.book.subscribe(() => {
    told++;
  });
  await settle(d, 3);
  expect(reads).toBe(1);
  // While it is open, a burst of records is read together, not once each.
  const t = T + 10;
  for (let i = 0; i < 5; i++) {
    const r = await signed(alice, { by: ALICE, to: CITY, type: "note/text", key: `burst-${i}`, at: t + i }, { text: String(i) });
    await d.store.accept(r.header, r.body);
  }
  await settle(d, 8);
  expect(reads).toBeLessThanOrEqual(3);
  expect(told).toBeGreaterThan(0);
  // The page closes: records that arrive now are not read until someone looks again.
  stop();
  const late = await signed(alice, { by: ALICE, to: CITY, type: "note/text", key: "late", at: t + 9 }, { text: "late" });
  const was = reads;
  await d.store.accept(late.header, late.body);
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(reads).toBe(was);
  d.look();
  await settle(d, 9);
});

test("a person unlocked later counts the records that are theirs", async () => {
  const ctx = new Context();
  devices.push(ctx);
  ctx.on("store/is-key", async () => true);
  await ctx.plugin(KeyService, { sensitive: [] });
  await ctx.plugin(RecordClient, { directory: "http://directory.test", dev: false, keep: "memory", name: "test" });
  await ctx.plugin(ProjectionService);
  await ctx.plugin(log);
  const model = ctx.get("model.log") as LogModel;
  model.sources.book.subscribe(() => {});
  for (const r of await three()) await ctx.store.accept(r.header, r.body);
  await vi.waitFor(() => expect(model.sources.book.getSnapshot().records).toHaveLength(3));
  expect(model.sources.book.getSnapshot().stats.mine).toBe(0);
  ctx.keys.load({ did: ALICE, signer: alice });
  expect(model.sources.book.getSnapshot().stats.mine).toBe(2);
});

test("unloaded, the model is gone", async () => {
  const ctx = new Context();
  devices.push(ctx);
  await ctx.plugin(KeyService, { sensitive: [] });
  await ctx.plugin(RecordClient, { directory: "http://directory.test", dev: false, keep: "memory", name: "test" });
  const fiber = await ctx.plugin(log);
  expect(ctx.get("model.log")).toBeDefined();
  await fiber.dispose();
  expect(ctx.get("model.log")).toBeUndefined();
});

test("derives the book via local fallback when ProjectionService is absent", async () => {
  const ctx = new Context();
  devices.push(ctx);
  ctx.on("store/is-key", async () => true);
  await ctx.plugin(KeyService, { sensitive: [] });
  ctx.keys.load({ did: ALICE, signer: alice });
  await ctx.plugin(RecordClient, { directory: "http://directory.test", dev: false, keep: "memory", name: "test-fallback" });
  await ctx.plugin(log);
  const model = ctx.get("model.log") as LogModel;
  const recs = await three();
  for (const r of recs) await ctx.store.accept(r.header, r.body);
  const stop = model.sources.book.subscribe(() => {});
  await vi.waitFor(() => expect(model.sources.book.getSnapshot().records).toHaveLength(3));
  const before = model.sources.book.getSnapshot();
  await model.check();
  expect(model.sources.book.getSnapshot()).toBe(before);
  stop();
});
