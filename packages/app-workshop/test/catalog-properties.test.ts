import { SHORT_NAME, type ShippedEntry, shippedCatalogOf } from "@pol/contract/market";
import fc from "fast-check";
import { expect, test } from "vitest";

const FILLS_MAX = 64;

const entryOf = (fills: readonly string[]): ShippedEntry => ({
  name: "events",
  title: "Events",
  summary: "What is on in the city",
  version: "0.2.0",
  category: "events",
  icon: "p-theatre",
  color: "rose",
  default: false,
  for: ["resident"],
  desk: true,
  cid: "bafkreitestcid0001",
  grants: {},
  services: [],
  fills,
});

const shortArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,31}$/);
const fillsArb = fc.array(fc.oneof({ weight: 4, arbitrary: shortArb }, { weight: 1, arbitrary: fc.string({ maxLength: 40 }) }), {
  maxLength: 160,
});

const manyArb = fc.uniqueArray(shortArb, { minLength: FILLS_MAX + 1, maxLength: 2 * FILLS_MAX });

function fillsOf(fills: readonly string[]): readonly string[] {
  const [listing] = shippedCatalogOf([entryOf(fills)]).listings;
  if (!listing) throw new Error("no listing");
  return listing.fills ?? [];
}

test("a catalogue entry's fills are short app names only, each of them named by the entry, once each and in order (fix c1b949c9d)", () => {
  fc.assert(
    fc.property(fillsArb, (fills) => {
      const got = fillsOf(fills);
      const given = new Set(fills);
      for (const name of got) {
        expect(name).toMatch(SHORT_NAME);
        expect(given.has(name)).toBe(true);
      }
      expect(got).toEqual([...new Set(got)].sort());
      expect(fillsOf([...fills].reverse())).toEqual(got);
      expect(fillsOf([...fills, ...fills])).toEqual(got);
      expect(fillsOf(got)).toEqual(got);
    }),
    { numRuns: 100 },
  );
});

test("a catalogue entry's fills never pass 64 names, and below that no short name the entry gives is lost (fix 908100ebd)", () => {
  fc.assert(
    fc.property(fc.oneof(fillsArb, manyArb), (fills) => {
      const got = fillsOf(fills);
      const valid = [...new Set(fills.filter((name) => SHORT_NAME.test(name)))].sort();
      expect(got.length).toBe(Math.min(valid.length, FILLS_MAX));
      expect(got).toEqual(valid.slice(0, got.length));
    }),
    { numRuns: 100 },
  );
});
