import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fromHex, recordCid } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, onTestFinished, test } from "vitest";
import { KeyService, RecordClient, selfKey } from "../src/index.ts";
import { NodeStorageService } from "../src/node-storage.ts";
import { ALICE, alice, BOB, bob, CITY, make, type Rig, rig, T } from "./rig.ts";

const ALICE_SECRET = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");

const NOTE = "pol/note";
let r: Rig;

beforeEach(async () => {
  r = await rig({ storeOnly: true });
});

afterEach(async () => {
  await r.stop();
});

const write = (key: string, text: string, at: number) =>
  r.granted([NOTE], (store) => store.write({ type: NOTE, key, body: { text }, at, to: CITY }));

test("a path answers with the record it refers to now; `all` gives every version; a removal answers nothing", async () => {
  await write("a", "first", T);
  await write("a", "second", T + 1);
  await write("b", "other", T + 2);
  const store = r.device.store;
  expect((await store.query({ type: NOTE })).map((h) => h.body?.text)).toEqual(["other", "second"]);
  expect((await store.query({ type: NOTE, key: "a", all: true })).map((h) => h.body?.text)).toEqual(["second", "first"]);
  expect((await store.query({ by: ALICE, type: "pol/*" })).length).toBe(2);
  expect(await store.query({ by: BOB, type: NOTE })).toEqual([]);

  await r.granted([NOTE], (s) => s.remove({ type: NOTE, key: "a", to: CITY, at: T + 3 }));
  expect((await store.query({ type: NOTE })).map((h) => h.body?.text)).toEqual(["other"]);
  expect(await store.query({ type: NOTE, key: "a", all: true })).toHaveLength(3);
});

test("with no sync the record is kept on the device and waits; a query never needs a network", async () => {
  await write("a", "first", T);
  expect(r.calls).toEqual([]);
  expect(r.device.store.pending().map((e) => e.header.key)).toEqual(["a"]);
  expect((await r.device.store.query({ type: NOTE }))[0]?.pending).toBe(true);
});

test("local reads distinguish an empty destination from an absent destination or a named city", async () => {
  await r.granted([NOTE], async (store) => {
    await store.write({ type: NOTE, key: "local", body: {}, to: "", at: T });
    await store.write({ type: NOTE, key: "absent", body: {}, at: T + 1 });
    await store.write({ type: NOTE, key: "city", body: {}, to: CITY, at: T + 2 });
  });
  const local = { type: NOTE, to: "" };
  const check = async (device: Rig["device"]) => {
    const rows = await device.store.localQueryAll([
      { ...local, by: ALICE, key: "local" },
      { ...local, by: ALICE, key: "absent" },
      { ...local, by: ALICE, key: "city" },
      local,
      { ...local, all: true },
      { type: NOTE, to: CITY },
      { type: NOTE },
    ]);
    expect(rows.map((records) => records.map((record) => record.header.key))).toEqual([
      ["local"],
      [],
      [],
      ["local"],
      ["local"],
      ["city"],
      ["city", "absent", "local"],
    ]);
  };
  await check(r.device);
  await check(await r.reopen());
});

test("watching a query is told of what changes it, and of nothing else, until it stops", async () => {
  const seen: string[] = [];
  const stop = r.device.store.watch({ type: NOTE, key: "a" }, () => void seen.push("a"));
  await write("b", "not watched", T);
  expect(seen).toEqual([]);
  await write("a", "watched", T + 1);
  expect(seen).toEqual(["a"]);
  stop();
  await write("a", "after", T + 2);
  expect(seen).toEqual(["a"]);
});

test("a record from elsewhere is kept only if it checks; its body only if it is the one the header names", async () => {
  const store = r.device.store;
  const good = await make(bob, { by: BOB, type: NOTE, key: "x", at: T }, { text: "bob's" });
  expect(await store.accept(good.header, { text: "not the body" })).toBe("kept");
  expect((await store.query({ by: BOB, type: NOTE }))[0]?.body).toBeUndefined();
  expect(await store.accept(good.header, { text: "bob's" })).toBe("held");
  expect((await store.query({ by: BOB, type: NOTE }))[0]?.body).toEqual({ text: "bob's" });

  const forged = await make(bob, { by: ALICE, type: NOTE, key: "y", at: T }, { text: "not alice's" });
  expect(await store.accept(forged.header, { text: "not alice's" })).toBe("bad");
  expect(store.has(recordCid(forged.header).toString())).toBe(false);
  expect(store.rejected).toBe(1);
  expect(await store.verify(good.header)).toBe(true);
  expect(await store.verify(forged.header)).toBe(false);
});

test("an update lists what it replaces in `prev` and comes after it, whatever the clock says; a removal lists what it removes", async () => {
  const first = await write("a", "first", T);
  const second = await write("a", "second", T);
  expect(second.prev.map(String)).toEqual([recordCid(first).toString()]);
  expect(Number(second.at)).toBe(T + 1);
  expect((await r.device.store.query({ type: NOTE, key: "a" })).map((h) => h.body?.text)).toEqual(["second"]);

  const other = await write("b", "other", T - 1000);
  expect(Number(other.at)).toBe(T + 2);
  expect(other.prev).toEqual([]);

  const removal = await r.granted([NOTE], (s) => s.remove({ type: NOTE, key: "a", to: CITY, at: T }));
  expect(removal.prev.map(String)).toEqual([recordCid(second).toString()]);
  expect(Number(removal.at)).toBe(T + 3);
  expect(await r.device.store.query({ type: NOTE, key: "a" })).toEqual([]);
});

test("two records written at one path without knowing each other are both listed by the next one", async () => {
  const store = r.device.store;
  const here = await make(bob, { by: BOB, type: NOTE, key: "x", at: T }, { text: "on one device" });
  const there = await make(bob, { by: BOB, type: NOTE, key: "x", at: T + 1 }, { text: "on another" });
  await store.accept(here.header, here.body as { text: string });
  await store.accept(there.header, there.body as { text: string });
  expect((await store.query({ by: BOB, type: NOTE })).map((h) => h.body?.text)).toEqual(["on another"]);

  const one = await make(alice, { by: ALICE, type: NOTE, key: "x", at: T }, { text: "one" });
  const two = await make(alice, { by: ALICE, type: NOTE, key: "x", at: T + 1 }, { text: "two" });
  await store.accept(one.header, one.body as { text: string });
  await store.accept(two.header, two.body as { text: string });
  const next = await r.granted([NOTE], (s) => s.write({ type: NOTE, key: "x", body: { text: "three" }, at: T }));
  expect(next.prev.map(String).sort()).toEqual([one.id, two.id].sort());
  expect(Number(next.at)).toBe(T + 2);
});

test("a record from more than five minutes ahead is kept and compared, but answers nothing until its time has come", async () => {
  const store = r.device.store;
  const now = Date.now();
  await store.accept((await make(bob, { by: BOB, type: NOTE, key: "x", at: now - 1000 }, { text: "now" })).header, { text: "now" });
  const early = await make(bob, { by: BOB, type: NOTE, key: "x", at: now + 10 * 60 * 1000 }, { text: "from the future" });
  expect(await store.accept(early.header, { text: "from the future" })).toBe("kept");
  expect((await store.query({ by: BOB, type: NOTE })).map((h) => h.body?.text)).toEqual(["now"]);
  expect(await store.query({ by: BOB, type: NOTE, all: true })).toHaveLength(1);
  expect(await store.items({ by: BOB, type: NOTE })).toHaveLength(2);
});

test("a body that arrives after the removal that follows its record is not kept", async () => {
  const store = r.device.store;
  const post = await make(bob, { by: BOB, type: NOTE, key: "x", at: T }, { text: "taken back" });
  const removal = await make(bob, { by: BOB, type: NOTE, key: "x", at: T + 1, prev: [recordCid(post.header)] }, null);
  expect(await store.accept(removal.header)).toBe("kept");
  expect(await store.accept(post.header, { text: "taken back" })).toBe("kept");
  expect(await store.hasBody(post.id)).toBe(false);
  await store.keepBody(post.header, { text: "taken back" });
  expect(await store.hasBody(post.id)).toBe(false);
  expect(await store.query({ by: BOB, type: NOTE })).toEqual([]);
});

test("what was held is read back by a store opened on the same database", async () => {
  await write("a", "kept", T);
  const again = await r.reopen();
  const [held] = await again.store.query({ type: NOTE });
  expect(held?.body?.text).toBe("kept");
  expect(held?.header.pub).toBe(alice.pub);
  expect(held?.pending).toBe(true);
});

test("drains an in-flight slow-signer write to SQLite on Cordis disposal and rejects new writes without phantom store/written", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-records-drain-slow-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

  const ctx = new Context();
  onTestFinished(() => ctx.fiber.dispose());

  await ctx.use(NodeStorageService, { dir });
  await ctx.use(KeyService, { sensitive: [] });
  const slowSigner = {
    pub: alice.pub,
    async sign(bytes: Uint8Array) {
      await new Promise((resolve) => setTimeout(resolve, 15));
      return alice.sign(bytes);
    },
  };
  ctx.keys.load({ did: ALICE, signer: slowSigner, self: selfKey(ALICE_SECRET) });

  const writtenKeys: string[] = [];
  ctx.on("store/written", (header) => {
    writtenKeys.push(header.key);
  });

  const storeOwner = ctx.use(RecordClient, {
    directory: "http://plc.test",
    dev: true,
    keep: "auto",
    name: `pol-records:${ALICE}`,
    verifyWorkers: 0,
  });
  await storeOwner;
  await ctx.store.ready();

  const granted = ctx.intercept("keys", { types: [NOTE] }).store;
  const inflightWrite = granted.write({
    type: NOTE,
    key: "note-during-remount",
    to: CITY,
    body: { text: "persists before SQLite closes" },
  });
  await new Promise((resolve) => setTimeout(resolve, 5));
  const disposing = storeOwner.dispose();
  await expect(
    granted.write({
      type: NOTE,
      key: "after-closing",
      to: CITY,
      body: { text: "must reject while closing" },
    }),
  ).rejects.toThrow(/closed/);
  await disposing;

  const returnedHeader = await inflightWrite;
  expect(returnedHeader.key).toBe("note-during-remount");
  expect(writtenKeys).toEqual(["note-during-remount"]);

  await expect(
    granted.write({
      type: NOTE,
      key: "after-disposed",
      to: CITY,
      body: { text: "must reject after disposal" },
    }),
  ).rejects.toThrow(/closed/);
  expect(writtenKeys).toEqual(["note-during-remount"]);

  const reopenedOwner = ctx.use(RecordClient, {
    directory: "http://plc.test",
    dev: true,
    keep: "auto",
    name: `pol-records:${ALICE}`,
    verifyWorkers: 0,
  });
  await reopenedOwner;
  await ctx.store.ready();
  const persisted = await ctx.store.localQuery({ to: CITY, type: NOTE });
  expect(persisted.map((entry) => entry.header.key)).toContain("note-during-remount");
});

test("drains immediate in-flight SQLite write and writeAll on disposal without database-not-open errors", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-records-drain-immediate-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

  const ctx = new Context();
  onTestFinished(() => ctx.fiber.dispose());

  await ctx.use(NodeStorageService, { dir });
  await ctx.use(KeyService, { sensitive: [] });
  ctx.keys.load({ did: ALICE, signer: alice, self: selfKey(ALICE_SECRET) });

  const storeOwner = ctx.use(RecordClient, {
    directory: "http://plc.test",
    dev: true,
    keep: "auto",
    name: `pol-records:${ALICE}`,
    verifyWorkers: 0,
  });
  await storeOwner;
  await ctx.store.ready();

  const granted = ctx.intercept("keys", { types: [NOTE] }).store;
  const inflightWrite = granted.write({
    type: NOTE,
    key: "undrained-write",
    to: CITY,
    body: { text: "drains cleanly" },
  });
  const inflightBatch = granted.writeAll([
    { type: NOTE, key: "batch-1", to: CITY, body: { text: "one" } },
    { type: NOTE, key: "batch-2", to: CITY, body: { text: "two" } },
  ]);
  await storeOwner.dispose();

  await expect(inflightWrite).resolves.toMatchObject({ key: "undrained-write" });
  await expect(inflightBatch).resolves.toHaveLength(2);
  await expect(granted.writeAll([{ type: NOTE, key: "after", to: CITY, body: { text: "closed" } }])).rejects.toThrow(/closed/);

  const reopenedOwner = ctx.use(RecordClient, {
    directory: "http://plc.test",
    dev: true,
    keep: "auto",
    name: `pol-records:${ALICE}`,
    verifyWorkers: 0,
  });
  await reopenedOwner;
  await ctx.store.ready();
  const persisted = await ctx.store.localQuery({ to: CITY, type: NOTE });
  expect(persisted.map((entry) => entry.header.key).sort()).toEqual(["batch-1", "batch-2", "undrained-write"]);
});
