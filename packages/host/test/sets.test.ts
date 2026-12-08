import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type Cid,
  encode,
  fromHex,
  type Header,
  HOLD_BACK_MS,
  Negentropy,
  NegentropyStorage,
  type NegentropyView,
  recordCid,
  secretKeySigner,
  signRecord,
  toHex,
} from "@pol/zu";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DiffSets, diffSet, type Filter, HOST_DB_FILE, Storage } from "../src/index.ts";

const signer = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const PEOPLE = ["did:zu:aaaaaaaaaaaaaaaaaaaaaaaa", "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb", "did:zu:cccccccccccccccccccccccc"];
const CITIES = ["did:zu:q4cm5j2xk7hvn3oaz6t2wplb", "did:zu:othercityothercityothe"];
const TYPES = ["ev/event", "ev/join", "chat/msg"];
const T = 1794528000000;

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T>(rand: () => number, list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T;

let root: string;
let storage: Storage;
let template: Header;
let serial = 0;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "pol-sets-"));
  storage = new Storage(root);
  template = await signRecord({ by: PEOPLE[0] as string, type: "ev/event", key: "k", at: T, body: null }, signer);
});

afterEach(() => {
  storage.close();
  rmSync(root, { recursive: true, force: true });
});

function add(rand: () => number): void {
  const city = rand() < 0.2 ? undefined : pick(rand, CITIES);
  const at = rand() < 0.05 ? -1 - Math.floor(rand() * 10) : T + Math.floor(rand() * (rand() < 0.1 ? 1_000_000 : 200));
  const h: Header = { ...template, by: pick(rand, PEOPLE), type: pick(rand, TYPES), key: `k${serial++}`, at };
  if (city === undefined) delete h.to;
  else h.to = city;
  storage.person(h.by).put(recordCid(h), encode(h), h);
}

function filterOf(rand: () => number): Filter {
  const type = rand() < 0.5 ? pick(rand, TYPES) : `${pick(rand, TYPES).split("/")[0]}/*`;
  const shape = Math.floor(rand() * 4);
  const f: Filter =
    shape === 0
      ? { by: pick(rand, PEOPLE) }
      : shape === 1
        ? { by: pick(rand, PEOPLE), type }
        : shape === 2
          ? { to: pick(rand, CITIES), type }
          : { type };
  if (rand() < 0.35) f.frontier = true;
  if (rand() < 0.3) f.since = T + Math.floor(rand() * 200);
  if (rand() < 0.3) f.until = T + 100 + Math.floor(rand() * 200);
  if (f.since !== undefined && f.until !== undefined && f.since >= f.until) delete f.until;
  return f;
}

const listed = (v: NegentropyView): string[] => Array.from({ length: v.size }, (_, i) => `${v.timestamp(i)}:${toHex(v.id(i))}`);

function same(kept: NegentropyView, fresh: NegentropyView, rand: () => number): void {
  expect(listed(kept)).toEqual(listed(fresh));
  const n = fresh.size;
  for (let k = 0; k < 10; k++) {
    const a = Math.floor(rand() * (n + 1));
    const b = a + Math.floor(rand() * (n + 1 - a));
    expect(toHex(kept.fingerprint(a, b))).toBe(toHex(fresh.fingerprint(a, b)));
  }
}

describe("kept sets", () => {
  test.each([
    ["every set kept", 1_000_000, 10_000],
    ["few items kept, the least recently compared dropped", 120, 10_000],
    ["more added at once than are worth adding one by one", 1_000_000, 5],
  ])("randomized adds and comparisons: %s", (_name, maxItems, catchUpRows) => {
    const rand = random(maxItems + catchUpRows);
    for (let i = 0; i < 50; i++) add(rand);
    const sets = new DiffSets(storage, maxItems, catchUpRows);
    for (let round = 0; round < 60; round++) {
      const adds = Math.floor(rand() * 12);
      for (let i = 0; i < adds; i++) add(rand);
      for (let k = 0; k < 6; k++) {
        const f = filterOf(rand);
        same(sets.view(f), diffSet(storage, f), rand);
      }
      expect(sets.stats.items).toBeLessThanOrEqual(maxItems);
    }
    expect(sets.stats.sets).toBeGreaterThan(0);
  });

  test("a set is read once, then kept up with what is added", () => {
    const rand = random(7);
    for (let i = 0; i < 30; i++) add(rand);
    const sets = new DiffSets(storage, 1_000_000);
    const f: Filter = { to: CITIES[0] as string, type: "ev/*" };
    const before = sets.view(f).size;
    expect(sets.stats.sets).toBe(1);
    let more = 0;
    for (let i = 0; i < 40; i++) {
      add(rand);
      more = diffSet(storage, f).size - before;
    }
    expect(sets.view(f).size).toBe(before + more);
    expect(sets.stats.sets).toBe(1);
  });

  test("a set larger than every item kept is answered and not kept", () => {
    const rand = random(8);
    for (let i = 0; i < 60; i++) add(rand);
    const sets = new DiffSets(storage, 5);
    const f: Filter = { type: "ev/*" };
    same(sets.view(f), diffSet(storage, f), rand);
    expect(sets.stats).toEqual({ sets: 0, items: 0 });
  });

  test("a frontier set keeps its cached NegentropyIndex across sequential updates, forks, merges, tombstones, and hold-back releases with byte-identical reconciliation", async () => {
    storage.close();
    let nowMs = T;
    storage = new Storage(root, { now: () => nowMs });
    const by = PEOPLE[0] as string;
    const cityA = CITIES[0] as string;
    const cityB = CITIES[1] as string;
    const putHeader = async (key: string, at: number, prev: readonly Cid[], to: string | undefined = cityA): Promise<Cid> => {
      const h = await signRecord(
        {
          by,
          ...(to === undefined ? {} : { to }),
          type: "app/listing",
          key,
          at,
          prev: [...prev].sort((a, b) => a.compare(b)),
          body: null,
        },
        signer,
      );
      const cid = recordCid(h);
      storage.person(by).put(cid, encode(h), h);
      return cid;
    };

    const k1v1 = await putHeader("k1", T + 1, []);
    const k2v1 = await putHeader("k2", T + 2, []);
    const k3v1 = await putHeader("k3", T + 3, []);

    const sets = new DiffSets(storage, 100_000);
    const cityFilter: Filter = { to: cityA, type: "app/listing", frontier: true };
    const byFilter: Filter = { by, type: "app/*", frontier: true };

    const initialCityView = sets.view(cityFilter);
    const initialByView = sets.view(byFilter);
    const frontierSpy = vi.spyOn(storage.catalog, "frontierItems");

    const reconcileBytes = (serverView: NegentropyView, clientCids: readonly Cid[]) => {
      const clientItems = clientCids.map((cid, idx) => ({ timestamp: BigInt(T + idx + 1), id: cid.bytes.subarray(4) }));
      const ne = new Negentropy(NegentropyStorage.of(clientItems), 4096);
      const replies: string[] = [];
      const have: string[] = [];
      const need: string[] = [];
      let msg: Uint8Array | null = ne.initiate();
      while (msg !== null) {
        const reply = new Negentropy(serverView, 4096).respond(msg);
        replies.push(toHex(reply));
        const step = ne.reconcile(reply);
        for (const id of step.have) have.push(toHex(id));
        for (const id of step.need) need.push(toHex(id));
        msg = step.output;
      }
      return { replies, have: have.sort(), need: need.sort() };
    };

    const assertIncrementalParity = (probeCids: readonly Cid[]) => {
      const cachedCity = sets.view(cityFilter);
      const cachedBy = sets.view(byFilter);
      expect(cachedCity).toBe(initialCityView);
      expect(cachedBy).toBe(initialByView);
      expect(frontierSpy).not.toHaveBeenCalled();

      const freshCity = diffSet(storage, cityFilter);
      const freshBy = diffSet(storage, byFilter);
      same(cachedCity, freshCity, random(99));
      same(cachedBy, freshBy, random(101));
      expect(sets.stats).toEqual({ sets: 2, items: cachedCity.size + cachedBy.size });
      expect(reconcileBytes(cachedCity, probeCids)).toEqual(reconcileBytes(freshCity, probeCids));
      expect(reconcileBytes(cachedBy, probeCids)).toEqual(reconcileBytes(freshBy, probeCids));
      frontierSpy.mockClear();
    };

    const k1v2 = await putHeader("k1", T + 10, [k1v1]);
    assertIncrementalParity([k1v1, k2v1]);

    const k1v3 = await putHeader("k1", T + 20, [k1v2]);
    assertIncrementalParity([k1v2, k3v1]);

    const k2ForkA = await putHeader("k2", T + 30, [k2v1]);
    const k2ForkB = await putHeader("k2", T + 31, [k2v1]);
    assertIncrementalParity([k1v3, k2ForkA]);

    const k2Merged = await putHeader("k2", T + 40, [k2ForkA, k2ForkB]);
    assertIncrementalParity([k2ForkA, k2ForkB]);

    const k3MovedCity = await putHeader("k3", T + 50, [k3v1], cityB);
    assertIncrementalParity([k1v3, k2Merged, k3MovedCity]);

    const futureAt = nowMs + HOLD_BACK_MS + 60_000;
    const k1Future = await putHeader("k1", futureAt, [k1v3]);
    assertIncrementalParity([k1v3, k1Future]);

    nowMs = futureAt;
    expect(storage.releaseHeldBack(nowMs)).toHaveLength(1);
    assertIncrementalParity([k1v3, k1Future, k2Merged]);
  });

  test("opens existing SQLite databases containing legacy cells tables cleanly", async () => {
    storage.close();
    const db = new DatabaseSync(join(root, HOST_DB_FILE));
    db.exec(`
      create table if not exists cells (
        by_did text not null,
        slot text not null,
        cid blob not null,
        seq integer not null,
        at integer not null,
        is_gone integer not null default 0,
        bytes blob not null,
        primary key (by_did, slot, cid)
      ) strict;
      create table if not exists cell_seq (
        by_did text primary key,
        last_seq integer not null
      ) strict, without rowid;
      create table if not exists cell_blob_refs (
        by_did text not null,
        slot text not null,
        cell_cid blob not null,
        blob_cid blob not null,
        size integer not null,
        primary key (by_did, slot, cell_cid, blob_cid)
      ) strict, without rowid;
    `);
    db.close();

    storage = new Storage(root);
    const by = PEOPLE[0] as string;
    const h = await signRecord({ by, to: CITIES[0] as string, type: "app/listing", key: "legacy", at: T + 1, body: null }, signer);
    expect(storage.person(by).put(recordCid(h), encode(h), h)).toBe(true);
    const sets = new DiffSets(storage, 1_000);
    expect(sets.view({ by, frontier: true }).size).toBe(1);
    storage.forget(by);
    expect(sets.view({ by, frontier: true }).size).toBe(0);
  });
});
