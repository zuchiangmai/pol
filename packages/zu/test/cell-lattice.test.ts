import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  betweenKeys,
  blobRef,
  type ClEntry,
  type ClMap,
  cellCid,
  compactAntichain,
  decodeCell,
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
  padCellPlain,
  putClEntry,
  randomSecretKey,
  SIGNED_KINDS,
  secretKeySigner,
  signCell,
  tickVv,
  unpadCellPlain,
  type VersionVector,
  verifyCell,
  vvOrder,
  writeLww,
} from "../src/index.ts";

const ALICE = "did:web:alice.example";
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

describe("StateCell signing, padding, and verification", () => {
  it("registers cell in SIGNED_KINDS and pads/unpads plaintexts to block multiples", () => {
    expect(SIGNED_KINDS.cell).toBe(1);
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 0, maxLength: 3_000 }), (plain) => {
        const padded = padCellPlain(plain);
        expect(padded.length % 1024).toBe(0);
        expect(padded.length).toBeGreaterThanOrEqual(1024);
        const recovered = unpadCellPlain(padded);
        expect(recovered).toEqual(plain);
      }),
      { numRuns: 50 },
    );
    expect(unpadCellPlain(new Uint8Array([0, 0]))).toBeUndefined();
  });

  it("signs, decodes, and verifies live cells and tombstones while rejecting invalid ones", async () => {
    const signer = secretKeySigner(randomSecretKey());
    const pub = signer.pub;
    const otherPub = secretKeySigner(randomSecretKey()).pub;

    const ref = blobRef(new Uint8Array([1, 2, 3, 4]), "application/octet-stream");
    const vv = tickVv({}, pub);
    const cell = await signCell(
      {
        by: ALICE,
        slot: "slot-alpha",
        vv,
        at: 1_700_000_000_000,
        kv: 1,
        box: new Uint8Array([9, 8, 7]),
        blobs: [ref],
      },
      signer,
    );

    const decoded = decodeCell(encode(cell));
    expect(typeof decoded).not.toBe("string");
    const ok = await verifyCell(decoded as typeof cell, {
      isCurrentKey: (by, k) => by === ALICE && k === pub,
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.cid.equals(cellCid(cell))).toBe(true);

    const revoked = await verifyCell(cell, {
      isCurrentKey: () => false,
    });
    expect(revoked.ok).toBe(false);
    if (!revoked.ok) expect(revoked.invalid).toBe("pub");

    const tampered = { ...cell, box: new Uint8Array([1, 2, 3]) };
    const badSig = await verifyCell(tampered, {
      isCurrentKey: () => true,
    });
    expect(badSig.ok).toBe(false);
    if (!badSig.ok) expect(badSig.invalid).toBe("sig");

    const missingSelfVv = await signCell(
      {
        by: ALICE,
        slot: "slot-beta",
        vv: { [pub]: 2, [otherPub]: 1 },
        at: 1_700_000_000_001,
        kv: 2,
        box: null,
      },
      signer,
    );
    const okTombstone = await verifyCell(missingSelfVv, {
      isCurrentKey: (by, k) => by === ALICE && k === pub,
    });
    expect(okTombstone.ok).toBe(true);

    await expect(
      signCell(
        {
          by: ALICE,
          slot: "slot-gamma",
          vv: { [otherPub]: 1 },
          at: 1_700_000_000_002,
          kv: 1,
          box: new Uint8Array([1]),
        },
        signer,
      ),
    ).rejects.toThrow();

    await expect(
      signCell(
        {
          by: ALICE,
          slot: "slot-delta",
          vv,
          at: 1_700_000_000_003,
          kv: 1,
          box: null,
          blobs: [ref],
        },
        signer,
      ),
    ).rejects.toThrow();
  });
});
