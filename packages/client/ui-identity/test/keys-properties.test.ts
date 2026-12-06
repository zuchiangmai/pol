import type { KeyringKv } from "@pol/contract/identity";
import fc from "fast-check";
import { afterEach, expect, test, vi } from "vitest";
import { type Held, keysHere } from "../src/keys.ts";

afterEach(() => vi.restoreAllMocks());

const DIDS = ["did:zu:ada", "did:zu:bo", "did:zu:cy", "did:zu:di"] as const;
const heldOf = (did: string): Held => ({ did, secret: new Uint8Array(32).fill(DIDS.indexOf(did as (typeof DIDS)[number]) + 1) });

function memoryKv(): KeyringKv {
  const map = new Map<string, Uint8Array>();
  return {
    get: async (key) => {
      const value = map.get(key);
      return value ? new Uint8Array(value) : undefined;
    },
    entries: async () => [...map.entries()].map(([key, value]) => [key, new Uint8Array(value)] as const),
    put: async (key, value) => void map.set(key, new Uint8Array(value)),
    delete: async (key) => void map.delete(key),
    batch: async (puts, deletes) => {
      for (const key of deletes) map.delete(key);
      for (const [key, value] of puts) map.set(key, new Uint8Array(value));
    },
    close: () => {},
  };
}

type Step =
  | { readonly op: "save"; readonly did: string; readonly activate: boolean }
  | { readonly op: "activate"; readonly did: string }
  | { readonly op: "deactivate" }
  | { readonly op: "forget"; readonly did: string };

const didArb = fc.constantFrom(...DIDS);
const stepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ op: fc.constant("save" as const), did: didArb, activate: fc.boolean() }) },
  { weight: 4, arbitrary: fc.record({ op: fc.constant("activate" as const), did: didArb }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant("deactivate" as const) }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant("forget" as const), did: didArb }) },
);
const clockArb = fc.oneof(
  fc.constant([1_800_000_000_000]),
  fc.array(fc.integer({ min: 1_800_000_000_000, max: 1_800_000_000_003 }), { minLength: 1, maxLength: 6 }),
);

test("the keyring lists the account in use first and the others by how recently each was switched to, even when the clock stands still or runs back (fix 4fde42b02)", async () => {
  await fc.assert(
    fc.asyncProperty(fc.boolean(), clockArb, fc.array(stepArb, { minLength: 1, maxLength: 14 }), async (overKv, clock, steps) => {
      let tick = 0;
      vi.spyOn(Date, "now").mockImplementation(() => clock[tick++ % clock.length] ?? 0);
      const keys = keysHere(overKv ? memoryKv() : undefined);
      let recent: string[] = [];
      let current: string | undefined;
      const touch = (did: string): void => {
        recent = [did, ...recent.filter((one) => one !== did)];
      };
      for (const step of steps) {
        if (step.op === "save") {
          await keys.save(heldOf(step.did), step.activate);
          if (step.activate || !recent.includes(step.did)) touch(step.did);
          if (step.activate) current = step.did;
        } else if (step.op === "activate") {
          const known = recent.includes(step.did);
          expect(await keys.activate(step.did)).toBe(known);
          if (known) {
            touch(step.did);
            current = step.did;
          }
        } else if (step.op === "deactivate") {
          await keys.deactivate();
          current = undefined;
        } else {
          await keys.forget(step.did);
          recent = recent.filter((one) => one !== step.did);
          if (current === step.did) current = undefined;
        }
        const want = current === undefined ? recent : [current, ...recent.filter((one) => one !== current)];
        expect((await keys.list()).map((held) => held.did)).toEqual(want);
        expect((await keys.load())?.did).toBe(current);
      }
    }),
    { numRuns: 100 },
  );
});
