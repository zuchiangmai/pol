import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createNameLookup } from "../src/client/lib/ai/names.ts";

const LEXICON = { default: { version: "test", codes: {} } };

describe("looking up indicator names, over generated load outcomes", () => {
  it("fails a lookup only while the lexicon fails to load, loads it again on the next one, and never loads it again once it has (fix 528b52342)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 12 }), async (loads) => {
        let tries = 0;
        const lookup = createNameLookup(async () => {
          const ok = loads[tries++];
          if (!ok) throw new TypeError("Failed to fetch dynamically imported module");
          return LEXICON;
        });
        let loaded = false;
        let expected = 0;
        for (const _ of loads) {
          const works: boolean = loaded || loads[expected] === true;
          if (!loaded) expected++;
          const got: unknown = await lookup(["glucose"]).then(
            (codes) => codes,
            (e: unknown) => e,
          );
          if (works) expect(got).toContain("loinc:2345-7");
          else expect(got).toBeInstanceOf(TypeError);
          loaded = works;
          expect(tries).toBe(expected);
        }
      }),
      { numRuns: 100 },
    );
  });
});
