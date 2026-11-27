// Records that come together are taken together (records.ts, sync.ts;
// ARCHITECTURE.md "Device and host sync"): a page of an answer, or what one round of
// a comparison fetches, is checked, kept in one write, and told to whoever
// watches once, not once for each record. A record that does not check is
// left out and the others are kept; one whose signer's keys cannot be read
// now is asked for again later. With no network what was kept is all there,
// also after the page is opened again.

import { bodyCid, ResolveError, recordCid } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { type Arrival, RecordClient } from "../src/index.ts";
import { FakeIndexedDb, FakeKeyRange } from "./fake-idb.ts";
import { ALICE, alice, BOB, bob, CITY, city, type Made, make, type Rig, rig, STORE, T } from "./rig.ts";

const PUBLIC = { to: CITY, type: "ev/*" };
const EVENT = "ev/event";
const SIGNERS = [
  [alice, ALICE],
  [bob, BOB],
  [city, CITY],
] as const;
const KEYS: Record<string, string> = { [ALICE]: alice.pub, [BOB]: bob.pub, [CITY]: city.pub };
let r: Rig | undefined;
const devices: Context[] = [];

afterEach(async () => {
  await r?.stop();
  r = undefined;
  for (const device of devices.splice(0)) await device.fiber.dispose();
  vi.unstubAllGlobals();
});

/** `n` events written to the city, signed in turn by Alice, Bob and the city, oldest first. */
async function events(n: number, from = 0): Promise<Made[]> {
  const out: Made[] = [];
  for (let i = from; i < from + n; i++) {
    const [signer, did] = SIGNERS[i % 3] as (typeof SIGNERS)[number];
    out.push(await make(signer, { by: did, to: CITY, type: EVENT, key: `e${i}`, at: T + i }, { text: `event ${i}` }));
  }
  return out;
}

const arrivals = (recs: readonly Made[]): Arrival[] =>
  recs.map((m) => (m.body ? { header: m.header, body: m.body } : { header: m.header }));

/** What a device tells of its records: the calls of a watcher of everything, the records told of, and how many came in each batch. */
function watching(device: Context): { watcher: number; changed: number; batches: number[] } {
  const seen = { watcher: 0, changed: 0, batches: [] as number[] };
  device.store.watch({}, () => {
    seen.watcher += 1;
  });
  device.on("store/changed", () => {
    seen.changed += 1;
  });
  device.on("store/batch", (headers) => {
    seen.batches.push(headers.length);
  });
  return seen;
}

const count = (call: string): number => (r as Rig).calls.filter((c) => c === call).length;
const texts = async (device: Context): Promise<string[]> =>
  (await device.store.query({ ...PUBLIC, all: true })).map((h) => String(h.body?.text));
const idle = (device: Context): Promise<void> => vi.waitFor(() => expect(device.sync.status().syncing).toBe(false));
/** Bob's keys cannot be read while `down` says so, and how often they were asked for. */
function bobUnread(device: Context): { down: boolean; asked: number } {
  const keys = { down: true, asked: 0 };
  device.on(
    "store/is-key",
    (by) => {
      if (by !== BOB || !keys.down) return undefined;
      keys.asked += 1;
      return Promise.reject(new ResolveError("unavailable", "the directory cannot be reached"));
    },
    true,
  );
  return keys;
}

test("records that come together are kept and told of once: one call for each watcher whose query they are in", async () => {
  r = await rig({ storeOnly: true });
  const store = r.device.store;
  const seen = watching(r.device);
  const calls = { bob: 0, pages: 0 };
  store.watch({ by: BOB }, () => {
    calls.bob += 1;
  });
  store.watch({ type: "doc/page" }, () => {
    calls.pages += 1;
  });
  const recs = await events(30);
  expect(await store.acceptAll(arrivals(recs))).toEqual(recs.map(() => "kept"));
  expect(seen).toEqual({ watcher: 1, changed: 30, batches: [30] });
  expect(calls).toEqual({ bob: 1, pages: 0 });
  expect((await texts(r.device)).sort()).toEqual(recs.map((m) => String(m.body?.text)).sort());

  // The same page again: all of it is held, nothing changes and nobody is told.
  expect(await store.acceptAll(arrivals(recs))).toEqual(recs.map(() => "held"));
  expect(seen).toEqual({ watcher: 1, changed: 30, batches: [30] });
  // A record that comes alone is a batch of one, told of at once.
  const [alone] = await events(1, 30);
  expect(await store.accept((alone as Made).header, (alone as Made).body ?? undefined)).toBe("kept");
  expect(seen).toEqual({ watcher: 2, changed: 31, batches: [30, 1] });
  // None of it asked anything of a network.
  expect(r.calls).toEqual([]);
  expect(r.tried).toEqual([]);
});

test("a record of a batch that does not check is left out, and the others are kept", async () => {
  r = await rig({ storeOnly: true });
  const store = r.device.store;
  const seen = watching(r.device);
  const [a, b, c] = (await events(3)) as [Made, Made, Made];
  // Signed by Bob's key in Alice's name: the signature is good, the key is not hers.
  const forged = await make(bob, { by: ALICE, to: CITY, type: EVENT, key: "forged", at: T + 9 }, { text: "not alice's" });
  // Bob's header under a signature that was made over other bytes.
  const broken = { header: { ...b.header, sig: a.header.sig }, body: { text: "event 1" } };

  expect(await store.acceptAll([...arrivals([a, forged]), broken, ...arrivals([c])])).toEqual(["kept", "bad", "bad", "kept"]);
  expect(store.rejected).toBe(2);
  expect(seen).toEqual({ watcher: 1, changed: 2, batches: [2] });
  expect([a.id, forged.id, recordCid(broken.header).toString(), c.id].map((id) => store.has(id))).toEqual([true, false, false, true]);
  expect((await texts(r.device)).sort()).toEqual(["event 0", "event 2"]);
});

test("a signer whose keys cannot be read now is asked for once: their records wait, and the rest of the batch is kept", async () => {
  r = await rig({ storeOnly: true });
  const store = r.device.store;
  const keys = bobUnread(r.device);
  const seen = watching(r.device);
  const recs = await events(9);
  const mine = (m: Made): boolean => m.header.by !== BOB;

  expect(await store.acceptAll(arrivals(recs))).toEqual(recs.map((m) => (mine(m) ? "kept" : "later")));
  // Three records of Bob's in the batch, and his keys were asked for once.
  expect(keys.asked).toBe(1);
  expect(seen).toEqual({ watcher: 1, changed: 6, batches: [6] });
  expect(recs.map((m) => store.has(m.id))).toEqual(recs.map(mine));
  // Alone, such a record still fails with the reason, for whoever gave it.
  const bobs = recs.find((m) => !mine(m)) as Made;
  await expect(store.accept(bobs.header, bobs.body ?? undefined)).rejects.toBeInstanceOf(ResolveError);

  keys.down = false;
  expect(await store.acceptAll(arrivals(recs))).toEqual(recs.map((m) => (mine(m) ? "held" : "kept")));
  expect(seen).toEqual({ watcher: 2, changed: 9, batches: [6, 3] });
});

test("a first reading tells whoever watches once for each page, with every record and body of the page kept", async () => {
  r = await rig({ sync: { page: 20, live: false } });
  const recs = await events(50);
  await r.hostGets(...recs);
  const seen = watching(r.device);
  await r.device.store.query(PUBLIC);
  await vi.waitFor(() => expect(seen.changed).toBe(50));
  await idle(r.device);
  expect(count("GET zu-recs")).toBe(3);
  // Fifty records in pages of twenty: three notices, not fifty.
  expect(seen).toEqual({ watcher: 3, changed: 50, batches: [20, 20, 10] });
  expect((await texts(r.device)).sort()).toEqual(recs.map((m) => String(m.body?.text)).sort());
  // The bodies came with the pages: none was fetched by itself.
  expect(count("GET rasl")).toBe(0);
});

test("a page with records whose signer's keys cannot be read now: the rest is kept, and the set is read again until it is whole", async () => {
  r = await rig({ sync: { page: 20, live: false } });
  const keys = bobUnread(r.device);
  const recs = await events(9);
  await r.hostGets(...recs);
  await r.device.store.query(PUBLIC);
  await vi.waitFor(async () => expect(await texts((r as Rig).device)).toHaveLength(6));
  // Not whole: the set is not written down as read, and the device goes on asking for it.
  expect(r.device.store.sets()).toEqual([]);
  expect(r.device.sync.status().syncedAt).toBeUndefined();
  const asked = count("GET zu-recs");
  await vi.waitFor(() => expect(count("GET zu-recs")).toBeGreaterThan(asked));
  expect(await texts(r.device)).toHaveLength(6);

  keys.down = false;
  await vi.waitFor(async () => expect(await texts((r as Rig).device)).toHaveLength(9));
  await vi.waitFor(() => expect((r as Rig).device.store.sets().map((set) => [set.type, set.from])).toEqual([["ev/*", undefined]]));
  expect(r.device.sync.status().syncedAt).toBeDefined();
});

test("what a comparison finds missing is fetched by CID and kept together: told of once for the records, once for their bodies", async () => {
  r = await rig({ sync: { page: 20, live: false } });
  await r.hostGets(...(await events(3)));
  await r.device.store.query(PUBLIC);
  await idle(r.device);
  const more = await events(6, 3);
  await r.hostGets(...more);
  const seen = watching(r.device);
  const rasl = count("GET rasl");
  await r.device.sync.now(PUBLIC);
  // Six records and six bodies, each by its CID.
  expect(count("GET rasl") - rasl).toBe(12);
  expect(seen).toEqual({ watcher: 2, changed: 12, batches: [6, 6] });
  expect(await texts(r.device)).toHaveLength(9);
});

test("a record the stream tells of arrives alone and is told of at once", async () => {
  r = await rig();
  await r.hostGets(...(await events(2)));
  await r.device.store.query(PUBLIC);
  await vi.waitFor(() => {
    expect((r as Rig).opts.live?.size).toBe(1);
    expect((r as Rig).device.sync.status()).toMatchObject({ live: true, syncing: false });
  });
  const seen = watching(r.device);
  await r.hostGets(...(await events(1, 2)));
  await vi.waitFor(async () => expect(await texts((r as Rig).device)).toContain("event 2"));
  // The event carried the record and its body: one batch.
  expect(seen).toEqual({ watcher: 1, changed: 1, batches: [1] });
});

test("a record the stream tells of without carrying it is fetched, and told of at once", async () => {
  r = await rig({ sync: { liveCarry: false } });
  await r.hostGets(...(await events(2)));
  await r.device.store.query(PUBLIC);
  await vi.waitFor(() => {
    expect((r as Rig).opts.live?.size).toBe(1);
    expect((r as Rig).device.sync.status()).toMatchObject({ live: true, syncing: false });
  });
  const seen = watching(r.device);
  await r.hostGets(...(await events(1, 2)));
  await vi.waitFor(async () => expect(await texts((r as Rig).device)).toContain("event 2"));
  // The record, then its body: each a batch of one.
  expect(seen).toEqual({ watcher: 2, changed: 2, batches: [1, 1] });
});

test("a removal counts for the whole batch, wherever it stands in it: the body of what it removes is neither kept nor fetched", async () => {
  const posted = (key: string, at: number, text: string) => make(bob, { by: BOB, to: CITY, type: EVENT, key, at }, { text });
  const removed = (key: string, at: number, post: Made) =>
    make(bob, { by: BOB, to: CITY, type: EVENT, key, at, prev: [recordCid(post.header)] }, null);
  const early = await posted("x", T, "removed, after its removal");
  const late = await posted("y", T + 1, "removed, before its removal");
  const stays = await posted("z", T + 2, "stays");
  const earlyGone = await removed("x", T + 3, early);
  const lateGone = await removed("y", T + 4, late);

  r = await rig({ storeOnly: true });
  const store = r.device.store;
  const seen = watching(r.device);
  expect(await store.acceptAll(arrivals([earlyGone, early, late, lateGone, stays]))).toEqual(["kept", "kept", "kept", "kept", "kept"]);
  expect(seen).toEqual({ watcher: 1, changed: 5, batches: [5] });
  expect(await Promise.all([early, late, stays].map((m) => store.hasBody(m.id)))).toEqual([false, false, true]);
  // Not in the database either, and a body handed over again later is not kept.
  const bodyId = (m: Made): string => bodyCid(m.body ?? {}).toString();
  await store.keepBodies(arrivals([early, late]));
  expect(await r.db.bodiesHeld([early, late, stays].map(bodyId))).toEqual(new Set([bodyId(stays)]));
  expect(seen.batches).toEqual([5]);
  // A body for a record this device does not hold is not kept.
  const stranger = await posted("w", T + 5, "not held");
  await store.keepBodies(arrivals([stranger]));
  expect(await r.db.bodiesHeld([bodyId(stranger)])).toEqual(new Set());
  await r.stop();

  // A host that sends no bodies along: the headers of the page are all kept before any body is fetched, so
  // the body of a removed record is not asked for.
  r = await rig({ noBlocks: true, sync: { page: 20, live: false } });
  await r.hostGets(early, late, stays);
  await r.hostGets(earlyGone, lateGone);
  const bare = watching(r.device);
  expect((await r.device.store.query(PUBLIC)).map((h) => h.body?.text)).toEqual(["stays"]);
  await idle(r.device);
  expect(count("GET zu-recs")).toBe(1);
  expect(count("GET rasl")).toBe(1);
  // The page of headers, then the one body that was fetched for it.
  expect(bare.batches).toEqual([5, 1]);
  expect(await r.device.store.query({ ...PUBLIC, all: true })).toHaveLength(5);
});

test("with no network the pages that were read are all there, also when the page is opened again; the rest comes when the host is back", async () => {
  let cut = true;
  r = await rig({
    sync: { page: 20, live: false, staleMs: 3_600_000 },
    // The network goes as the second page is asked for.
    intercept: (call, url) => {
      if (!cut || call !== "GET zu-recs" || !url.searchParams.has("from")) return undefined;
      cut = false;
      (r as Rig).online(false);
      throw new TypeError("fetch failed");
    },
  });
  const recs = await events(50);
  await r.hostGets(...recs);
  const seen = watching(r.device);
  await r.device.store.query(PUBLIC);
  await vi.waitFor(() => expect((r as Rig).device.link.state).toBe("down"));
  // The first page, the newest twenty, in one notice.
  expect(seen).toEqual({ watcher: 1, changed: 20, batches: [20] });
  const newest = recs
    .slice(30)
    .map((m) => String(m.body?.text))
    .sort();
  expect((await texts(r.device)).sort()).toEqual(newest);

  // Opened again with no network: every record of that page and its body were kept.
  const again = await r.reopen();
  await vi.waitFor(() => expect(again.link.state).toBe("down"));
  expect((await texts(again)).sort()).toEqual(newest);
  expect(r.tried.filter((call) => call === "GET rasl")).toEqual([]);

  // Back: the reading goes on, one notice for each page it still had to read.
  const after = watching(again);
  r.online(true);
  await vi.waitFor(() => expect(after.changed).toBe(30), { timeout: 5_000 });
  await idle(again);
  expect(after).toEqual({ watcher: 2, changed: 30, batches: [20, 10] });
  expect(await texts(again)).toHaveLength(50);
});

/** A device with the store alone, kept in IndexedDB under `name`. */
async function onIndexedDb(name: string): Promise<Context> {
  vi.stubGlobal("IDBKeyRange", FakeKeyRange);
  const device = new Context();
  devices.push(device);
  device.on("store/is-key", async (by, pub) => KEYS[by] === pub);
  await device.plugin(RecordClient, { ...STORE, keep: "indexeddb", name });
  await device.store.ready();
  return device;
}

test("in IndexedDB a batch is one transaction over the headers and the bodies, and a store opened again reads all of it", async () => {
  const idb = new FakeIndexedDb();
  vi.stubGlobal("indexedDB", idb);
  const first = await onIndexedDb("batch");
  const recs = await events(40);
  const before = idb.transactions.length;
  expect(await first.store.acceptAll(arrivals(recs))).toEqual(recs.map(() => "kept"));
  expect(idb.writesSince(before)).toEqual([{ mode: "readwrite", stores: ["records", "bodies"] }]);
  await first.fiber.dispose();

  const again = await onIndexedDb("batch");
  expect((await texts(again)).sort()).toEqual(recs.map((m) => String(m.body?.text)).sort());
});

test("a batch whose write fails is not kept in part: nothing of it is held, nobody is told, and it can be given again", async () => {
  const idb = new FakeIndexedDb();
  vi.stubGlobal("indexedDB", idb);
  const device = await onIndexedDb("fails");
  const seen = watching(device);
  const recs = await events(12);
  idb.failNextWrite = true;
  await expect(device.store.acceptAll(arrivals(recs))).rejects.toThrow("aborted");
  expect(seen).toEqual({ watcher: 0, changed: 0, batches: [] });
  expect(recs.some((m) => device.store.has(m.id))).toBe(false);
  expect(await texts(device)).toEqual([]);
  // Nothing reached the database: a store opened on it holds none of the batch.
  const other = await onIndexedDb("fails");
  expect(await texts(other)).toEqual([]);
  await other.fiber.dispose();

  expect(await device.store.acceptAll(arrivals(recs))).toEqual(recs.map(() => "kept"));
  expect(seen).toEqual({ watcher: 1, changed: 12, batches: [12] });
  expect(await texts(device)).toHaveLength(12);
});

test("in IndexedDB the records queued together, and those settled together, are one transaction each and told of once; a write that fails leaves them as they stood", async () => {
  const idb = new FakeIndexedDb();
  vi.stubGlobal("indexedDB", idb);
  const device = await onIndexedDb("queue");
  const recs = await events(40);
  await device.store.acceptAll(arrivals(recs));
  const ids = recs.map((m) => m.id);
  const seen = watching(device);
  const one = [{ mode: "readwrite", stores: ["records", "bodies"] }];

  let before = idb.transactions.length;
  await device.store.queueAll(ids);
  expect(idb.writesSince(before)).toEqual(one);
  expect(seen).toEqual({ watcher: 1, changed: 40, batches: [40] });
  // They wait in the order given, however many were queued in the same moment.
  expect(device.store.pending().map((e) => e.id)).toEqual(ids);
  // Queued again: each keeps its place, nothing is written and nobody is told.
  before = idb.transactions.length;
  await device.store.queueAll([...ids].reverse());
  expect(idb.writesSince(before)).toEqual([]);
  expect(device.store.pending().map((e) => e.id)).toEqual(ids);
  expect(seen.batches).toEqual([40]);

  // The host's words for them all, in a write that fails: they still wait, and nobody is told.
  const words = ids.map((id, i) => [id, i === 3 ? "deny" : "ok"] as const);
  idb.failNextWrite = true;
  await expect(device.store.settleAll(words)).rejects.toThrow("aborted");
  expect(device.store.pending().map((e) => e.id)).toEqual(ids);
  expect(device.store.refused()).toEqual([]);
  expect(seen.batches).toEqual([40]);

  before = idb.transactions.length;
  await device.store.settleAll(words);
  expect(idb.writesSince(before)).toEqual(one);
  expect(seen).toEqual({ watcher: 2, changed: 80, batches: [40, 40] });
  expect(device.store.pending()).toEqual([]);
  expect(device.store.refused().map(({ entry, word }) => [entry.id, word])).toEqual([[ids[3], "deny"]]);
  await device.fiber.dispose();

  // A store opened on the same database reads how each of them stands.
  const again = await onIndexedDb("queue");
  expect(again.store.pending()).toEqual([]);
  expect(again.store.refused().map(({ entry, word }) => [entry.id, word])).toEqual([[ids[3], "deny"]]);
  expect(await texts(again)).toHaveLength(39);
});

test("another page of the device hears of a batch once and reads all of it", async () => {
  vi.stubGlobal("indexedDB", new FakeIndexedDb());
  const one = await onIndexedDb("tabs");
  const two = await onIndexedDb("tabs");
  const seen = watching(two);
  const recs = await events(25);
  await one.store.acceptAll(arrivals(recs));
  await vi.waitFor(() => expect(seen.changed).toBe(25));
  expect(seen).toEqual({ watcher: 1, changed: 25, batches: [25] });
  expect((await texts(two)).sort()).toEqual(recs.map((m) => String(m.body?.text)).sort());
});
