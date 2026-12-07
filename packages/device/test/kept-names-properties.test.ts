import fc from "fast-check";
import { expect, test } from "vitest";
import { type FreeLocks, noteOpened, sweepIdle } from "../src/kept-names.ts";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const KEY = "pol.kept";
const FAMILY = "pol-records:pub:";
const NAMES = [
  "pol-records:pub:a",
  "pol-records:pub:b",
  "pol-records:pub:c",
  "pol-records:pub:own",
  "pol-files:pub:a",
  "pol-files:pub:b",
  "pol-records:a",
] as const;
const OWN = "pol-records:pub:own";
const lockNames = (name: string) => [`pol-opfs-lock:${name}`, `pol-idb:${name}`];

function memoryStorage(seed: Record<string, number>) {
  const kept = new Map<string, string>([[KEY, JSON.stringify(seed)]]);
  let writes = 0;
  return {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => {
      writes++;
      kept.set(k, v);
    },
    book: (): Record<string, number> => JSON.parse(kept.get(KEY) ?? "{}"),
    writes: () => writes,
  };
}

function heldLocks(byPages: ReadonlySet<string>) {
  const taken = new Set<string>();
  const locks: FreeLocks = {
    async request(name, _options, callback) {
      if (byPages.has(name) || taken.has(name)) return callback(null);
      taken.add(name);
      try {
        return await callback({});
      } finally {
        taken.delete(name);
      }
    },
  };
  return { locks, taken };
}

const now = 1_000 * DAY;
const entry = fc.record({
  name: fc.constantFrom(...NAMES),
  ageDays: fc.integer({ min: 0, max: 8 }),
  extraMs: fc.integer({ min: -2, max: 2 }),
});

test("a sweep lets go exactly the family's public copies, not its own, idle at least the days, whose locks no page holds and whose drop succeeds, and the book loses exactly those (fix a3464f4a4)", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(entry, { maxLength: 8 }),
      fc.integer({ min: 1, max: 6 }),
      fc.subarray(NAMES.flatMap(lockNames)),
      fc.subarray([...NAMES]),
      async (entries, days, heldByPages, failing) => {
        const seed: Record<string, number> = {};
        for (const e of entries) seed[e.name] = now - e.ageDays * DAY + e.extraMs;
        const storage = memoryStorage(seed);
        const fails = new Set<string>(failing);
        const held = new Set(heldByPages);
        const { locks, taken } = heldLocks(held);
        const dropped: string[] = [];
        const gone = await sweepIdle({
          storage,
          locks,
          family: FAMILY,
          own: OWN,
          days,
          now,
          held: lockNames,
          drop: async (name) => {
            expect(lockNames(name).every((l) => taken.has(l))).toBe(true);
            dropped.push(name);
            return !fails.has(name);
          },
        });
        const eligible = Object.entries(seed)
          .filter(([name, at]) => name.startsWith(FAMILY) && name !== OWN && now - at >= days * DAY)
          .map(([name]) => name);
        const free = eligible.filter((name) => lockNames(name).every((l) => !held.has(l)));
        expect(dropped).toEqual(free);
        expect(gone).toEqual(free.filter((name) => !fails.has(name)));
        const left = { ...seed };
        for (const name of gone) delete left[name];
        expect(storage.book()).toEqual(left);
      },
    ),
    { numRuns: 200 },
  );
});

test("noting a public copy opened writes its time at most once an hour and never notes anything else (fix a3464f4a4)", () => {
  fc.assert(
    fc.property(
      fc.array(fc.record({ name: fc.constantFrom(...NAMES), stepMs: fc.integer({ min: 0, max: 2 * HOUR }) }), { maxLength: 12 }),
      (opens) => {
        const storage = memoryStorage({});
        const model: Record<string, number> = {};
        let at = now;
        let writes = 0;
        for (const { name, stepMs } of opens) {
          at += stepMs;
          noteOpened(storage, name, at);
          if (/^pol-(records|files):pub:/.test(name) && (model[name] ?? 0) <= at - HOUR) {
            model[name] = at;
            writes++;
          }
        }
        expect(storage.book()).toEqual(model);
        expect(storage.writes()).toBe(writes);
      },
    ),
    { numRuns: 200 },
  );
});
