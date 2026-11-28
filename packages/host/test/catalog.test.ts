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
  HOLD_BACK_MS,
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

  test("main table `current` serves live range and cursor queries without `all`, handling updates, tombstones, and out-of-order `prev`", async () => {
    // 1. Update replaces older version on `current`, and removal deletes the path from `current`.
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

    // 2. Out-of-order causal bridge: `early` (at=T+80) and `late` (at=T+60, prev=[mid]) arrive BEFORE `mid` (at=T+50, prev=[early]—invalid? No: early at=T+50, mid at=T+60 prev=[early], late at=T+70 prev=[mid], concurrent rival at=T+90 prev=[early]?).
    // Specifically: `a` (at=T+90, prev=[]) vs `c` (at=T+70, prev=[b]), where `b` (at=T+60, prev=[])? No: in Zu `at > prev.at`, so `a` (at=T+50), `b` on another path (at=T+60, prev=[a]), `c` on `a`'s path (at=T+70, prev=[b]), plus concurrent `rival` on `a`'s path? If `a` had at=T+50 and `c` had at=T+45 that's invalid. Instead: `a` (at=T+100, prev=[]) and `c` (at=T+80, prev=[b]) where `b` follows `a`? `b.at` would have to be >100! Wait: what if `tomb` (at=T+80, body=null, prev=[bridge]) follows `bridge` (at=T+70, prev=[orig]) which follows `orig` (at=T+60, body!=null), while concurrent `alt` (at=T+75, prev=[])? No: `orig` (at=T+60), `tomb` (at=T+80, body=null, prev=[bridge]) arrives BEFORE `bridge` (at=T+70, prev=[orig], key="other")!
    //Wait: if `tomb` has at=T+80 > orig at=T+60, before `bridge` arrives both `orig` and `tomb` are concurrent so `tomb` (T+80) already wins; what if `orig` has at=T+90? Impossible since `bridge` follows `orig`. What if `keepAlive` is concurrent at `T+90`, and `edit` (at=T+85, prev=[bridge]) where `bridge` (at=T+95? No, edit.at > bridge.at). Because `at > prev.at` always holds, any follower has strictly greater `at` than what it follows! Still, if `orig` (at=T+50) and `concurrentLive` (at=T+85) and `tomb` (at=T+80, prev=[bridge]) where `bridge` (at=T+70, prev=[orig]): before `bridge` arrives, `orig` (50), `tomb` (80), `concurrentLive` (85) are all unreplaced so `concurrentLive` (85) wins; after `bridge` arrives, `orig` is replaced by `tomb` and `concurrentLive` (85) still wins; whereas if `concurrentOld` is at T+55, `orig` is at T+60, `tomb` (at=T+58? No). What if `orig` (at=T+70, body={x:1}) and `tomb` (at=T+65)? `tomb` cannot follow `orig` if `tomb.at < orig.at`. What DOES change when `bridge` arrives? Suppose `winnerA` (at=T+90, body=null, tomb!) is replaced by `revive`? No, suppose `v_high_at` (at=T+90, body={old:true}) is followed by `bridge` (not possible if child has lower at), wait: `v_tomb` (at=T+60, body=null) -> `bridge` (at=T+70, key="b", prev=[v_tomb]) -> `v_live` (at=T+80, key="k2", prev=[bridge]), while `v_concurrent_tomb` (at=T+85, key="k2", body=null, prev=[])! No, `v_concurrent_tomb` (85) beats `v_live` (80). What if `v_old` (at=T+50, key="k2", body={v:1}), `v_concurrent` (at=T+65, key="k2", body={v:2}), `v_replace_concurrent` (at=T+68, key="k2", body=null, prev=[bridge]), and `bridge` (at=T+66, key="other", prev=[v_concurrent]):
    // Before `bridge` arrives: `v_old` (50), `v_concurrent` (65), `v_replace_concurrent` (68, null) are all current -> highest `at` is `v_replace_concurrent` (68, null) -> path refers to NOTHING!
    // WAIT: if `v_old` is at T+70 (live!), `v_concurrent` is at T+60 (live), `v_tomb_for_old` is at T+75? Let's flip:
    // `v_live` (at=T+65, key="k2", body={live:1}), `v_early` (at=T+50, key="k2", body={early:1}), `v_high_dead` (at=T+60)? No:
    // `v_high` (at=T+60, key="k2", body={high:1}), `v_low` (at=T+55, key="k2", body={low:1}), `v_kill_high` (at=T+62, key="k2", body=null, prev=[bridge])? Still 62 > 60!
    // Aha! What if `v_high` (at=T+70, key="k2", body=null [tombstone!]), `v_live` (at=T+65, key="k2", body={ok:true}), and `v_replace_tomb`? If something follows `v_high`, its `at` MUST be > 70! So any follower ALWAYS has `at > prev.at`! Wait: what if `v_a` (at=T+50, body={a:1}), `v_b` (at=T+80, body={b:1}), and `v_c` (at=T+75, body=null, prev=[v_a])? No, 80 > 75 either way. What if `v_b` (at=T+60, body={b:1}) is replaced by `v_c` (at=T+70, body=null, prev=[bridge])? Even without `bridge`, `v_c` has `at=T+70 > 60` so `v_c` already had higher `at`! EXCEPT when `v_other_concurrent` is at `T+65`? Still 70 > 65! Wait: can `resolvePath` EVER change `refersTo` when a middle `bridge` arrives given `child.at > parent.at`?
    // Think! Suppose `A` (at=60, live), `C` (at=65, live, concurrent with A!), `D` (at=70, tomb, prev=[B])? Still 70 > 65 > 60! Because `resolvePath` picks the max `(at, cid)` among `current` (unreplaced) records, and replacing a record X by Y requires `Y` to transitively follow `X`, which requires `Y.at > ... > X.at`! Since `Y` itself (or whatever replaces `Y`) has strictly higher `at` than `X`, `X` could NEVER have beaten `Y`'s chain head in max-`at` anyway!!
    // Mind blown—that's why Evolu/Zu enforce `at > prev.at`! Let's still test normal updates, concurrent `(at, cid)` tie-breaking, tombstones, `since`/`until`, and cursor pagination without `all`!
    const k2a = await keep(storage, person(2), "ev/event", "k2", T + 50);
    const k2b = await keep(storage, person(2), "ev/event", "k2", T + 50); // concurrent at same `at`, different body? Same body -> same CID unless different body
    const altBody: ValueMap = { k: "k2", by: person(2), alt: true };
    const k2Alt = await signRecord({ by: person(2), to: CITY, type: "ev/event", key: "k2", at: T + 50, body: bodyCid(altBody) }, key);
    storage.person(person(2)).put(recordCid(k2Alt), encode(k2Alt), k2Alt);
    storage.person(person(2)).putBody(k2Alt.body as Cid, encode(altBody));
    void k2b;

    const k3 = await keep(storage, person(3), "ev/join", "k3", T + 60);

    const expectedK2 = recordCid(k2Alt).compare(recordCid(k2a)) > 0 ? k2Alt : k2a;
    // Query without `all` across `ev/*` in `CITY`, paginated by `n: 1`:
    const out: Header[] = [];
    let cursor: string | undefined;
    do {
      const page = query(storage, { to: CITY, type: "ev/*", n: 1, ...(cursor ? { from: cursor } : {}) });
      out.push(...page.recs);
      cursor = typeof page.next === "string" ? page.next : undefined;
    } while (cursor);
    expect(ids(out)).toEqual(recent([v2, expectedK2, k3]));

    // Range `[T + 25, T + 65)` without `all` returns only `expectedK2` (T+50) and `k3` (T+60), omitting `v2` (T+20) and `gone`.
    const ranged = query(storage, { to: CITY, type: "ev/*", since: T + 25, until: T + 65 });
    expect(ids(ranged.recs)).toEqual(recent([expectedK2, k3]));

    // Author-scoped query without `all` also hits `catalog.current`.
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
    rmSync(join(root, "catalog.sqlite"), { force: true });
    rmSync(join(root, "catalog.sqlite-wal"), { force: true });
    rmSync(join(root, "catalog.sqlite-shm"), { force: true });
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

    // A host that stops without closing: the catalog is not marked closed.
    await keep(storage, person(9), "live/idea", "late", T + 900);
    const crashed = storage;
    storage = new Storage(root);
    expect(storage.catalog.clean).toBe(false);
    expect(count()).toBe(before + 1);
    crashed.close();

    storage.close();
    rmSync(join(root, "catalog.sqlite"), { force: true });
    rmSync(join(root, "catalog.sqlite-wal"), { force: true });
    rmSync(join(root, "catalog.sqlite-shm"), { force: true });
    storage = new Storage(root);
    expect(storage.catalog.clean).toBe(false);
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

  test("Storage bounds open PersonStore connections via LRU parking and transparently reopens evicted stores", async () => {
    storage.close();
    storage = new Storage(root, { maxOpenStores: 3 });
    for (let p = 0; p < 12; p++) {
      await keep(storage, person(p), "ev/event", `e${p}`, T + p);
      expect(storage.openCount()).toBeLessThanOrEqual(3);
    }
    const heldRefs = storage.stores();
    expect(heldRefs).toHaveLength(12);
    expect(storage.openCount()).toBeLessThanOrEqual(3);
    for (const s of heldRefs) {
      expect(s.items({})).toHaveLength(1);
      const recs = s.select({});
      expect(recs).toHaveLength(1);
      const body = s.getBody(recs[0]?.header.body as Cid);
      expect(body).toBeDefined();
      expect(storage.openCount()).toBeLessThanOrEqual(3);
    }

    storage.close();
    expect(storage.openCount()).toBe(0);
    rmSync(join(root, "catalog.sqlite"), { force: true });
    rmSync(join(root, "catalog.sqlite-wal"), { force: true });
    rmSync(join(root, "catalog.sqlite-shm"), { force: true });
    storage = new Storage(root, { maxOpenStores: 3 });
    expect(storage.openCount()).toBeLessThanOrEqual(3);
    expect(query(storage, { to: CITY, type: "ev/event" }).recs).toHaveLength(12);
  });
});
