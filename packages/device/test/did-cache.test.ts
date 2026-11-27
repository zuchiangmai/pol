// The device's one DID resolver (did-cache.ts): the store makes it, keeps what it reads in IndexedDB for the device
// (not for one account), and a page opened again, or one whose directory is down, checks records with it.

import { MemoryDirectory } from "@pol/devdir";
import {
  bodyCid,
  createGenesis,
  type Header,
  type KeptDid,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  type Signer,
  secretKeySigner,
  signRecord,
  type ValueMap,
} from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { DID_DB, didCacheField, IndexedDidStore } from "../src/did-cache.ts";
import { RecordClient } from "../src/index.ts";
import { FakeIndexedDb, FakeKeyRange } from "./fake-idb.ts";

const DIR = "http://dir.test";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const T = Date.now() - 60_000;

afterEach(() => {
  vi.unstubAllGlobals();
});

async function world(n: number) {
  const directory = new MemoryDirectory(() => T - 3_600_000);
  const people: { did: string; signer: Signer }[] = [];
  for (let i = 0; i < n; i++) {
    const signer = secretKeySigner(randomSecretKey());
    const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
    expect(directory.submit(did, op)).toBeUndefined();
    people.push({ did, signer });
  }
  const asked: string[] = [];
  let down = false;
  const idb = new FakeIndexedDb();
  vi.stubGlobal("indexedDB", idb);
  vi.stubGlobal("IDBKeyRange", FakeKeyRange);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    asked.push(
      String(input)
        .slice(DIR.length)
        .replace(/did:zu:\w+/, "<did>"),
    );
    if (down) throw new TypeError("fetch failed");
    return directory.handler(new Request(String(input), init));
  });
  const records = async (key: string, at: number, who = people): Promise<{ header: Header; body: ValueMap }[]> =>
    Promise.all(
      who.map(async (p, i) => {
        const body = { text: key };
        const header = await signRecord({ by: p.did, to: CITY, type: "ev/join", key, at: at + i, body: bodyCid(body) }, p.signer);
        return { header, body };
      }),
    );
  /** A page with the store of one account; `did` sets the resolver's times. */
  const page = async (name: string, did: Record<string, number> = {}): Promise<Context> => {
    const ctx = new Context();
    await ctx.plugin(RecordClient, { directory: DIR, dev: false, keep: "indexeddb", name, did: didCacheField(did) });
    await ctx.store.ready();
    return ctx;
  };
  /** Until what the resolver read is written. */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
  /** What the device kept is made `ms` older, as if the page had been closed that long. */
  const age = async (ms: number): Promise<void> => {
    const kept = new IndexedDidStore();
    for (const p of people) {
      const row = (await kept.get(p.did)) as KeptDid | undefined;
      if (row) await kept.put({ ...row, fetchedAt: row.fetchedAt - ms });
    }
  };
  return {
    people,
    asked,
    idb,
    records,
    page,
    settled,
    age,
    set down(value: boolean) {
      down = value;
    },
  };
}

test("what the device read is kept for the device: a page opened again, for another account, asks nothing in ttlMs (30 minutes)", async () => {
  const w = await world(4);
  const first = await w.page("pol-records:alice");
  expect(await first.store.acceptAll(await w.records("a", T))).toEqual(["kept", "kept", "kept", "kept"]);
  expect(w.asked).toEqual(Array(4).fill("/<did>/log/audit"));
  await w.settled();
  // One write for the four, in the device's own database.
  expect(w.idb.opened.filter((o) => o.name === DID_DB)).toHaveLength(1);
  expect(w.idb.transactions.filter((t) => t.mode === "readwrite" && t.stores.includes("dids"))).toHaveLength(1);
  await first.fiber.dispose();

  const again = await w.page("pol-records:bob");
  expect(await again.store.acceptAll(await w.records("b", T + 10))).toEqual(["kept", "kept", "kept", "kept"]);
  expect(w.asked).toHaveLength(4);
});

test("past ttlMs the directory says whether a log changed (/log/last), and a log is read again only when it did", async () => {
  const w = await world(3);
  const first = await w.page("one");
  await first.store.acceptAll(await w.records("a", T));
  await w.settled();
  await first.fiber.dispose();
  await w.age(40 * 60_000);
  const later = await w.page("one");
  expect(await later.store.acceptAll(await w.records("b", T + 10))).toEqual(["kept", "kept", "kept"]);
  expect(w.asked.slice(3)).toEqual(Array(3).fill("/<did>/log/last"));
});

test("offline: a page opened again with the directory down checks records of people it read before, and holds the others", async () => {
  const w = await world(3);
  const first = await w.page("one");
  await first.store.acceptAll(await w.records("a", T, w.people.slice(0, 2)));
  await w.settled();
  await first.fiber.dispose();
  await w.age(40 * 60_000);
  w.down = true;
  const offline = await w.page("one");
  // The two read before are kept; the third is checked again later, not refused.
  expect(await offline.store.acceptAll(await w.records("b", T + 10))).toEqual(["kept", "kept", "later"]);
  // The signers' keys were asked for together, once each; once the directory could not be reached, not again.
  expect(w.asked.slice(2).sort()).toEqual(["/<did>/log/audit", "/<did>/log/last", "/<did>/log/last"]);
});

test("the store's `did` field: times within their limits, nothing else", () => {
  expect(didCacheField(undefined)).toEqual({ ttlMs: 1_800_000, maxStaleMs: 86_400_000, maxStaleAuthMs: 3_600_000, timeoutMs: 5_000 });
  expect(didCacheField({ ttlMs: 0 })).toMatchObject({ ttlMs: 0 });
  expect(() => didCacheField({ ttlMs: -1 })).toThrow(/ttlMs/);
  expect(() => didCacheField({ ttl: 1 })).toThrow(/unknown field ttl/);
  expect(() => didCacheField([])).toThrow();
});

test("the IndexedDB store drops what was not read again for 30 days when it opens", async () => {
  const idb = new FakeIndexedDb();
  vi.stubGlobal("indexedDB", idb);
  vi.stubGlobal("IDBKeyRange", FakeKeyRange);
  const kept = (did: string, fetchedAt: number) => ({
    v: 1 as const,
    did,
    directory: DIR,
    fetchedAt,
    keys: [],
    handles: [],
    services: {},
    active: true,
    removedAt: [],
  });
  const first = new IndexedDidStore();
  await first.put(kept("did:zu:old", Date.now() - 31 * 86_400_000));
  await first.put(kept("did:zu:new", Date.now()));
  first.close();
  const second = new IndexedDidStore();
  expect(await second.get("did:zu:new")).toMatchObject({ did: "did:zu:new" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(await second.get("did:zu:old")).toBeUndefined();
});
