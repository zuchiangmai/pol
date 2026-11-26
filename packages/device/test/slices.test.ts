// The record store keeps in memory the part of the records that was asked
// for, not all of them (records.ts "What is held in memory"): a store opened
// on a database that holds many records reads the CIDs, and then only the
// part a question is about; what it answers, signs and keeps from there is
// what a store with every record in memory would. A database kept in the
// first shape (headers by CID alone) is brought to the indexed one once.

import { bodyCid, encode, recordCid } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MemoryDb, RecordClient, type RecordQuery } from "../src/index.ts";
import { FakeIndexedDb, FakeKeyRange } from "./fake-idb.ts";
import { ALICE, alice, BOB, bob, CITY, type Made, make, type Rig, rig, STORE, T } from "./rig.ts";

const NOTE = "pol/note";
const TALLY = "pol/tally";
let r: Rig;

beforeEach(async () => {
  r = await rig({ storeOnly: true });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await r.stop();
});

const arrivals = (recs: readonly Made[]) => recs.map((m) => (m.body ? { header: m.header, body: m.body } : { header: m.header }));
const bobs = (type: string, n: number, from = 0): Promise<Made[]> =>
  Promise.all(
    Array.from({ length: n }, (_, i) => make(bob, { by: BOB, type, key: `k${from + i}`, at: T + from + i, to: CITY }, { n: from + i })),
  );
const write = (type: string, key: string, text: string, at: number) =>
  r.granted([NOTE, TALLY], (store) => store.write({ type, key, body: { text }, at, to: CITY }));
const memory = (): MemoryDb => {
  if (!(r.db instanceof MemoryDb)) throw new Error("the rig keeps its records in memory");
  return r.db;
};

test("a store opened again reads the records still to be delivered, then only the part a question is about", async () => {
  const notes = await bobs(NOTE, 30);
  const tallies = await bobs(TALLY, 20);
  await r.device.store.acceptAll(arrivals([...notes, ...tallies]));
  await write(NOTE, "mine", "waits for the host", T);
  await write(NOTE, "mine too", "waits for the host", T + 1);

  const db = memory();
  db.read = 0;
  const store = (await r.reopen()).store;
  await store.ready();
  // Only the two records whose delivery is not settled were read; the others are known by their CIDs.
  expect(db.read).toBe(2);
  expect(store.pending().map((e) => e.key)).toEqual(["mine", "mine too"]);
  const tally = tallies[0] as Made;
  expect(store.has(tally.id)).toBe(true);
  expect(store.entry(tally.id)).toBeUndefined();

  expect(await store.query({ by: BOB, type: NOTE })).toHaveLength(30);
  expect(db.read).toBe(32);
  // What is in memory answers again, and answers a narrower question, without another reading.
  expect(await store.query({ by: BOB, type: NOTE })).toHaveLength(30);
  expect(await store.query({ by: BOB, type: NOTE, key: "k3" })).toHaveLength(1);
  expect(await store.items({ by: BOB, type: NOTE })).toHaveLength(30);
  expect(db.read).toBe(32);
  // The other type was never read until it is asked for; a record of it alone is read by its CID.
  expect((await store.entryOf(tally.id))?.type).toBe(TALLY);
  expect(db.read).toBe(33);
  expect(await store.query({ type: TALLY })).toHaveLength(20);
  expect(db.read).toBe(53);
});

test("a store with a part of the records in memory answers as one with all of them does", async () => {
  await write(NOTE, "a", "first", T);
  await write(NOTE, "a", "second", T + 1);
  await write(NOTE, "b", "stays", T + 2);
  await write(NOTE, "c", "goes", T + 3);
  await r.granted([NOTE], (s) => s.remove({ type: NOTE, key: "c", to: CITY, at: T + 4 }));
  await write(TALLY, "a", "another type", T + 5);
  const theirs = await bobs(NOTE, 5, 10);
  await r.device.store.acceptAll(arrivals(theirs));

  const asked: RecordQuery[] = [
    { type: NOTE },
    { type: NOTE, all: true },
    { type: "pol/*" },
    { by: ALICE },
    { by: ALICE, type: NOTE, key: "a" },
    { by: ALICE, type: NOTE, key: "c", all: true },
    { to: CITY, type: NOTE },
    { key: "a" },
    {},
  ];
  const answers = async (store: RecordClient): Promise<string[][]> => {
    const out: string[][] = [];
    for (const q of asked) out.push((await store.query(q)).map((rec) => `${rec.cid.toString()} ${String(rec.body?.text ?? rec.body?.n)}`));
    return out;
  };
  const whole = await answers(r.device.store);
  expect(whole[0]).toHaveLength(7);
  // Each question alone, on a store that has read nothing yet: the narrowest part is read each time.
  for (const [i, q] of asked.entries()) {
    const store = (await r.reopen()).store;
    expect((await store.query(q)).map((rec) => `${rec.cid.toString()} ${String(rec.body?.text ?? rec.body?.n)}`)).toEqual(whole[i]);
  }
  // And all of them one after another, as parts add up in memory.
  expect(await answers((await r.reopen()).store)).toEqual(whole);
});

test("a record signed on a store that has read nothing follows what the path holds and what this key signed", async () => {
  const first = await write(NOTE, "a", "first", T);
  const second = await write(NOTE, "a", "second", T + 1);
  await write(TALLY, "far", "signed with a later time", T + 50);
  expect(second.prev.map(String)).toEqual([recordCid(first).toString()]);

  await r.reopen();
  // The path's record is read from the database, so the new one lists it and comes after it.
  const third = await write(NOTE, "a", "third", T);
  expect(third.prev.map(String)).toEqual([recordCid(second).toString()]);
  expect(Number(third.at)).toBe(T + 51);
  expect((await r.device.store.query({ type: NOTE, key: "a" })).map((rec) => rec.body?.text)).toEqual(["third"]);
});

test("a removal that arrives on a store that has read nothing drops the body it follows, unless another record names it", async () => {
  const same = { text: "one body, two records" };
  const own = { text: "a body of its own" };
  const x = await make(bob, { by: BOB, type: NOTE, key: "x", at: T, to: CITY }, same);
  const y = await make(bob, { by: BOB, type: NOTE, key: "y", at: T + 1, to: CITY }, same);
  const z = await make(bob, { by: BOB, type: NOTE, key: "z", at: T + 2, to: CITY }, own);
  await r.device.store.acceptAll(arrivals([x, y, z]));
  const db = memory();

  let store = (await r.reopen()).store;
  const goneX = await make(bob, { by: BOB, type: NOTE, key: "x", at: T + 3, to: CITY, prev: [recordCid(x.header)] }, null);
  expect(await store.acceptAll(arrivals([goneX]))).toEqual(["kept"]);
  // `y` still names the body: the database is asked which kept records name it, in memory or not.
  expect(await db.body(bodyCid(same).toString())).toBeDefined();
  expect(await store.isRemoved(x.id)).toBe(true);
  expect(await store.isRemoved(y.id)).toBe(false);

  store = (await r.reopen()).store;
  const goneZ = await make(bob, { by: BOB, type: NOTE, key: "z", at: T + 4, to: CITY, prev: [recordCid(z.header)] }, null);
  expect(await store.acceptAll(arrivals([goneZ]))).toEqual(["kept"]);
  expect(await db.body(bodyCid(own).toString())).toBeUndefined();
  // The body of a removed record is not kept again, however it arrives: the removal is found at its path.
  store = (await r.reopen()).store;
  await store.keepBody(z.header, own);
  expect(await db.body(bodyCid(own).toString())).toBeUndefined();
  expect((await store.query({ by: BOB, type: NOTE })).map((rec) => rec.header.key)).toEqual(["y"]);
});

test("a database kept as headers by CID alone is given its indexes once, and what does not read as a header is left out", async () => {
  const notes = await bobs(NOTE, 6);
  const tallies = await bobs(TALLY, 4);
  const mine = await make(alice, { by: ALICE, type: NOTE, key: "queued", at: T, to: CITY }, { text: "was waiting" });
  const idb = new FakeIndexedDb();
  idb.seedV1("old", [
    ...[...notes, ...tallies].map((m) => ({ cid: m.id, header: encode(m.header) })),
    { cid: mine.id, header: encode(mine.header), delivery: "pending", queued: 7 },
    { cid: "bafynotaheader", header: new Uint8Array([1, 2, 3]) },
    // Bytes that are a header, kept under a CID that is not theirs.
    { cid: "bafywrongname", header: encode((notes[0] as Made).header) },
  ]);
  vi.stubGlobal("indexedDB", idb);
  vi.stubGlobal("IDBKeyRange", FakeKeyRange);
  const device = new Context();
  device.on("store/is-key", async () => true);
  await device.plugin(RecordClient, { ...STORE, keep: "indexeddb", name: "old" });
  const store = device.store;
  await store.ready();
  try {
    expect(store.has((notes[0] as Made).id)).toBe(true);
    expect(store.has("bafynotaheader")).toBe(false);
    expect(store.has("bafywrongname")).toBe(false);
    expect(store.pending().map((e) => [e.key, e.queued])).toEqual([["queued", 7]]);
    const before = idb.rowsRead;
    expect((await store.query({ by: BOB, type: TALLY })).map((rec) => rec.header.key).sort()).toEqual(["k0", "k1", "k2", "k3"]);
    // The index gave the four records of the part, not the eleven kept.
    expect(idb.rowsRead - before).toBe(4);
    expect(await store.query({ type: NOTE, all: true })).toHaveLength(7);
  } finally {
    await device.fiber.dispose();
  }
});

/** A device with the store alone, kept in the stand-in IndexedDB under `name`. */
async function onIndexedDb(name: string): Promise<Context> {
  const device = new Context();
  device.on("store/is-key", async () => true);
  await device.plugin(RecordClient, { ...STORE, keep: "indexeddb", name });
  return device;
}

test("the database is opened at the version it is kept at, and a later one is used as it is", async () => {
  const idb = new FakeIndexedDb();
  vi.stubGlobal("indexedDB", idb);
  vi.stubGlobal("IDBKeyRange", FakeKeyRange);
  const notes = await bobs(NOTE, 3);
  let device = await onIndexedDb("later");
  await device.store.acceptAll(arrivals(notes));
  // A new database: asked for as it is first, found below this shape, then brought to it by number.
  expect(idb.opened.map((o) => o.version)).toEqual([undefined, 2]);
  await device.fiber.dispose();

  // A later page brought it further, adding to it. This code names no version, so the browser opens it.
  idb.raise("later", 5);
  idb.opened.length = 0;
  device = await onIndexedDb("later");
  try {
    await device.store.ready();
    expect(idb.opened.map((o) => o.version)).toEqual([undefined]);
    expect((await device.store.query({ by: BOB, type: NOTE })).map((rec) => rec.header.key).sort()).toEqual(["k0", "k1", "k2"]);
    expect(await device.store.acceptAll(arrivals(await bobs(NOTE, 1, 9)))).toEqual(["kept"]);
  } finally {
    await device.fiber.dispose();
  }
});

test("a page from before the indexed shape asks for version 1 by number, and is refused once the database is at 2", async () => {
  // This is the one step that cannot be taken back: after a device has opened its records with this code, the
  // page that came before it cannot open them. The test keeps the fact in view; `connect` is why no later step
  // repeats it.
  const idb = new FakeIndexedDb();
  vi.stubGlobal("indexedDB", idb);
  vi.stubGlobal("IDBKeyRange", FakeKeyRange);
  const device = await onIndexedDb("cliff");
  await device.store.ready();
  await device.fiber.dispose();
  const asBefore = idb.open("cliff", 1);
  const refused = await new Promise<string>((resolve) => {
    asBefore.onsuccess = () => resolve("opened");
    asBefore.onerror = () => resolve((asBefore.error as Error).name);
  });
  expect(refused).toBe("VersionError");
});
