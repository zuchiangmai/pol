// Which record a path refers to (specs/record.md), worked out without walking all of every version's history:
// the same answers as walking it, on random histories that go through records at other paths.

import { describe, expect, test } from "vitest";
import { Cid, DRISL } from "../src/cid.ts";
import { encode } from "../src/drisl.ts";
import { compareRecent, type Header, type Held, type Lookup, type PathState, recordCid, resolvePath, sortPrev } from "../src/record.ts";

const ANA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BEN = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const T0 = 1794528000000;

/** followedBy and resolvePath as they were, kept to check the new resolvePath against. */
function followedByBefore(from: Header, lookup: Lookup): Set<string> {
  const seen = new Set<string>();
  const stack = [...from.prev];
  while (stack.length > 0) {
    const id = (stack.pop() as Cid).toString();
    if (seen.has(id)) continue;
    seen.add(id);
    const rec = lookup(id);
    if (rec) stack.push(...rec.prev);
  }
  return seen;
}

function resolvePathBefore(atPath: readonly Held[], lookup: Lookup): PathState {
  const replaced = new Set<string>();
  for (const later of atPath) for (const id of followedByBefore(later.header, lookup)) replaced.add(id);
  const current = atPath.filter((r) => !replaced.has(r.cid.toString())).sort(compareRecent);
  const top = current[0];
  return { current, refersTo: top && top.header.body !== null ? top : null };
}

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

const pick = <T>(rand: () => number, of: readonly T[]): T => of[Math.floor(rand() * of.length)] as T;

function shuffled<T>(rand: () => number, items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

const PATHS = [
  { by: ANA, type: "x/note", key: "a" },
  { by: ANA, type: "x/note", key: "b" },
  { by: BEN, type: "x/note", key: "a" },
  { by: BEN, type: "city/role", key: "join" },
] as const;
const TARGET = PATHS[0];

function record(
  path: { readonly by: string; readonly type: string; readonly key: string },
  at: number,
  prev: readonly Cid[],
  removes: boolean,
  n: number,
): Held {
  const body = removes ? null : Cid.of(DRISL, encode({ n }));
  const header: Header = { $type: "record", v: 1, ...path, at, prev: sortPrev(prev), body, pub: "z", sig: new Uint8Array(64) };
  return { cid: recordCid(header), header };
}

/**
 * Records at a few paths, one of them the path asked about. A record lists some earlier ones, of its own path or
 * another, now and then one nobody holds; one written at the path asked about usually lists what was current
 * there, as a writer does, and sometimes misses some (concurrent writers). Times are random, so that they
 * disagree with what follows what.
 */
function history(rand: () => number, n: number): Held[] {
  const out: Held[] = [];
  for (let i = 0; i < n; i++) {
    const path = rand() < 0.5 ? TARGET : pick(rand, PATHS);
    const prev: Cid[] = [];
    if (rand() < 0.7) {
      const here = out.filter((r) => r.header.key === path.key && r.header.by === path.by && r.header.type === path.type);
      const heads = resolvePathBefore(here, () => undefined).current;
      for (const h of heads) if (rand() < 0.8) prev.push(h.cid);
    }
    for (let k = Math.floor(rand() * 3); k > 0 && out.length > 0; k--) prev.push(pick(rand, out).cid);
    if (rand() < 0.05) prev.push(Cid.of(DRISL, encode({ nobody: i })));
    out.push(record(path, T0 + Math.floor(rand() * n * 2), prev, rand() < 0.15, i));
  }
  return out;
}

const names = (state: PathState) => ({
  current: state.current.map((r) => r.cid.toString()),
  refersTo: state.refersTo?.cid.toString() ?? null,
});

describe("resolvePath gives what it gave before", () => {
  test("on random histories, held in part, through records at other paths", () => {
    for (let seed = 1; seed <= 1500; seed++) {
      const rand = random(seed);
      const all = history(rand, 1 + Math.floor(rand() * 30));
      const held = all.filter(() => rand() < 0.85);
      const known = new Map(held.map((r) => [r.cid.toString(), r.header] as const));
      // A lookup that does not know every record held at the path, as the device's leaves out those held back.
      for (const r of held) if (rand() < 0.05) known.delete(r.cid.toString());
      const lookup: Lookup = (id) => known.get(id);
      const atPath = held.filter((r) => r.header.by === TARGET.by && r.header.type === TARGET.type && r.header.key === TARGET.key);
      if (atPath.length > 0 && rand() < 0.1) atPath.push(pick(rand, atPath));
      const input = shuffled(rand, atPath);
      expect(names(resolvePath(input, lookup)), `seed ${seed}`).toEqual(names(resolvePathBefore(input, lookup)));
    }
  });
});

describe("resolvePath does not walk all of every version's history", () => {
  /** A path's versions, each listing the one before, and how often the lookup was asked. */
  const versions = (n: number, also: readonly Cid[] = []) => {
    const out: Held[] = [];
    let prev: Cid[] = [];
    for (let i = 0; i < n; i++) {
      const r = record(TARGET, T0 + i, [...prev, ...also], false, i);
      out.push(r);
      prev = [r.cid];
    }
    return out;
  };
  const counting = (held: readonly Held[]) => {
    const known = new Map(held.map((r) => [r.cid.toString(), r.header] as const));
    const count = { asked: 0 };
    const lookup: Lookup = (id) => {
      count.asked++;
      return known.get(id);
    };
    return { lookup, count };
  };
  /** A city's governance chain of `n` records, each listing the one before. */
  const chain = (n: number): Held[] => {
    const out: Held[] = [];
    let prev: Cid[] = [];
    for (let i = 0; i < n; i++) {
      const r = record({ by: BEN, type: "city/role", key: `admit-${i}` }, T0 + i, prev, false, -1 - i);
      out.push(r);
      prev = [r.cid];
    }
    return out;
  };

  test("2000 versions, each listing the one before: no record is looked up", () => {
    const held = versions(2000);
    const { lookup, count } = counting(held);
    const state = resolvePath(held, lookup);
    expect(state.refersTo?.cid.toString()).toBe(held.at(-1)?.cid.toString());
    // Walking each version's history looked up about two million records.
    expect(count.asked).toBe(0);
  });

  test("a join listing the head of a 20,000-record chain: the only record at its path is current at once", () => {
    const gov = chain(20_000);
    const join = record(PATHS[3], T0 + 30_000, [gov.at(-1)?.cid as Cid], false, 1);
    const { lookup, count } = counting([...gov, join]);
    expect(resolvePath([join], lookup).refersTo?.cid.toString()).toBe(join.cid.toString());
    expect(count.asked).toBe(0);
  });

  test("two concurrent versions that both list a long chain walk it once, not once for each", () => {
    const gov = chain(5000);
    const head = gov.at(-1)?.cid as Cid;
    const first = record(TARGET, T0 + 10_000, [head], false, 1);
    const left = record(TARGET, T0 + 10_001, [first.cid, head], false, 2);
    const right = record(TARGET, T0 + 10_002, [first.cid, head], false, 3);
    const { lookup, count } = counting([...gov, first, left, right]);
    const state = resolvePath([first, left, right], lookup);
    expect(state.current.map((r) => r.cid.toString())).toEqual([right.cid.toString(), left.cid.toString()]);
    expect(count.asked).toBeLessThanOrEqual(5000 + 3);
  });
});
