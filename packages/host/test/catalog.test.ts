import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  bodyCid,
  type Cid,
  compareRecent,
  encode,
  fromHex,
  type Header,
  type Held,
  HOLD_BACK_MS,
  recordCid,
  secretKeySigner,
  signRecord,
  toHex,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createHandler, diffSet, HOST_DB_FILE, query, Storage, staticKeys } from "../src/index.ts";

const key = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const OTHER = "did:zu:otherotherotherotherothe";
const T = 1794528000000;
const person = (i: number) => `did:zu:${String.fromCharCode(97 + i).repeat(24)}`;

let root: string;
let storage: Storage;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pol-catalog-"));
  storage = new Storage(root);
});

afterEach(() => {
  storage.close();
  rmSync(root, { recursive: true, force: true });
});

async function keep(s: Storage, by: string, type: string, k: string, at: number, to: string | undefined = CITY): Promise<Header> {
  const body: ValueMap = { k, by };
  const h = await signRecord({ by, type, key: k, at, body: bodyCid(body), ...(to ? { to } : {}) }, key);
  const store = s.person(by);
  store.put(recordCid(h), encode(h), h);
  store.putBody(h.body as Cid, encode(body));
  return h;
}

async function city(s: Storage): Promise<Header[]> {
  const all: Header[] = [];
  for (let p = 0; p < 5; p++) {
    for (let i = 0; i < 7; i++) all.push(await keep(s, person(p), "ev/join", `j${i}`, T + i * 10 + p));
    all.push(await keep(s, person(p), "ev/event", `e${p}`, T + 500 + p));
    all.push(await keep(s, person(p), "live/idea", "i", T + 600));
    all.push(await keep(s, person(p), "ev/join", "far", T + 700 + p, OTHER));
    all.push(await keep(s, person(p), "clock/run", "r", T + 800 + p, undefined));
  }
  return all;
}

function pages(s: Storage, q: Parameters<typeof query>[1]): Header[] {
  const out: Header[] = [];
  let from: string | undefined;
  do {
    const a = query(s, { ...q, all: true, ...(from ? { from } : {}) });
    out.push(...a.recs);
    from = typeof a.next === "string" ? a.next : undefined;
  } while (from);
  return out;
}

function markDerivedUnfilled(dir: string): void {
  const db = new DatabaseSync(join(dir, HOST_DB_FILE));
  db.exec("update meta set v = 'no' where k = 'filled'");
  db.close();
}

const recent = (hs: Header[]) =>
  hs
    .map((header): Held => ({ cid: recordCid(header), header }))
    .sort(compareRecent)
    .map((r) => r.cid.toString());
const ids = (hs: Header[]) => hs.map((h) => recordCid(h).toString());

describe("queries across people", () => {
  test("a type, a class and a type with a key, written to one city, page by page in the order of answers", async () => {
    const all = await city(storage);
    const want = (f: (h: Header) => boolean) => recent(all.filter(f));
    expect(ids(pages(storage, { to: CITY, type: "ev/join", n: 4 }))).toEqual(want((h) => h.type === "ev/join" && h.to === CITY));
    expect(ids(pages(storage, { to: CITY, type: "ev/*", n: 3 }))).toEqual(want((h) => h.type.startsWith("ev/") && h.to === CITY));
    expect(ids(pages(storage, { type: "ev/join", n: 5 }))).toEqual(want((h) => h.type === "ev/join"));
    expect(ids(pages(storage, { to: CITY, type: "ev/join", key: "j3" }))).toEqual(
      want((h) => h.type === "ev/join" && h.to === CITY && h.key === "j3"),
    );
    expect(ids(pages(storage, { to: CITY, type: "ev/join", since: T + 20, until: T + 50 }))).toEqual(
      want((h) => h.type === "ev/join" && h.to === CITY && Number(h.at) >= T + 20 && Number(h.at) < T + 50),
    );
  });

  test("bodies come with the page, and a cursor from the answer goes on where it stopped", async () => {
    await city(storage);
    const first = query(storage, { to: CITY, type: "ev/event", all: true, n: 2 });
    expect(first.recs).toHaveLength(2);
    const blocks = first.blocks as ValueMap;
    for (const h of first.recs) expect(blocks[(h.body as Cid).toString()]).toEqual({ k: h.key, by: h.by });
    const second = query(storage, { to: CITY, type: "ev/event", all: true, n: 2, from: first.next as string });
    expect(ids(second.recs).some((id) => ids(first.recs).includes(id))).toBe(false);
  });

  test("a set across people to compare is the same set as every person's items put together", async () => {
    await city(storage);
    const fromStores = storage.stores().flatMap((s) => s.items({ to: CITY, type: "ev/join" }));
    const set = diffSet(storage, { to: CITY, type: "ev/join" });
    expect(set.size).toBe(fromStores.length);
  });

  test("a city's public data, the city's own records among them, is answered from the catalog with no `by` (zumind 0158)", async () => {
    const card = await keep(storage, CITY, "pol/city", "card", T + 1);
    const cityEvent = await keep(storage, CITY, "ev/event", "c1", T + 2);
    const first = await keep(storage, person(0), "ev/event", "e0", T + 3);
    const body: ValueMap = { k: "e0", by: person(0), v: 2 };
    const second = await signRecord(
      { by: person(0), to: CITY, type: "ev/event", key: "e0", at: T + 4, prev: [recordCid(first)], body: bodyCid(body) },
      key,
    );
    storage.person(person(0)).put(recordCid(second), encode(second), second);
    storage.person(person(0)).putBody(second.body as Cid, encode(body));
    const signup = await keep(storage, person(1), "ev/join", "j", T + 5);
    const idea = await keep(storage, person(2), "live/idea", "i", T + 6);
    await keep(storage, person(2), "ev/event", "far", T + 7, OTHER);
    await keep(storage, person(3), "ev/event", "none", T + 8, "");

    expect(ids(pages(storage, { to: CITY, type: "ev/*", n: 2 }))).toEqual(recent([cityEvent, first, second, signup]));
    expect(ids(query(storage, { to: CITY, type: "ev/*" }).recs)).toEqual(recent([cityEvent, second, signup]));
    expect(ids(pages(storage, { to: CITY, type: "live/idea" }))).toEqual(ids([idea]));
    expect(ids(pages(storage, { by: CITY }))).toEqual(recent([card, cityEvent]));
    const set = diffSet(storage, { to: CITY, type: "ev/*" });
    const items = Array.from({ length: set.size }, (_, i) => toHex(set.id(i)));
    expect(items.sort()).toEqual([cityEvent, first, second, signup].map((h) => toHex(recordCid(h).digest)).sort());
    expect(existsSync(join(root, "cities"))).toBe(false);
    const res = await createHandler({ storage, keys: staticKeys({}) })(new Request(`http://host.test/.well-known/pol-log?to=${CITY}`));
    expect(res.status).toBe(404);
  });

  test("a record by CID, whoever wrote it; a body by CID", async () => {
    const all = await city(storage);
    const h = all[17] as Header;
    expect(storage.lookup(recordCid(h).toString())).toEqual(h);
    expect(storage.find(recordCid(h))?.store.did).toBe(h.by);
    expect(storage.block(h.body as Cid)).toEqual(encode({ k: h.key, by: h.by }));
    expect(storage.lookup(recordCid({ ...h, key: "nobody" } as Header).toString())).toBeUndefined();
  });

  test("main table `current` serves live range and cursor queries without `all`, handling updates, tombstones, and out-of-order `prev`", async () => {
    const v1 = await keep(storage, person(0), "ev/event", "k1", T + 10);
    const v2Body: ValueMap = { k: "k1", by: person(0), rev: 2 };
    const v2 = await signRecord(
      { by: person(0), to: CITY, type: "ev/event", key: "k1", at: T + 20, prev: [recordCid(v1)], body: bodyCid(v2Body) },
      key,
    );
    storage.person(person(0)).put(recordCid(v2), encode(v2), v2);
    storage.person(person(0)).putBody(v2.body as Cid, encode(v2Body));

    const delTarget = await keep(storage, person(1), "ev/event", "gone", T + 30);
    const tombstone = await signRecord(
      { by: person(1), to: CITY, type: "ev/event", key: "gone", at: T + 40, prev: [recordCid(delTarget)], body: null },
      key,
    );
    storage.person(person(1)).put(recordCid(tombstone), encode(tombstone), tombstone);

    const k2a = await keep(storage, person(2), "ev/event", "k2", T + 50);
    const k2b = await keep(storage, person(2), "ev/event", "k2", T + 50);
    const altBody: ValueMap = { k: "k2", by: person(2), alt: true };
    const k2Alt = await signRecord({ by: person(2), to: CITY, type: "ev/event", key: "k2", at: T + 50, body: bodyCid(altBody) }, key);
    storage.person(person(2)).put(recordCid(k2Alt), encode(k2Alt), k2Alt);
    storage.person(person(2)).putBody(k2Alt.body as Cid, encode(altBody));
    void k2b;

    const k3 = await keep(storage, person(3), "ev/join", "k3", T + 60);

    const expectedK2 = recordCid(k2Alt).compare(recordCid(k2a)) > 0 ? k2Alt : k2a;
    const out: Header[] = [];
    let cursor: string | undefined;
    do {
      const page = query(storage, { to: CITY, type: "ev/*", n: 1, ...(cursor ? { from: cursor } : {}) });
      out.push(...page.recs);
      cursor = typeof page.next === "string" ? page.next : undefined;
    } while (cursor);
    expect(ids(out)).toEqual(recent([v2, expectedK2, k3]));

    const ranged = query(storage, { to: CITY, type: "ev/*", since: T + 25, until: T + 65 });
    expect(ids(ranged.recs)).toEqual(recent([expectedK2, k3]));

    expect(ids(query(storage, { by: person(0), type: "ev/*" }).recs)).toEqual([recordCid(v2).toString()]);
    expect(ids(query(storage, { by: person(1), type: "ev/*" }).recs)).toEqual([]);
  });

  test("withholds future-dated records past 5m from current and ?all queries until exact release_at, across cold reopen and rebuild", async () => {
    let now = T;
    storage.close();
    storage = new Storage(root, { now: () => now });

    const present = await keep(storage, person(0), "ev/event", "present", now);
    const activeTarget = await keep(storage, person(1), "ev/event", "mutable", now + 1);
    const futureAt = now + 10 * 60_000;
    const releaseAt = futureAt - HOLD_BACK_MS;

    const futureFresh: Header[] = [];
    for (let i = 0; i < 3; i++) {
      futureFresh.push(await keep(storage, person(2), "ev/event", `f${i}`, futureAt));
    }
    const replaceBody: ValueMap = { k: "mutable", by: person(1), next: true };
    const futureReplace = await signRecord(
      {
        by: person(1),
        to: CITY,
        type: "ev/event",
        key: "mutable",
        at: futureAt,
        prev: [recordCid(activeTarget)],
        body: bodyCid(replaceBody),
      },
      key,
    );
    storage.person(person(1)).put(recordCid(futureReplace), encode(futureReplace), futureReplace);
    storage.person(person(1)).putBody(futureReplace.body as Cid, encode(replaceBody));

    const futureRemove = await signRecord(
      { by: person(0), to: CITY, type: "ev/event", key: "present", at: futureAt, prev: [recordCid(present)], body: null },
      key,
    );
    storage.person(person(0)).put(recordCid(futureRemove), encode(futureRemove), futureRemove);

    const allStored = [present, activeTarget, ...futureFresh, futureReplace, futureRemove];
    const syncItems = diffSet(storage, { to: CITY, type: "ev/event" });
    expect(syncItems.size).toBe(allStored.length);
    for (const h of allStored) {
      expect(storage.block(recordCid(h))).toEqual(encode(h));
      if (h.body !== null) expect(storage.block(h.body)).toBeDefined();
    }

    expect(storage.catalog.earliestHeldBackReleaseAt()).toBe(releaseAt);
    expect(ids(query(storage, { to: CITY, type: "ev/event", n: 2 }).recs)).toEqual(recent([present, activeTarget]));
    expect(ids(pages(storage, { to: CITY, type: "ev/event", n: 2 }))).toEqual(recent([present, activeTarget]));

    now = releaseAt - 1;
    expect(ids(query(storage, { to: CITY, type: "ev/event" }).recs)).toEqual(recent([present, activeTarget]));
    expect(ids(pages(storage, { to: CITY, type: "ev/event" }))).toEqual(recent([present, activeTarget]));

    storage.close();
    storage = new Storage(root, { now: () => now });
    expect(storage.catalog.clean).toBe(true);
    expect(storage.catalog.earliestHeldBackReleaseAt()).toBe(releaseAt);
    expect(ids(query(storage, { to: CITY, type: "ev/event" }).recs)).toEqual(recent([present, activeTarget]));

    storage.close();
    markDerivedUnfilled(root);
    storage = new Storage(root, { now: () => now });
    expect(storage.catalog.earliestHeldBackReleaseAt()).toBe(releaseAt);
    expect(ids(query(storage, { to: CITY, type: "ev/event" }).recs)).toEqual(recent([present, activeTarget]));

    const releasedIds: string[] = [];
    storage.onReleased((_h, cid) => releasedIds.push(cid.toString()));
    const versionBefore = storage.catalog.version(CITY, "ev/event");

    now = releaseAt;
    expect(ids(query(storage, { to: CITY, type: "ev/event" }).recs)).toEqual(recent([...futureFresh, futureReplace]));
    expect(ids(pages(storage, { to: CITY, type: "ev/event" }))).toEqual(recent(allStored));
    expect(storage.catalog.earliestHeldBackReleaseAt()).toBeUndefined();
    expect(storage.catalog.version(CITY, "ev/event")).toBeGreaterThan(versionBefore);
    expect(releasedIds.sort()).toEqual([...futureFresh, futureReplace, futureRemove].map((h) => recordCid(h).toString()).sort());
  });
});

describe("whole again", () => {
  test("after a clean close the catalog is kept; after a host that did not close, or without the file, it is filled again", async () => {
    const all = await city(storage);
    const count = () => pages(storage, { type: "ev/join" }).length + pages(storage, { type: "live/idea" }).length;
    const before = count();
    expect(before).toBe(all.filter((h) => h.type === "ev/join" || h.type === "live/idea").length);

    storage.close();
    storage = new Storage(root);
    expect(storage.catalog.clean).toBe(true);
    expect(count()).toBe(before);

    await keep(storage, person(9), "live/idea", "late", T + 900);
    const crashed = storage;
    storage = new Storage(root);
    expect(storage.catalog.clean).toBe(false);
    expect(count()).toBe(before + 1);
    crashed.close();

    storage.close();
    markDerivedUnfilled(root);
    storage = new Storage(root);
    expect(storage.catalog.clean).toBe(false);
    expect(count()).toBe(before + 1);
  });

  test("a version per city and type moves when a record or its body arrives, and only then", async () => {
    const v = () => storage.catalog.version(CITY, "city/role");
    const all = () => storage.catalog.version(CITY, "city/*");
    expect([v(), all()]).toEqual([0, 0]);
    const body: ValueMap = { kind: "resident" };
    const h = await signRecord({ by: person(1), to: CITY, type: "city/role", key: "join", at: T, body: bodyCid(body) }, key);
    const store = storage.person(person(1));
    store.put(recordCid(h), encode(h), h);
    expect([v(), all()]).toEqual([1, 1]);
    await keep(storage, person(1), "ev/join", "x", T);
    expect([v(), all()]).toEqual([1, 1]);
    store.putBody(h.body as Cid, encode(body));
    expect([v(), all()]).toEqual([2, 2]);
    await keep(storage, person(1), "city/invite", "y", T);
    expect(v()).toBe(2);
    expect(all()).toBeGreaterThan(2);
    expect(storage.holders({ to: CITY, type: "city/role" }).map((s) => s.did)).toEqual([person(1)]);
  });

  test("a city's version moves when a record it holds is removed or replaced by one that does not name it", async () => {
    const v = (to: string) => storage.catalog.version(to, "ev/join");
    const next = async (key_: string, prev: Header, at: number, to?: string, body: ValueMap | null = null) => {
      const h = await signRecord(
        { by: person(1), type: "ev/join", key: key_, at, prev: [recordCid(prev)], body: body && bodyCid(body), ...(to ? { to } : {}) },
        key,
      );
      storage.person(person(1)).put(recordCid(h), encode(h), h);
    };
    const gone = await keep(storage, person(1), "ev/join", "gone", T);
    const moved = await keep(storage, person(1), "ev/join", "moved", T);
    const kept = await keep(storage, person(1), "ev/join", "kept", T, OTHER);
    let before = v(CITY);
    await next("gone", gone, T + 10);
    expect(v(CITY)).toBeGreaterThan(before);
    before = v(CITY);
    await next("moved", moved, T + 10, OTHER, { k: "moved" });
    expect(v(CITY)).toBeGreaterThan(before);
    before = v(CITY);
    await next("kept", kept, T + 10, OTHER);
    expect(v(CITY)).toBe(before);
  });

  test("dids() and catalog rebuild ignore stray non-directory files under actors/", async () => {
    await keep(storage, person(1), "ev/join", "x", T);
    mkdirSync(join(root, "actors"), { recursive: true });
    writeFileSync(join(root, "actors", "stray.sqlite"), "");
    expect(storage.dids()).toEqual([person(1)]);
    storage.close();
    markDerivedUnfilled(root);
    storage = new Storage(root);
    expect(storage.dids()).toEqual([person(1)]);
  });

  test("Storage keeps a single open SQLite connection across many PersonStore views and closes cleanly", async () => {
    storage.close();
    storage = new Storage(root, { maxOpenStores: 3 });
    for (let p = 0; p < 12; p++) {
      await keep(storage, person(p), "ev/event", `e${p}`, T + p);
      expect(storage.openCount()).toBe(1);
    }
    const heldRefs = storage.stores();
    expect(heldRefs).toHaveLength(12);
    expect(storage.openCount()).toBe(1);
    for (const s of heldRefs) {
      expect(s.items({})).toHaveLength(1);
      const recs = s.select({});
      expect(recs).toHaveLength(1);
      const body = s.getBody(recs[0]?.header.body as Cid);
      expect(body).toBeDefined();
      expect(storage.openCount()).toBe(1);
    }

    storage.close();
    expect(storage.openCount()).toBe(0);
    markDerivedUnfilled(root);
    storage = new Storage(root, { maxOpenStores: 3 });
    expect(storage.openCount()).toBe(1);
    expect(query(storage, { to: CITY, type: "ev/event" }).recs).toHaveLength(12);
  });
});
