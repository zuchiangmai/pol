// The storage's own bookkeeping (storage.ts): the catalog brought up to the
// person stores at start-up by what lies past each store's mark, one write a
// delivery, the open databases kept to a number, and the allowance of new
// people. After any start the catalog must say what a catalog filled from
// the same stores says.

import { type ChildProcess, fork } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  bodyCid,
  type Cid,
  decode,
  encode,
  fromHex,
  type Header,
  recordCid,
  secretKeySigner,
  signRecord,
  toHex,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { deliver, PersonStore, personDir, query, Storage, type StorageOptions, staticKeys } from "../src/index.ts";

// RFC 8032 test key: public, never for real data. Storage does not verify, so one key signs for everyone.
const key = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const T = 1794528000000;
const person = (i: number) => `did:zu:${String.fromCharCode(97 + (i % 26)).repeat(23)}${String.fromCharCode(97 + Math.floor(i / 26))}`;

let roots: string[] = [];
let open: Storage[] = [];

const newRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), "pol-storage-"));
  roots.push(root);
  return root;
};
const storageAt = (root: string, options?: StorageOptions): Storage => {
  const s = new Storage(root, options);
  open.push(s);
  return s;
};

beforeEach(() => {
  roots = [];
  open = [];
});

afterEach(() => {
  for (const s of open) s.close();
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

async function sign(by: string, type: string, k: string, at: number, body: ValueMap | null, prev: Cid[] = []): Promise<Header> {
  return signRecord({ by, to: CITY, type, key: k, at, prev, body: body ? bodyCid(body) : null }, key);
}

/** Keeps a record in a store, its body with it. */
async function keep(store: PersonStore, type: string, k: string, at: number, body: ValueMap | null, prev: Cid[] = []): Promise<Header> {
  const h = await sign(store.did, type, k, at, body, prev);
  store.put(recordCid(h), encode(h), h);
  if (body) store.putBody(h.body as Cid, encode(body));
  return h;
}

/** Five people with events, sign-ups that follow the events of others, updates and a removal. */
async function town(s: Storage): Promise<Header[]> {
  const all: Header[] = [];
  const events: Header[] = [];
  for (let p = 0; p < 5; p++) {
    const store = s.person(person(p));
    const ev = await keep(store, "ev/event", `e${p}`, T + p, { title: `event ${p}` });
    events.push(ev);
    all.push(ev);
  }
  for (let p = 0; p < 5; p++) {
    const store = s.person(person(p));
    const other = events[(p + 1) % 5] as Header;
    all.push(await keep(store, "ev/join", `j${p}`, T + 100 + p, { going: true }, [recordCid(other)]));
    const v2 = await keep(store, "ev/event", `e${p}`, T + 200 + p, { title: `event ${p}, moved` }, [recordCid(events[p] as Header)]);
    all.push(v2);
    if (p === 4) all.push(await keep(store, "ev/event", `e${p}`, T + 300, null, [recordCid(v2)]));
  }
  return all;
}

/** What the catalog holds, table by table, in an order that does not depend on how it was filled. */
function catalogOf(root: string): Record<string, string[]> {
  const db = new DatabaseSync(join(root, "catalog.sqlite"), { readOnly: true });
  try {
    const rows = (sql: string) =>
      db
        .prepare(sql)
        .all()
        .map((r) =>
          Object.values(r)
            .map((v) => (v instanceof Uint8Array ? toHex(v) : String(v)))
            .join("|"),
        )
        .sort();
    return {
      heads: rows("select cid, by_did, to_did, type, key, at, body_cid from heads"),
      prev: rows("select prev_cid, child_cid, by_did, type, key from prev_refs"),
      current: rows("select by_did, type, key, cid from current"),
      blobs: rows("select blob, by_did from blob_holders"),
      marks: rows("select by_did, n from marks"),
    };
  } finally {
    db.close();
  }
}

/** The catalog a fresh fill makes from a copy of the same person stores. */
function filledFrom(root: string): Record<string, string[]> {
  const copy = newRoot();
  cpSync(join(root, "actors"), join(copy, "actors"), { recursive: true });
  const s = storageAt(copy);
  expect(s.catalog.fresh).toBe(true);
  s.close();
  return catalogOf(copy);
}

/** Marks the catalog as a host that stopped without closing it leaves it. */
function leaveOpen(root: string): void {
  const db = new DatabaseSync(join(root, "catalog.sqlite"));
  db.exec("update meta set v = 'open' where k = 'state'");
  db.close();
}

const ids = (hs: readonly Header[]) => hs.map((h) => recordCid(h).toString()).sort();

describe("start-up", () => {
  test("a store written to while the catalog did not hear of it is taken in past its mark, and nothing else is read again", async () => {
    const root = newRoot();
    let s = storageAt(root);
    const all = await town(s);
    s.close();
    // As a host stopped between a store's commit and the catalog's leaves it.
    const alone = new PersonStore(root, person(2));
    const late = await keep(alone, "ev/event", "late", T + 900, { title: "late" });
    const update = await keep(alone, "ev/event", "e2", T + 901, { title: "event 2, again" }, [recordCid(all[10] as Header)]);
    alone.close();
    leaveOpen(root);

    const lines: string[] = [];
    s = storageAt(root, { log: (line) => lines.push(line) });
    expect(s.catalog.clean).toBe(false);
    expect(s.catalog.fresh).toBe(false);
    expect(lines.join("\n")).toMatch(/compared 5 of 5 people, took in 2 records, took 0 people in again/);
    expect(ids(query(s, { to: CITY, type: "ev/event", key: "late" }).recs)).toEqual(ids([late]));
    expect(ids(query(s, { to: CITY, type: "ev/event", key: "e2" }).recs)).toEqual(ids([update]));
    s.close();
    expect(catalogOf(root)).toEqual(filledFrom(root));
  });

  test("a store that lost writes the catalog holds is taken in again whole, and the path goes back to what it holds", async () => {
    const root = newRoot();
    let s = storageAt(root);
    const all = await town(s);
    const lost = await keep(s.person(person(1)), "ev/event", "e1", T + 500, { title: "event 1, lost" }, [recordCid(all[8] as Header)]);
    expect(ids(query(s, { to: CITY, type: "ev/event", key: "e1" }).recs)).toEqual(ids([lost]));
    s.close();
    // As the machine losing the store's last transaction and not the catalog's leaves it.
    const db = new DatabaseSync(join(personDir(root, person(1)), "store.sqlite"));
    db.prepare("delete from records where cid = ?").run(recordCid(lost).bytes);
    db.close();
    leaveOpen(root);

    const lines: string[] = [];
    s = storageAt(root, { log: (line) => lines.push(line) });
    expect(lines.join("\n")).toMatch(/took 1 people in again/);
    expect(s.lookup(recordCid(lost).toString())).toBeUndefined();
    expect(ids(query(s, { to: CITY, type: "ev/event", key: "e1" }).recs)).toEqual(ids([all[8] as Header]));
    s.close();
    expect(catalogOf(root)).toEqual(filledFrom(root));
  });

  test("after a clean close only stores that came or went are looked at: new ones are taken in, gone ones dropped", async () => {
    const root = newRoot();
    let s = storageAt(root);
    await town(s);
    s.close();
    // A store made elsewhere and put in place while the host was down.
    const elsewhere = newRoot();
    const other = storageAt(elsewhere);
    const newcomer = await keep(other.person(person(7)), "ev/event", "new", T + 700, { title: "new" });
    other.close();
    cpSync(personDir(elsewhere, person(7)), personDir(root, person(7)), { recursive: true });
    rmSync(personDir(root, person(3)), { recursive: true });

    const lines: string[] = [];
    s = storageAt(root, { log: (line) => lines.push(line) });
    expect(s.catalog.clean).toBe(true);
    expect(lines.join("\n")).toMatch(/compared 1 of 5 people, took in 1 records, took 0 people in again, dropped 1 gone/);
    expect(s.lookup(recordCid(newcomer).toString())).toBeDefined();
    expect(s.holders({ to: CITY }).map((x) => x.did)).not.toContain(person(3));
    s.close();
    expect(catalogOf(root)).toEqual(filledFrom(root));
  });

  test("a catalog of an older layout, or whose fill did not finish, is filled from every store", async () => {
    const root = newRoot();
    let s = storageAt(root);
    await town(s);
    s.close();
    const before = catalogOf(root);
    const db = new DatabaseSync(join(root, "catalog.sqlite"));
    db.exec("update meta set v = 'no' where k = 'filled'");
    db.close();
    s = storageAt(root);
    expect(s.catalog.fresh).toBe(true);
    s.close();
    expect(catalogOf(root)).toEqual(before);
  });

  test("a host killed while it writes leaves stores the next start brings the catalog up to", async () => {
    const root = newRoot();
    const child: ChildProcess = fork(join(import.meta.dirname, "storage-writer.ts"), [root], {
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    await new Promise<void>((resolve, reject) => {
      child.on("message", (m) => {
        if (m === "written") resolve();
      });
      child.on("exit", (code) => reject(new Error(`the writer ended by itself: ${code}`)));
    });
    child.kill("SIGKILL");
    await new Promise((resolve) => child.once("exit", resolve));

    const s = storageAt(root);
    expect(s.catalog.clean).toBe(false);
    expect(query(s, { to: CITY, type: "ev/*", all: true, n: 1000 }).recs.length).toBeGreaterThan(0);
    s.close();
    expect(catalogOf(root)).toEqual(filledFrom(root));
  }, 60_000);
});

describe("writes", () => {
  test("one delivery is one write: what a refusal in the middle throws keeps nothing, and versions move on", async () => {
    const root = newRoot();
    const s = storageAt(root);
    const recs: Header[] = [];
    const blocks: Record<string, ValueMap> = {};
    for (let i = 0; i < 6; i++) {
      const body = { n: i };
      recs.push(await sign(person(i % 2), "ev/event", `k${i}`, T + i, body));
      blocks[bodyCid(body).toString()] = body;
    }
    const keys = staticKeys({ [person(0)]: [key.pub], [person(1)]: [key.pub] });
    let seen = 0;
    const thrower = {
      storage: s,
      keys,
      check: () => {
        if (++seen === 4) throw new Error("a plugin failed");
        return undefined;
      },
    };
    const before = s.catalog.version(CITY, "ev/event");
    await expect(deliver(thrower, decode(encode({ recs, blocks })))).rejects.toThrow("a plugin failed");
    expect(query(s, { to: CITY, type: "ev/event", all: true }).recs).toEqual([]);
    expect(s.existing(person(0))?.select({})).toEqual([]);
    expect(s.catalog.version(CITY, "ev/event")).toBeGreaterThan(before);

    const stat = await deliver({ storage: s, keys }, decode(encode({ recs, blocks })));
    expect(Object.values(stat)).toEqual(recs.map(() => "ok"));
    expect(ids(query(s, { to: CITY, type: "ev/event", all: true }).recs)).toEqual(ids(recs));
  });

  test("a record kept after one it follows came in the same delivery is checked against it", async () => {
    const s = storageAt(newRoot());
    const keys = staticKeys({ [person(0)]: [key.pub] });
    const first = await sign(person(0), "ev/event", "a", T + 10, { n: 1 });
    const early = await sign(person(0), "ev/event", "a", T + 5, { n: 2 }, [recordCid(first)]);
    const stat = await deliver({ storage: s, keys }, decode(encode({ recs: [first, early] })));
    expect(stat[recordCid(first).toString()]).toBe("want");
    expect(stat[recordCid(early).toString()]).toBe("bad");
  });

  test("a removal that follows a record through another path discards its body, whichever arrives first", async () => {
    const keys = staticKeys({ [person(0)]: [key.pub] });
    for (const lateFirst of [false, true]) {
      const s = storageAt(newRoot());
      const body = { n: lateFirst ? 2 : 1 };
      const v1 = await sign(person(0), "ev/event", "k1", T, body);
      const bridge = await sign(person(0), "ev/note", "k2", T + 1, null, [recordCid(v1)]);
      const gone = await sign(person(0), "ev/event", "k1", T + 2, null, [recordCid(bridge)]);
      const blocks = { [bodyCid(body).toString()]: body };
      if (lateFirst) {
        await deliver({ storage: s, keys }, decode(encode({ recs: [bridge, gone] })));
        expect((await deliver({ storage: s, keys }, decode(encode({ recs: [v1], blocks }))))[recordCid(v1).toString()]).toBe("ok");
      } else {
        await deliver({ storage: s, keys }, decode(encode({ recs: [v1, bridge, gone], blocks })));
      }
      expect(s.existing(person(0))?.hasBody(bodyCid(body))).toBe(false);
      expect(s.existing(person(0))?.isGone(recordCid(v1))).toBe(true);
    }
  });

  test("someone new takes one of the new people's allowance; with none left they are busy until it fills again", async () => {
    let now = 0;
    const s = storageAt(newRoot(), { newPeopleBurst: 2, newPeoplePerHour: 60, now: () => now });
    const keys = staticKeys(Object.fromEntries([0, 1, 2].map((i) => [person(i), [key.pub]])));
    const one = async (by: string, k: string) => {
      const h = await sign(by, "ev/event", k, T, null);
      return (await deliver({ storage: s, keys }, decode(encode({ recs: [h] }))))[recordCid(h).toString()];
    };
    expect(await one(person(0), "a")).toBe("ok");
    expect(await one(person(1), "a")).toBe("ok");
    expect(await one(person(2), "a")).toBe("busy");
    expect(s.dids()).toEqual([person(0), person(1)].sort());
    // Someone the host holds already is not new.
    expect(await one(person(0), "b")).toBe("ok");
    now += 60_000;
    expect(await one(person(2), "a")).toBe("ok");
  });
});

describe("open stores", () => {
  test("at most openStores databases are open; a closed one opens again when used", async () => {
    const root = newRoot();
    const fds = () => readdirSync("/dev/fd").length;
    const s = storageAt(root, { openStores: 3 });
    const before = fds();
    const held: Header[] = [];
    for (let p = 0; p < 12; p++) held.push(await keep(s.person(person(p)), "ev/event", "e", T + p, { p }));
    expect(s.openCount()).toBeLessThanOrEqual(3);
    // Each open store holds its database, its log and its shared memory.
    expect(fds() - before).toBeLessThanOrEqual(3 * 3 + 2);
    for (let p = 0; p < 12; p++) expect(s.existing(person(p))?.get(recordCid(held[p] as Header))).toBeDefined();
    expect(s.openCount()).toBeLessThanOrEqual(3);
  });

  test("a store with an iteration or a transaction open is not closed under it", async () => {
    const root = newRoot();
    const s = storageAt(root, { openStores: 1 });
    const a = s.person(person(0));
    for (let i = 0; i < 3; i++) await keep(a, "ev/event", `k${i}`, T + i, { i });
    const rows = a.keptAfter(0);
    expect(rows.next().done).toBe(false);
    await keep(s.person(person(1)), "ev/event", "x", T, { x: 1 });
    expect(a.isOpen).toBe(true);
    expect([...rows].length).toBe(2);
    // One write across more stores than may be open: each keeps its transaction to the end.
    const headers = await Promise.all([0, 1, 2, 3].map((p) => sign(person(p), "ev/event", "w", T + 50, null)));
    s.write(() => {
      for (const h of headers) s.person(h.by).put(recordCid(h), encode(h), h);
    });
    for (const h of headers) expect(s.lookup(recordCid(h).toString())).toBeDefined();
    s.close();
    expect(catalogOf(root)).toEqual(filledFrom(root));
  });
});
