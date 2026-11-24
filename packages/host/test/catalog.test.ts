// The city-wide catalog (catalog.ts): what it answers must be what going
// through every person's store answered, and it must come back whole after a
// restart, a missing file, or a host that did not close it. A city's public
// data is answered from it, the city's own records among them (zumind 0158).

import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bodyCid,
  type Cid,
  compareRecent,
  encode,
  fromHex,
  type Header,
  type Held,
  recordCid,
  secretKeySigner,
  signRecord,
  toHex,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createHandler, diffSet, query, Storage, staticKeys } from "../src/index.ts";

// RFC 8032 test key: public, never for real data. Storage does not verify, so one key signs for everyone.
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

/** A small city: five people, events, sign-ups and ideas, some to another city and some to none. */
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

/** The answer pages of a query with `all`, followed to the end. */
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
    // The city is a user: it signs to itself like anyone, and its records are in its own store.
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
    // Written to no city: "" (an undefined `to` would take the default, CITY).
    await keep(storage, person(3), "ev/event", "none", T + 8, "");

    // With `all`: every record of the class written to the city, whoever wrote it, newest first.
    expect(ids(pages(storage, { to: CITY, type: "ev/*", n: 2 }))).toEqual(recent([cityEvent, first, second, signup]));
    // Without `all`: the record each path refers to now.
    expect(ids(query(storage, { to: CITY, type: "ev/*" }).recs)).toEqual(recent([cityEvent, second, signup]));
    expect(ids(pages(storage, { to: CITY, type: "live/idea" }))).toEqual(ids([idea]));
    // The city's own records, asked of the city as of anyone.
    expect(ids(pages(storage, { by: CITY }))).toEqual(recent([card, cityEvent]));
    // Compared, the set is the same range, replaced records included: the city's and every person's.
    const set = diffSet(storage, { to: CITY, type: "ev/*" });
    const items = Array.from({ length: set.size }, (_, i) => toHex(set.id(i)));
    expect(items.sort()).toEqual([cityEvent, first, second, signup].map((h) => toHex(recordCid(h).digest)).sort());
    // The host keeps no log of the city beside the stores and the catalog, and hands none out.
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
});

describe("whole again", () => {
  test("after a clean close the catalog is kept; after a host that did not close, or without the file, it is filled again", async () => {
    const all = await city(storage);
    const count = () => pages(storage, { type: "ev/join" }).length + pages(storage, { type: "live/idea" }).length;
    const before = count();
    expect(before).toBe(all.filter((h) => h.type === "ev/join" || h.type === "live/idea").length);

    storage.close();
    storage = new Storage(root);
    expect(storage.catalog.whole).toBe(true);
    expect(count()).toBe(before);

    // A host that stops without closing: the catalog is not marked closed.
    await keep(storage, person(9), "live/idea", "late", T + 900);
    const crashed = storage;
    storage = new Storage(root);
    expect(storage.catalog.whole).toBe(false);
    expect(count()).toBe(before + 1);
    crashed.close();

    storage.close();
    rmSync(join(root, "catalog.sqlite"), { force: true });
    rmSync(join(root, "catalog.sqlite-wal"), { force: true });
    rmSync(join(root, "catalog.sqlite-shm"), { force: true });
    storage = new Storage(root);
    expect(storage.catalog.whole).toBe(false);
    expect(count()).toBe(before + 1);
  });

  test("a version per city and type moves when a record or its body arrives, and only then", async () => {
    const v = () => storage.catalog.version(CITY, "city/role");
    expect(v()).toBe(0);
    const body: ValueMap = { kind: "resident" };
    const h = await signRecord({ by: person(1), to: CITY, type: "city/role", key: "join", at: T, body: bodyCid(body) }, key);
    const store = storage.person(person(1));
    store.put(recordCid(h), encode(h), h);
    expect(v()).toBe(1);
    await keep(storage, person(1), "ev/join", "x", T);
    expect(v()).toBe(1);
    store.putBody(h.body as Cid, encode(body));
    expect(v()).toBe(2);
    expect(storage.holders({ to: CITY, type: "city/role" }).map((s) => s.did)).toEqual([person(1)]);
  });

  test("dids() and catalog rebuild ignore stray non-directory files under actors/", async () => {
    await keep(storage, person(1), "ev/join", "x", T);
    writeFileSync(join(root, "actors", "stray.sqlite"), "");
    expect(storage.dids()).toEqual([person(1)]);
    storage.close();
    rmSync(join(root, "catalog.sqlite"), { force: true });
    rmSync(join(root, "catalog.sqlite-wal"), { force: true });
    rmSync(join(root, "catalog.sqlite-shm"), { force: true });
    storage = new Storage(root);
    expect(storage.dids()).toEqual([person(1)]);
  });
});
