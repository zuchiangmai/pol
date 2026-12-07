import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { Cid, DRISL, decode, encode, isValue, RAW, sortPrev, toJson, type Value } from "../src/index.ts";

type Make = (cid: Cid) => Cid;

function foreignCid(source: Cid, branded: boolean): Cid {
  const Legacy = (() =>
    class Cid {
      readonly bytes: Uint8Array;
      constructor(bytes: Uint8Array) {
        this.bytes = bytes.slice();
      }
      toString(): string {
        return source.toString();
      }
      toJSON(): { $link: string } {
        return { $link: this.toString() };
      }
    })();
  class Minified {
    readonly bytes: Uint8Array;
    constructor(bytes: Uint8Array) {
      this.bytes = bytes.slice();
    }
    toString(): string {
      return source.toString();
    }
    toJSON(): { $link: string } {
      return { $link: this.toString() };
    }
  }
  Object.defineProperty(Minified.prototype, Symbol.for("pol.zu.cid"), { value: true });
  return (branded ? new Minified(source.bytes) : new Legacy(source.bytes)) as unknown as Cid;
}

const cidArb: fc.Arbitrary<Cid> = fc
  .tuple(fc.constantFrom(DRISL, RAW), fc.uint8Array({ maxLength: 24 }))
  .map(([codec, data]) => Cid.of(codec, data));

const treeArb: fc.Arbitrary<(make: Make) => Value> = fc.letrec<{ tree: (make: Make) => Value }>((tie) => ({
  tree: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    cidArb.map((cid) => (make: Make) => make(cid)),
    fc.string({ maxLength: 8 }).map((text) => () => text),
    fc.integer({ min: -1000, max: 1000 }).map((n) => () => n),
    fc.uint8Array({ maxLength: 8 }).map((bytes) => () => bytes),
    fc.array(tie("tree"), { maxLength: 4 }).map((items) => (make: Make) => items.map((item) => item(make))),
    fc
      .dictionary(fc.stringMatching(/^[a-z]{1,4}$/), tie("tree"), { maxKeys: 4 })
      .map((entries) => (make: Make) => Object.fromEntries(Object.entries(entries).map(([key, item]) => [key, item(make)]))),
  ),
})).tree;

describe("a Cid made by another copy of the class is the same link everywhere", () => {
  test("any value holding links from another copy of Cid is a value, and encodes to the same bytes and the same JSON as with this copy's links (fix 677dc5cd3)", () => {
    fc.assert(
      fc.property(treeArb, fc.boolean(), (tree, branded) => {
        const own = tree((cid) => cid);
        const foreign = tree((cid) => foreignCid(cid, branded));
        expect(isValue(foreign)).toBe(true);
        const bytes = encode(foreign);
        expect(bytes).toEqual(encode(own));
        expect(toJson(foreign)).toEqual(toJson(own));
        expect(toJson(decode(bytes))).toEqual(toJson(own));
      }),
      { numRuns: 150 },
    );
  });

  test("links from another copy of Cid sort and collapse as this copy's do (fix 677dc5cd3)", () => {
    fc.assert(
      fc.property(fc.array(cidArb, { maxLength: 8 }), fc.boolean(), (cids, branded) => {
        const again = [...cids, ...cids.slice(0, 2)];
        const sorted = sortPrev(again.map((cid) => foreignCid(cid, branded)));
        expect(sorted.map(String)).toEqual(sortPrev(again).map(String));
        for (let i = 1; i < sorted.length; i++) expect((sorted[i - 1] as Cid).compare(sorted[i] as Cid)).toBeLessThan(0);
      }),
      { numRuns: 100 },
    );
  });
});
