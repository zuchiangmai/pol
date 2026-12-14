import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  betweenKeys,
  type ClEntry,
  type ClMap,
  compactAntichain,
  compareBytes,
  deleteClEntry,
  encode,
  isClAlive,
  joinVv,
  type LwwReg,
  liveClEntries,
  mergeClEntry,
  mergeClMap,
  mergeLww,
  mergeMax,
  putClEntry,
  type Value,
  type ValueMap,
  type VersionVector,
  vvOrder,
  writeLww,
} from "../src/index.ts";

function expectExactBytes(a: Value, b: Value): void {
  const ba = encode(a);
  const bb = encode(b);
  expect(ba).toEqual(bb);
  expect(compareBytes(ba, bb)).toBe(0);
}

const ACTORS = ["z6MkA", "z6MkB", "z6MkC", "z6MkD"] as const;

const arbVv: fc.Arbitrary<VersionVector> = fc
  .record({
    z6MkA: fc.integer({ min: 0, max: 12 }),
    z6MkB: fc.integer({ min: 0, max: 12 }),
    z6MkC: fc.integer({ min: 0, max: 12 }),
    z6MkD: fc.integer({ min: 0, max: 12 }),
  })
  .map((raw) => {
    const out: VersionVector = {};
    for (const [k, v] of Object.entries(raw)) {
      if (v > 0) out[k] = v;
    }
    return out;
  });

const arbLww: fc.Arbitrary<LwwReg<string>> = fc.record({
  v: fc.string({ maxLength: 16 }),
  at: fc.integer({ min: 0, max: 1_000 }),
  by: fc.constantFrom(...ACTORS),
});

const arbClEntry: fc.Arbitrary<ClEntry<string>> = fc
  .tuple(fc.integer({ min: 0, max: 8 }), fc.string({ maxLength: 12 }), fc.integer({ min: 0, max: 500 }), fc.constantFrom(...ACTORS))
  .map(([n, v, at, by]) => (n % 2 === 1 ? { n, v, at, by } : { n }));

const arbClMap: fc.Arbitrary<ClMap<string>> = fc.dictionary(fc.constantFrom("k1", "k2", "k3", "k4"), arbClEntry);

describe("lattice version vectors and semilattices", () => {
  it("satisfies join-semilattice laws for VersionVector", () => {
    fc.assert(
      fc.property(arbVv, arbVv, arbVv, (a, b, c) => {
        expect(joinVv(a, b)).toEqual(joinVv(b, a));
        expect(joinVv(joinVv(a, b), c)).toEqual(joinVv(a, joinVv(b, c)));
        expect(joinVv(a, a)).toEqual(a);
        const ab = joinVv(a, b);
        expect(["equal", "dominates"]).toContain(vvOrder(ab, a));
        expect(["equal", "dominates"]).toContain(vvOrder(ab, b));
      }),
      { numRuns: 100 },
    );
  });

  it("compacts any multiset of version vectors to a pairwise-incomparable antichain", () => {
    fc.assert(
      fc.property(fc.array(arbVv, { minLength: 0, maxLength: 20 }), (list) => {
        const items = list.map((vv, idx) => ({ id: idx, vv }));
        const kept = compactAntichain(items, (x) => x.vv);
        for (let i = 0; i < kept.length; i++) {
          const left = kept[i];
          if (!left) continue;
          for (let j = i + 1; j < kept.length; j++) {
            const right = kept[j];
            if (right) expect(vvOrder(left.vv, right.vv)).toBe("concurrent");
          }
        }
        for (const item of items) {
          expect(kept.some((k) => vvOrder(k.vv, item.vv) === "equal" || vvOrder(k.vv, item.vv) === "dominates")).toBe(true);
        }
      }),
      { numRuns: 80 },
    );
  });

  it("satisfies join-semilattice laws for MaxReg, LwwReg, and ClMap", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000 }),
        fc.integer({ min: 0, max: 10_000 }),
        fc.integer({ min: 0, max: 10_000 }),
        (a, b, c) => {
          expect(mergeMax(a, b)).toBe(mergeMax(b, a));
          expect(mergeMax(mergeMax(a, b), c)).toBe(mergeMax(a, mergeMax(b, c)));
          expect(mergeMax(a, a)).toBe(a);
        },
      ),
      { numRuns: 60 },
    );

    fc.assert(
      fc.property(arbLww, arbLww, arbLww, (a, b, c) => {
        expect(mergeLww(a, b)).toEqual(mergeLww(b, a));
        expect(mergeLww(mergeLww(a, b), c)).toEqual(mergeLww(a, mergeLww(b, c)));
        expect(mergeLww(a, a)).toEqual(a);
      }),
      { numRuns: 100 },
    );

    fc.assert(
      fc.property(arbClEntry, arbClEntry, arbClEntry, (a, b, c) => {
        expect(mergeClEntry(a, b)).toEqual(mergeClEntry(b, a));
        expect(mergeClEntry(mergeClEntry(a, b), c)).toEqual(mergeClEntry(a, mergeClEntry(b, c)));
        expect(mergeClEntry(a, a)).toEqual(a);
      }),
      { numRuns: 100 },
    );

    fc.assert(
      fc.property(arbClMap, arbClMap, arbClMap, (a, b, c) => {
        expect(mergeClMap(a, b)).toEqual(mergeClMap(b, a));
        expect(mergeClMap(mergeClMap(a, b), c)).toEqual(mergeClMap(a, mergeClMap(b, c)));
        expect(mergeClMap(a, a)).toEqual(a);
      }),
      { numRuns: 80 },
    );
  });

  it("breaks ties between absent and explicit defaults only after comparing the value", () => {
    const entries: ClEntry<string>[] = [{ n: 1 }, { n: 1, by: "" }, { n: 1, at: 0 }, { n: 1, at: 0, by: "" }];
    for (const [i, a] of entries.entries()) {
      for (const b of entries.slice(i)) {
        expect(mergeClEntry(a, b)).toStrictEqual(b);
        expect(mergeClEntry(b, a)).toStrictEqual(b);
      }
    }
    const valued = { n: 1, v: "x" };
    expect(mergeClEntry(valued, { n: 1, at: 0, by: "" })).toStrictEqual(valued);
  });

  it("normalizes even-n tombstones identically across every branch of mergeClEntry and mergeClMap", () => {
    const tombstoneWithMeta: ClEntry<string> = { n: 2, at: 10, by: "z6MkA", extra: "stale" };
    const olderLive: ClEntry<string> = { n: 1, v: "hello", at: 5, by: "z6MkB" };
    const normalized: ClEntry<string> = { n: 2 };

    const fromEqual = mergeClEntry(tombstoneWithMeta, tombstoneWithMeta);
    const fromOlderLeft = mergeClEntry(olderLive, tombstoneWithMeta);
    const fromOlderRight = mergeClEntry(tombstoneWithMeta, olderLive);
    expectExactBytes(fromEqual, normalized);
    expectExactBytes(fromOlderLeft, normalized);
    expectExactBytes(fromOlderRight, normalized);
    expectExactBytes(mergeClEntry(fromEqual, fromEqual), fromEqual);
    expectExactBytes(mergeClEntry(fromEqual, tombstoneWithMeta), fromEqual);

    const mapFromEmptyLeft = mergeClMap({ k: tombstoneWithMeta }, {});
    const mapFromEmptyRight = mergeClMap({}, { k: tombstoneWithMeta });
    const mapFromSelf = mergeClMap({ k: tombstoneWithMeta }, { k: tombstoneWithMeta });
    const mapFromOlder = mergeClMap({ k: olderLive }, { k: tombstoneWithMeta });
    expectExactBytes(mapFromEmptyLeft, { k: normalized });
    expectExactBytes(mapFromEmptyRight, { k: normalized });
    expectExactBytes(mapFromSelf, { k: normalized });
    expectExactBytes(mapFromOlder, { k: normalized });
  });

  it("breaks ties commutatively by canonical DRISL bytes when wire-decoded ClEntry or LwwReg carry extra fields", () => {
    const entryA: ClEntry<string> = { n: 1, v: "same", at: 10, by: "z6MkA", extra: "from-A" };
    const entryB: ClEntry<string> = { n: 1, v: "same", at: 10, by: "z6MkA", extra: "from-B" };
    expectExactBytes(mergeClEntry(entryA, entryB), mergeClEntry(entryB, entryA));

    const lwwA: LwwReg<string> = { v: "same", at: 10, by: "z6MkA", extra: "from-A" };
    const lwwB: LwwReg<string> = { v: "same", at: 10, by: "z6MkA", extra: "from-B" };
    expectExactBytes(mergeLww(lwwA, lwwB), mergeLww(lwwB, lwwA));

    const entryWithUndef = { n: 1, v: "same", at: undefined } as unknown as ClEntry<string>;
    const entryOmitted: ClEntry<string> = { n: 1, v: "same" };
    expectExactBytes(mergeClEntry(entryWithUndef, entryOmitted), entryOmitted);
    expectExactBytes(mergeClEntry(entryOmitted, entryWithUndef), entryOmitted);
  });

  it("satisfies exact DRISL byte commutativity, associativity, and idempotence with dirty tombstones and extra wire fields", () => {
    const arbWireVal: fc.Arbitrary<Value> = fc.oneof(
      fc.constantFrom(null, true, false, 0, 1, -1, "", "same", "alt"),
      fc.constantFrom({ a: 1, b: 2 }, { b: 2, a: 1 }),
    );
    const arbExtra: fc.Arbitrary<ValueMap> = fc.oneof(
      fc.constant({}),
      fc.record({ extra: fc.constantFrom("from-A", "from-B", 1, 2) }),
      fc.record({ tag: fc.constantFrom("x", "y"), flag: fc.boolean() }),
    );
    const arbWireClEntry: fc.Arbitrary<ClEntry<Value>> = fc
      .record({
        n: fc.integer({ min: 0, max: 6 }),
        hasV: fc.boolean(),
        v: arbWireVal,
        at: fc.option(fc.constantFrom(-1, 0, 1, 2), { nil: undefined }),
        by: fc.option(fc.constantFrom("", "z6MkA", "z6MkB"), { nil: undefined }),
        extra: arbExtra,
      })
      .map((r) => {
        const out: ValueMap = { ...r.extra, n: r.n };
        if (r.hasV) out.v = r.v;
        if (r.at !== undefined) out.at = r.at;
        if (r.by !== undefined) out.by = r.by;
        return out as ClEntry<Value>;
      });
    const arbWireClMap: fc.Arbitrary<ClMap<Value>> = fc.dictionary(fc.constantFrom("k1", "k2", "k3"), arbWireClEntry, {
      maxKeys: 3,
      noNullPrototype: true,
    });
    const arbWireLww: fc.Arbitrary<LwwReg<Value>> = fc
      .record({
        v: arbWireVal,
        at: fc.constantFrom(0, 1, 2),
        by: fc.constantFrom("", "z6MkA", "z6MkB"),
        extra: arbExtra,
      })
      .map((r) => ({ ...r.extra, v: r.v, at: r.at, by: r.by }) as LwwReg<Value>);

    fc.assert(
      fc.property(arbWireClEntry, arbWireClEntry, arbWireClEntry, (a, b, c) => {
        expectExactBytes(mergeClEntry(a, b), mergeClEntry(b, a));
        expectExactBytes(mergeClEntry(mergeClEntry(a, b), c), mergeClEntry(a, mergeClEntry(b, c)));
        const aa = mergeClEntry(a, a);
        expectExactBytes(mergeClEntry(aa, aa), aa);
        expectExactBytes(mergeClEntry(aa, a), aa);
        if (a.n % 2 === 0) expectExactBytes(aa, { n: a.n });
        else expectExactBytes(aa, a);
      }),
      { numRuns: 400 },
    );

    fc.assert(
      fc.property(arbWireClMap, arbWireClMap, arbWireClMap, (a, b, c) => {
        expectExactBytes(mergeClMap(a, b), mergeClMap(b, a));
        expectExactBytes(mergeClMap(mergeClMap(a, b), c), mergeClMap(a, mergeClMap(b, c)));
        const aa = mergeClMap(a, a);
        expectExactBytes(mergeClMap(a, {}), aa);
        expectExactBytes(mergeClMap({}, a), aa);
        expectExactBytes(mergeClMap(aa, aa), aa);
      }),
      { numRuns: 300 },
    );

    fc.assert(
      fc.property(arbWireLww, arbWireLww, arbWireLww, (a, b, c) => {
        expectExactBytes(mergeLww(a, b), mergeLww(b, a));
        expectExactBytes(mergeLww(mergeLww(a, b), c), mergeLww(a, mergeLww(b, c)));
        expectExactBytes(mergeLww(a, a), a);
      }),
      { numRuns: 300 },
    );
  });

  it("handles repeated put -> delete -> re-put cycles in ClMap without tombstones growing", () => {
    const first = putClEntry(undefined, "v1", 10, "z6MkA");
    expect(isClAlive(first)).toBe(true);
    expect(first.n).toBe(1);

    const deleted = deleteClEntry(first);
    expect(isClAlive(deleted)).toBe(false);
    expect(deleted.n).toBe(2);
    expect("v" in deleted).toBe(false);

    const revived = putClEntry(deleted, "v2", 20, "z6MkB");
    expect(isClAlive(revived)).toBe(true);
    expect(revived.n).toBe(3);

    expect(mergeClEntry(first, deleted)).toEqual(deleted);
    expect(mergeClEntry(deleted, revived)).toEqual(revived);

    const map: ClMap<string> = { a: revived, b: deleted };
    expect(liveClEntries(map)).toEqual({ a: "v2" });

    const reg1 = writeLww("alpha", 100, "z6MkA");
    const reg2 = writeLww("beta", 50, "z6MkA", reg1);
    expect(reg2.at).toBe(101);
    expect(mergeLww(reg1, reg2)).toEqual(reg2);
  });

  it("maintains strict lexicographic order across randomized betweenKeys insertions", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 100 }), { minLength: 1, maxLength: 40 }), (positions) => {
        const keys: string[] = [];
        for (const raw of positions) {
          const idx = raw % (keys.length + 1);
          const before = idx > 0 ? keys[idx - 1] : undefined;
          const after = idx < keys.length ? keys[idx] : undefined;
          const next = betweenKeys(before, after);
          expect(next.length).toBeGreaterThan(0);
          expect(next.endsWith("0")).toBe(false);
          if (before !== undefined) expect(before < next).toBe(true);
          if (after !== undefined) expect(next < after).toBe(true);
          keys.splice(idx, 0, next);
        }
        for (let i = 1; i < keys.length; i++) {
          expect((keys[i - 1] ?? "") < (keys[i] ?? "")).toBe(true);
        }
      }),
      { numRuns: 80 },
    );
  });
});
