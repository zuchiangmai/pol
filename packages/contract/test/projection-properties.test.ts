import { Cid, DRISL, type Header, RAW } from "@pol/zu";
import fc from "fast-check";
import { expect, test } from "vitest";
import { compareCid, EMPTY_PATHS, entriesOf, latest, type Paths } from "../src/projection.ts";
import type { HeldRecord } from "../src/records.ts";

const cidArb = fc
  .tuple(fc.constantFrom(DRISL, RAW), fc.uint8Array({ minLength: 32, maxLength: 32 }))
  .map(([codec, digest]) => Cid.fromBytes(Uint8Array.from([1, codec, 0x12, 0x20, ...digest])));

const byteOrder = (a: Cid, b: Cid): number => {
  for (let i = 0; i < a.bytes.length; i++) {
    const diff = (a.bytes[i] ?? 0) - (b.bytes[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

const formArb = fc.constantFrom("cid", "string") as fc.Arbitrary<"cid" | "string">;
const asForm = (cid: Cid, form: "cid" | "string"): Cid | string => (form === "cid" ? cid : cid.toString());

test("two CIDs compare as their binary bytes do, in either order and whether each is given as a CID or as its string (fix 7edabcbc4)", () => {
  fc.assert(
    fc.property(cidArb, cidArb, formArb, formArb, (a, b, formA, formB) => {
      const said = compareCid(asForm(a, formA), asForm(b, formB));
      expect(Math.sign(said)).toBe(Math.sign(byteOrder(a, b)));
      expect(Math.sign(compareCid(asForm(b, formB), asForm(a, formA)))).toBe(-Math.sign(said));
      expect(compareCid(asForm(a, formA), asForm(a, formB))).toBe(0);
    }),
    { numRuns: 200 },
  );
});

function held(cid: Cid, at: number, text: string): HeldRecord {
  const header: Header = {
    $type: "record",
    v: 1,
    by: "did:zu:alice",
    type: "notice/post",
    key: "same",
    at,
    prev: [],
    body: null,
    pub: "zpub",
    sig: new Uint8Array(64),
  };
  return { cid, header, body: { text } };
}

test("of records on one path, the one with the latest time and then the highest binary CID wins, whatever order they arrive in (fix 7edabcbc4)", () => {
  fc.assert(
    fc.property(
      fc
        .uniqueArray(fc.tuple(cidArb, fc.integer({ min: 1, max: 3 })), {
          minLength: 2,
          maxLength: 6,
          selector: ([cid]) => cid.toString(),
        })
        .chain((records) => fc.shuffledSubarray(records, { minLength: records.length, maxLength: records.length })),
      (records) => {
        const winner = [...records].sort(([cidA, atA], [cidB, atB]) => atB - atA || byteOrder(cidB, cidA))[0];
        let state: Paths<string> = EMPTY_PATHS;
        for (const [cid, at] of records) {
          state = latest(state, held(cid, at, cid.toString()), (record) => String(record.body?.text));
        }
        expect(entriesOf(state).map((entry) => entry.cid)).toEqual([winner?.[0].toString()]);
      },
    ),
    { numRuns: 200 },
  );
});
