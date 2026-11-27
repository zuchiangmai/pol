// The sets the host keeps between comparisons (sets.ts) answer as a set read
// for the request would: whatever was added since, in whatever order, to
// whichever person, city and type, through whatever path, and however many
// sets are kept.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encode, fromHex, type Header, type NegentropyView, recordCid, secretKeySigner, signRecord, toHex } from "@pol/zu";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { DiffSets, diffSet, type Filter, Storage } from "../src/index.ts";

const signer = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const PEOPLE = ["did:zu:aaaaaaaaaaaaaaaaaaaaaaaa", "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb", "did:zu:cccccccccccccccccccccccc"];
const CITIES = ["did:zu:q4cm5j2xk7hvn3oaz6t2wplb", "did:zu:othercityothercityothe"];
const TYPES = ["ev/event", "ev/join", "chat/msg"];
const T = 1794528000000;

/** A small deterministic generator (mulberry32). */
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

/**
 * Keeps a header as a delivery would, in its writer's store and the catalog. The store checks no signature, so one
 * signed header is varied: what is compared is the header's place in a set, not whether it checks.
 */
function add(rand: () => number): void {
  const city = rand() < 0.2 ? undefined : pick(rand, CITIES);
  // Some at the same time as others, a few far back, one in a while before 1970 (not an item).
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
  if (rand() < 0.3) f.since = T + Math.floor(rand() * 200);
  if (rand() < 0.3) f.until = T + 100 + Math.floor(rand() * 200);
  if (f.since !== undefined && f.until !== undefined && f.since >= f.until) delete f.until;
  return f;
}

const listed = (v: NegentropyView): string[] => Array.from({ length: v.size }, (_, i) => `${v.timestamp(i)}:${toHex(v.id(i))}`);

/** The kept set answers as the set read now: the same items in the same order, the same fingerprints. */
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
});
