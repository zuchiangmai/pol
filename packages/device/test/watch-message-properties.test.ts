import fc from "fast-check";
import { expect, test } from "vitest";
import { parseWatchMessage, type StoredRecord } from "../src/record-db.ts";

const cid = fc.stringMatching(/^b[a-z2-7]{1,8}$/);
const stored: fc.Arbitrary<StoredRecord> = fc.record({
  cid,
  header: fc.uint8Array({ maxLength: 8 }),
  by: fc.constantFrom("did:zu:ada", "did:zu:bob"),
  type: fc.constantFrom("pol/note", "me/box"),
  key: fc.string({ maxLength: 4 }),
  to: fc.constantFrom("", "did:zu:city"),
  at: fc.oneof(fc.nat(), fc.bigInt({ min: 0n, max: 2n ** 62n })),
  body: fc.oneof(fc.constant(""), cid),
});

test("what a tab posts to its followers when records change or go is read back by them as the same changed records and, for those that went, the records as they were (fix b6efb4851)", () => {
  fc.assert(
    fc.property(fc.uniqueArray(cid, { minLength: 1, maxLength: 5 }), fc.array(stored, { maxLength: 3 }), (cids, gone) => {
      const removed = gone.map((r) => [r.cid, r] as const);
      const sent = removed.length > 0 ? { cids: [...cids], removed } : cids.length === 1 ? cids[0] : [...cids];
      const read = parseWatchMessage(structuredClone(sent));
      expect(read?.cids).toEqual(cids);
      const want = new Map(removed);
      expect(read?.removed ?? new Map()).toEqual(want);
    }),
    { numRuns: 200 },
  );
});

test("a follower reads nothing from a message that is not a list of record ids, and drops removal entries that are not a record under an id (fix b6efb4851)", () => {
  const junk = fc.oneof(
    fc.constant(null),
    fc.integer(),
    fc.boolean(),
    fc.array(fc.integer(), { minLength: 1 }),
    fc.record({ cids: fc.integer() }),
  );
  fc.assert(
    fc.property(junk, (data) => {
      expect(parseWatchMessage(data)).toBeUndefined();
    }),
    { numRuns: 100 },
  );
  fc.assert(
    fc.property(
      fc.array(cid, { maxLength: 3 }),
      fc.array(
        fc.oneof(
          fc.constant(null),
          fc.integer(),
          fc.tuple(fc.integer(), fc.object()),
          fc.tuple(cid, fc.constant(null)),
          fc.tuple(cid, fc.string()),
        ),
      ),
      (cids, bad) => {
        const read = parseWatchMessage({ cids, removed: bad });
        expect(read).toEqual({ cids });
      },
    ),
    { numRuns: 100 },
  );
});
