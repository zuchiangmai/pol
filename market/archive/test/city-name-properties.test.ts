import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { withCityName } from "../src/client/lib/city-name.ts";
import type { Archive } from "../src/model.ts";

const CITY = "did:zu:city";
const STAND_IN = "本城";

const base = (name: string, here: boolean): Archive => ({
  read: true,
  me: "",
  here: here ? { id: CITY, name, member: false, steward: false } : null,
  residents: [],
  chans: new Map(),
  blocks: new Map(),
  conns: new Map(),
  comments: new Map(),
  cities: new Map([[CITY, { id: CITY, name, members: new Set<string>(), coordinators: new Set<string>() }]]),
  tapes: new Map(),
  dests: [],
  ai: "",
  cards: false,
});

const nameArb = fc.oneof(fc.constant(""), fc.constant(STAND_IN), fc.string({ unit: "grapheme", minLength: 1, maxLength: 10 }));
const fallbackArb = fc.string({ unit: "grapheme", minLength: 1, maxLength: 10 }).filter((text) => text !== STAND_IN);

describe("the name the Archive shows for its city", () => {
  test("the shell's real name wins, then the page's own real name, then the fallback; never the stand-in, and naming again changes nothing (fix 1ba0f3ef0)", () => {
    fc.assert(
      fc.property(nameArb, nameArb, fallbackArb, fc.boolean(), (held, shell, fallback, here) => {
        const w = base(held, here);
        const out = withCityName(w, shell, fallback);
        if (!here) {
          expect(out).toBe(w);
          return;
        }
        const real = (name: string): boolean => name !== "" && name !== STAND_IN;
        const want = real(shell) ? shell : real(held) ? held : fallback;
        expect(out.here?.name).toBe(want);
        expect(out.cities.get(CITY)?.name).toBe(want);
        expect(out.here?.name).not.toBe(STAND_IN);
        if (want === held) expect(out).toBe(w);
        expect(w.here?.name).toBe(held);
        expect(withCityName(out, shell, fallback)).toBe(out);
      }),
      { numRuns: 200 },
    );
  });
});
