import { type ChildProcess, fork } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  blobRef,
  bodyCid,
  type Cid,
  decode,
  encode,
  fromHex,
  type Header,
  HOLD_BACK_MS,
  recordCid,
  secretKeySigner,
  signRecord,
  toHex,
  utf8,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { deliver, HOST_DB_FILE, PersonStore, personDir, query, referrers, Storage, type StorageOptions, staticKeys } from "../src/index.ts";

const key = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const T = 1794528000000;
const person = (i: number) => `did:zu:${String.fromCharCode(97 + (i % 26)).repeat(23)}${String.fromCharCode(97 + Math.floor(i / 26))}`;

const LEGACY_ACTOR_SCHEMA = `
  create table if not exists records (
    cid       blob primary key,
    type      text not null,
    key       text not null,
    to_did    text,
    at        integer not null,
    header    blob not null,
    body_cid  blob,
    body_gone integer not null default 0
  ) strict;
  create table if not exists bodies (
    cid   blob primary key,
    bytes blob not null
  ) strict;
  create table if not exists blob_refs (
    body_cid blob not null references bodies(cid) on delete cascade,
    blob_cid blob not null,
    size     integer not null,
    primary key (body_cid, blob_cid)
  ) strict;
  pragma user_version = 1;
`;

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

async function keep(store: PersonStore, type: string, k: string, at: number, body: ValueMap | null, prev: Cid[] = []): Promise<Header> {
  const h = await sign(store.did, type, k, at, body, prev);
  store.put(recordCid(h), encode(h), h);
  if (body) store.putBody(h.body as Cid, encode(body));
  return h;
}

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

function writeLegacyRecord(root: string, did: string, h: Header, body: ValueMap | null, bodyGone = false): void {
  const dir = personDir(root, did);
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, "store.sqlite"));
  try {
    db.exec("pragma journal_mode = wal; pragma foreign_keys = on;");
    db.exec(LEGACY_ACTOR_SCHEMA);
    const cid = recordCid(h);
    const headerBytes = encode(h);
    db.prepare(
      "insert into records (cid, type, key, to_did, at, header, body_cid, body_gone) values (?, ?, ?, ?, ?, ?, ?, ?) on conflict (cid) do nothing",
    ).run(cid.bytes, h.type, h.key, h.to ?? null, BigInt(h.at), headerBytes, h.body?.bytes ?? null, bodyGone ? 1 : 0);
    if (body && h.body && !bodyGone) {
      db.prepare("insert into bodies (cid, bytes) values (?, ?) on conflict (cid) do nothing").run(h.body.bytes, encode(body));
    }
  } finally {
    db.close();
  }
}

function hostStateOf(root: string): Record<string, string[]> {
  const db = new DatabaseSync(join(root, HOST_DB_FILE), { readOnly: true });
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
      heads: rows("select cid, by_did, to_did, type, key, at, body_cid, is_gone from heads"),
      bodies: rows("select cid, length(bytes) from bodies"),
      owners: rows("select by_did, body_cid, size from body_owners"),
      prev: rows("select prev_cid, child_cid, by_did, type, key from prev_refs"),
      current: rows("select by_did, type, key, cid from current"),
      blobs: rows("select by_did, body_cid, blob_cid, size from blob_refs"),
    };
  } finally {
    db.close();
  }
}

function rebuiltFromTruth(root: string): Record<string, string[]> {
  const copy = newRoot();
  cpSync(join(root, HOST_DB_FILE), join(copy, HOST_DB_FILE));
  const db = new DatabaseSync(join(copy, HOST_DB_FILE));
  db.exec("update meta set v = 'no' where k = 'filled'");
  db.close();
  const s = storageAt(copy);
  expect(s.catalog.fresh).toBe(true);
  s.close();
  return hostStateOf(copy);
}

const ids = (hs: readonly Header[]) => hs.map((h) => recordCid(h).toString()).sort();

describe("start-up and migration", () => {
  test("automatically migrates legacy actors/<prefix>/<did>/store.sqlite into host.sqlite once in a single transaction", async () => {
    const root = newRoot();
    const now = T + 1000;
    const photoBytes = utf8("legacy-resident-photo");
    const photo = blobRef(photoBytes, "image/png");

    const ev0Body: ValueMap = { title: "legacy 0", photo };
    const ev0 = await sign(person(0), "ev/event", "e0", T + 1, ev0Body);
    writeLegacyRecord(root, person(0), ev0, ev0Body);

    const join1Body: ValueMap = { going: true };
    const join1 = await sign(person(1), "ev/join", "j1", T + 2, join1Body, [recordCid(ev0)]);
    writeLegacyRecord(root, person(1), join1, join1Body);

    const goneTargetBody: ValueMap = { secret: "discarded" };
    const goneTarget = await sign(person(2), "ev/event", "del", T + 3, goneTargetBody);
    const tombstone = await sign(person(2), "ev/event", "del", T + 4, null, [recordCid(goneTarget)]);
    writeLegacyRecord(root, person(2), goneTarget, goneTargetBody, true);
    writeLegacyRecord(root, person(2), tombstone, null);

    const futureAt = now + HOLD_BACK_MS + 60_000;
    const futureBody: ValueMap = { title: "future" };
    const futureRec = await sign(person(0), "ev/event", "f0", futureAt, futureBody);
    writeLegacyRecord(root, person(0), futureRec, futureBody);

    writeFileSync(join(root, "actors", "stray.sqlite"), "ignored");

    const logs: string[] = [];
    let s = storageAt(root, { now: () => now, log: (line) => logs.push(line) });
    expect(logs.join("\n")).toMatch(/migrated 5 records and 3 bodies from 3 legacy stores/);
    expect(s.openCount()).toBe(1);
    expect(s.dids()).toEqual([person(0), person(1), person(2)].sort());

    const live = query(s, { to: CITY, type: "ev/*" });
    expect(ids(live.recs)).toEqual(ids([ev0, join1]));
    expect(live.blocks).toEqual({
      [bodyCid(ev0Body).toString()]: ev0Body,
      [bodyCid(join1Body).toString()]: join1Body,
    });

    const allP2 = query(s, { by: person(2), type: "ev/event", all: true });
    expect(ids(allP2.recs)).toEqual(ids([goneTarget, tombstone]));
    expect(allP2.blocks).toBeUndefined();
    expect(s.existing(person(2))?.isGone(recordCid(goneTarget))).toBe(true);

    expect(referrers(s, photo.ref)).toEqual([{ did: person(0), size: BigInt(photoBytes.length) }]);
    expect(s.recordBytes(person(0))).toBe(
      encode(ev0).byteLength + encode(ev0Body).byteLength + encode(futureRec).byteLength + encode(futureBody).byteLength,
    );
    expect(s.recordBytes(person(2))).toBe(encode(goneTarget).byteLength + encode(tombstone).byteLength);
    expect(s.catalog.earliestHeldBackReleaseAt()).toBe(futureAt - HOLD_BACK_MS);

    const staleBody: ValueMap = { title: "stale-actor-write" };
    const staleRec = await sign(person(3), "ev/event", "stale", T + 5, staleBody);
    writeLegacyRecord(root, person(3), staleRec, staleBody);

    s.close();
    const reopenLogs: string[] = [];
    s = storageAt(root, { now: () => now, log: (line) => reopenLogs.push(line) });
    expect(reopenLogs).toEqual([]);
    expect(s.dids()).not.toContain(person(3));
    expect(s.lookup(recordCid(staleRec).toString())).toBeUndefined();
  });

  test("standalone PersonStore writes directly into host.sqlite and updates current paths", async () => {
    const root = newRoot();
    let s = storageAt(root);
    const all = await town(s);
    s.close();

    const alone = new PersonStore(root, person(2));
    const late = await keep(alone, "ev/event", "late", T + 900, { title: "late" });
    const update = await keep(alone, "ev/event", "e2", T + 901, { title: "event 2, again" }, [recordCid(all[10] as Header)]);
    alone.close();

    s = storageAt(root);
    expect(s.catalog.clean).toBe(true);
    expect(ids(query(s, { to: CITY, type: "ev/event", key: "late" }).recs)).toEqual(ids([late]));
    expect(ids(query(s, { to: CITY, type: "ev/event", key: "e2" }).recs)).toEqual(ids([update]));
    s.close();
    expect(hostStateOf(root)).toEqual(rebuiltFromTruth(root));
  });

  test("forget(did) and recordBytes(did) stay exact across content-addressed shared bodies and downstream paths", async () => {
    const root = newRoot();
    const s = storageAt(root);
    const sharedBody: ValueMap = { going: true };
    const uniqueBody: ValueMap = { title: "only-zero" };

    const p0Shared = await keep(s.person(person(0)), "ev/join", "j", T + 1, sharedBody);
    const p0Unique = await keep(s.person(person(0)), "ev/event", "u", T + 2, uniqueBody);
    const p1Shared = await keep(s.person(person(1)), "ev/join", "j", T + 3, sharedBody);

    const sharedBytes = encode(sharedBody).byteLength;
    const uniqueBytes = encode(uniqueBody).byteLength;
    expect(s.recordBytes(person(0))).toBe(encode(p0Shared).byteLength + encode(p0Unique).byteLength + sharedBytes + uniqueBytes);
    expect(s.recordBytes(person(1))).toBe(encode(p1Shared).byteLength + sharedBytes);

    s.forget(person(0));
    expect(s.recordBytes(person(0))).toBe(0);
    expect(s.dids()).toEqual([person(1)]);
    expect(s.block(bodyCid(uniqueBody))).toBeUndefined();
    expect(s.block(bodyCid(sharedBody))).toEqual(encode(sharedBody));
    expect(s.recordBytes(person(1))).toBe(encode(p1Shared).byteLength + sharedBytes);
    expect(query(s, { by: person(1), type: "ev/join" }).blocks).toEqual({
      [bodyCid(sharedBody).toString()]: sharedBody,
    });

    s.forget(person(1));
    expect(s.recordBytes(person(1))).toBe(0);
    expect(s.dids()).toEqual([]);
    expect(s.block(bodyCid(sharedBody))).toBeUndefined();
  });

  test("an older or unfilled derived layout rebuilds prev_refs, current, and held_back_paths from heads", async () => {
    const root = newRoot();
    let s = storageAt(root);
    await town(s);
    s.close();
    const before = hostStateOf(root);
    const db = new DatabaseSync(join(root, HOST_DB_FILE));
    db.exec("update meta set v = 'no' where k = 'filled'");
    db.close();
    s = storageAt(root);
    expect(s.catalog.fresh).toBe(true);
    s.close();
    expect(hostStateOf(root)).toEqual(before);
  });

  test("a host killed with SIGKILL mid-write recovers atomically with zero torn cross-resident batches", async () => {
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
    const allRecs = query(s, { to: CITY, type: "ev/*", all: true, n: 10_000 }).recs;
    expect(allRecs.length).toBeGreaterThan(0);
    expect(allRecs.length % 4).toBe(0);
    s.close();
    expect(hostStateOf(root)).toEqual(rebuiltFromTruth(root));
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
    expect(s.recordBytes(person(0))).toBe(0);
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
    expect(await one(person(0), "b")).toBe("ok");
    now += 60_000;
    expect(await one(person(2), "a")).toBe("ok");
  });
});

describe("single-DB file descriptor invariance", () => {
  test("writing and querying across 50 people keeps exactly 1 SQLite database open", async () => {
    const root = newRoot();
    const fds = () => readdirSync("/dev/fd").length;
    const before = fds();
    const s = storageAt(root, { maxOpenStores: 3 });
    const held: Header[] = [];
    for (let p = 0; p < 50; p++) held.push(await keep(s.person(person(p)), "ev/event", "e", T + p, { p }));
    expect(s.openCount()).toBe(1);
    expect(fds() - before).toBeLessThanOrEqual(4);
    const sqliteFiles = readdirSync(root, { recursive: true }).filter((f) => String(f).endsWith(".sqlite"));
    expect(sqliteFiles).toEqual([HOST_DB_FILE]);
    const page = query(s, { to: CITY, type: "ev/event", n: 50 });
    expect(page.recs).toHaveLength(50);
    expect(Object.keys(page.blocks ?? {})).toHaveLength(50);
    expect(fds() - before).toBeLessThanOrEqual(4);
    for (let p = 0; p < 50; p++) expect(s.existing(person(p))?.get(recordCid(held[p] as Header))).toBeDefined();
    expect(s.openCount()).toBe(1);
  });

  test("an open keptAfter iteration reads a consistent snapshot across interleaved writes", async () => {
    const root = newRoot();
    const s = storageAt(root, { maxOpenStores: 1 });
    const a = s.person(person(0));
    for (let i = 0; i < 3; i++) await keep(a, "ev/event", `k${i}`, T + i, { i });
    const rows = a.keptAfter(0);
    expect(rows.next().done).toBe(false);
    await keep(s.person(person(1)), "ev/event", "x", T, { x: 1 });
    expect(a.isOpen).toBe(true);
    expect([...rows].length).toBe(2);
    const headers = await Promise.all([0, 1, 2, 3].map((p) => sign(person(p), "ev/event", "w", T + 50, null)));
    s.write(() => {
      for (const h of headers) s.person(h.by).put(recordCid(h), encode(h), h);
    });
    for (const h of headers) expect(s.lookup(recordCid(h).toString())).toBeDefined();
    s.close();
    expect(hostStateOf(root)).toEqual(rebuiltFromTruth(root));
  });

  test("100-row cross-resident query joins bodies inside host.sqlite without opening extra files or leaking unowned bodies", async () => {
    const root = newRoot();
    const s = storageAt(root);
    const sharedBody: ValueMap = { rsvp: "yes" };
    for (let p = 0; p < 100; p++) {
      const store = s.person(person(p));
      if (p < 50) {
        await keep(store, "ev/join", "j", T + p, sharedBody);
      } else if (p < 95) {
        await keep(store, "ev/join", "j", T + p, { p });
      } else {
        const wanted = await sign(person(p), "ev/join", "j", T + p, sharedBody);
        store.put(recordCid(wanted), encode(wanted), wanted);
      }
    }
    const page = query(s, { to: CITY, type: "ev/join", n: 100 });
    expect(page.recs).toHaveLength(100);
    const blocks = (page.blocks ?? {}) as ValueMap;
    expect(Object.keys(blocks)).toHaveLength(46);
    expect(blocks[bodyCid(sharedBody).toString()]).toEqual(sharedBody);

    const unownedOnly = query(s, { by: person(99), type: "ev/join" });
    expect(unownedOnly.recs).toHaveLength(1);
    expect(unownedOnly.blocks).toBeUndefined();
    expect(s.openCount()).toBe(1);
  });
});
