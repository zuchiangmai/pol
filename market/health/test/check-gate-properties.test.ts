import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { checkGate } from "../src/client/db/check-gate.ts";

const READS = ["latest", "sources", "batches", "counts", "chatSessions", "chatRead", "aiObservations", "aiSearchReports", "syncJoinable"];
const WRITES = ["enterManual", "confirmReview", "eraseBatch", "eraseSource", "syncExport", "exportPlain", "addMessage", "ingestOcr"];

type Call = { op: string } | { run: true };
const arbCall: fc.Arbitrary<Call> = fc.oneof(
  { weight: 4, arbitrary: fc.constantFrom(...READS).map((op) => ({ op })) },
  { weight: 2, arbitrary: fc.constantFrom(...WRITES).map((op) => ({ op })) },
  { weight: 1, arbitrary: fc.string({ maxLength: 12 }).map((s) => ({ op: `x-${s}` })) },
  { weight: 1, arbitrary: fc.constant({ run: true as const }) },
);
const arbFound = fc.array(fc.string({ minLength: 1, maxLength: 20 }), { maxLength: 3 });

describe("the integrity check before writes, over generated calls", () => {
  it("runs the due check exactly once, before the first call that is not a plain read, and hands what it found to that call alone (fix 8bd0dd0c4)", () => {
    fc.assert(
      fc.property(fc.array(arbCall, { maxLength: 20 }), arbFound, (calls, found) => {
        let runs = 0;
        const gate = checkGate(() => {
          runs++;
          return found;
        }, true);
        let checked = false;
        for (const call of calls) {
          const read = "op" in call && READS.includes(call.op);
          const got = "op" in call ? gate.before(call.op) : gate.run();
          expect(got).toEqual(read || checked ? [] : found);
          if (!read) checked = true;
          expect(runs).toBe(checked ? 1 : 0);
        }
      }),
      { numRuns: 200 },
    );
  });
});
