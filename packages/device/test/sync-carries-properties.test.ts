import fc from "fast-check";
import { afterEach, expect, test } from "vitest";
import { BOB, CITY, type Rig, rig, T } from "./rig.ts";

const POST = "app/board/post";
const OTHER = "did:zu:othercityothercityothero";
const toArb = fc.constantFrom(undefined, CITY, OTHER, BOB);

let rigs: Rig[] = [];
afterEach(async () => {
  for (const r of rigs) await r.stop();
  rigs = [];
});

test("before the places are up, a sync told its city counts as its to send only what is addressed to that city, and one told nothing counts everything (fix 730618ef9)", async () => {
  const told = ["", CITY, OTHER] as const;
  for (const city of told) rigs.push(await rig({ offline: true, sync: { city } }));
  const written: (string | undefined)[] = [];
  let n = 0;
  await fc.assert(
    fc.asyncProperty(fc.array(toArb, { minLength: 1, maxLength: 4 }), async (batch) => {
      for (const to of batch) {
        const key = `k${n++}`;
        for (const r of rigs) {
          await r.granted([POST], (store) =>
            store.write({ type: POST, key, ...(to === undefined ? {} : { to }), body: { text: key }, at: T + n }),
          );
        }
        written.push(to);
      }
      told.forEach((city, at) => {
        const want = city === "" ? written.length : written.filter((to) => to === city).length;
        expect(rigs[at]?.device.sync.status().pending, city).toBe(want);
      });
    }),
    { numRuns: 15 },
  );
}, 20_000);
