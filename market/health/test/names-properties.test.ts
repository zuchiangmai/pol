import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { withoutAbbr } from "../src/client/names.ts";

const arbAbbr = fc.stringMatching(/^[A-Z][A-Za-z0-9]{1,5}$/);
const arbSlashAbbr = fc.tuple(fc.stringMatching(/^[A-Z]{1,3}$/), fc.stringMatching(/^[A-Z]{1,3}$/)).map(([a, b]) => `${a}/${b}`);
const arbBracketAbbr = fc
  .tuple(fc.integer({ min: 1, max: 99 }), fc.stringMatching(/^[A-Z]{1,3}$/), fc.stringMatching(/^[A-Z][0-9]$/))
  .map(([n, inner, tail]) => `${n}(${inner})${tail}`);
const arbBase = fc.oneof(fc.stringMatching(/^[一-龥]{2,8}$/), fc.stringMatching(/^[A-Z][a-z]{6,12}$/));
const arbOther = fc.oneof(fc.stringMatching(/^[一-龥]{1,4}$/), fc.stringMatching(/^[0-9]{4}$/));
const arbCase = fc.constantFrom(
  (s: string) => s,
  (s: string) => s.toLowerCase(),
  (s: string) => s.toUpperCase(),
);

describe("a lab name shown beside its abbreviation, over generated names", () => {
  it("takes the abbreviation out of the name's brackets or from either side of a slash, whatever its letter case (fix 58b58d1d3)", () => {
    fc.assert(
      fc.property(arbBase, arbAbbr, arbCase, (base, abbr, recase) => {
        const printed = recase(abbr);
        expect(withoutAbbr(`${base}(${printed})`, abbr)).toBe(base);
        expect(withoutAbbr(`${base}（${printed}）`, abbr)).toBe(base);
        expect(withoutAbbr(`${base} (${printed})`, abbr)).toBe(base);
        expect(withoutAbbr(`${base}/${printed}`, abbr)).toBe(base);
        expect(withoutAbbr(`${printed}/${base}`, abbr)).toBe(base);
      }),
      { numRuns: 200 },
    );
  });

  it("keeps what else the brackets hold when the abbreviation is taken out of them (fix 58b58d1d3)", () => {
    fc.assert(
      fc.property(arbBase, arbAbbr, arbOther, fc.boolean(), (base, abbr, other, first) => {
        const inner = first ? `${abbr}，${other}` : `${other}，${abbr}`;
        expect(withoutAbbr(`${base}（${inner}）`, abbr)).toBe(`${base}（${other}）`);
      }),
      { numRuns: 200 },
    );
  });

  it("names a row printed as its abbreviation alone in English when there is one, and never leaves the name empty (fix 58b58d1d3)", () => {
    fc.assert(
      fc.property(arbAbbr, arbCase, fc.option(arbBase, { nil: null }), (abbr, recase, en) => {
        for (const printed of [recase(abbr), `(${recase(abbr)})`, ` ${recase(abbr)} `]) {
          expect(withoutAbbr(printed, abbr, en)).toBe(en ?? abbr);
        }
      }),
      { numRuns: 200 },
    );
  });

  it("takes out an abbreviation that itself holds a slash or brackets (fix a38eeaee7)", () => {
    fc.assert(
      fc.property(arbBase, fc.oneof(arbSlashAbbr, arbBracketAbbr), arbCase, (base, abbr, recase) => {
        expect(withoutAbbr(`${base}(${recase(abbr)})`, abbr)).toBe(base);
        expect(withoutAbbr(`${base}（${recase(abbr)}）`, abbr)).toBe(base);
      }),
      { numRuns: 200 },
    );
  });

  it("keeps the brackets and the spacing the name was printed with when other words stay inside them (fix a38eeaee7)", () => {
    fc.assert(
      fc.property(arbBase, arbAbbr, arbOther, fc.boolean(), (base, abbr, other, first) => {
        const inner = first ? `${abbr}, ${other}` : `${other}, ${abbr}`;
        expect(withoutAbbr(`${base} (${inner})`, abbr)).toBe(`${base} (${other})`);
        expect(withoutAbbr(`${base}(${inner})`, abbr)).toBe(`${base}(${other})`);
      }),
      { numRuns: 200 },
    );
  });
});
