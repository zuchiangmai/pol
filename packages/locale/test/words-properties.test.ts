import fc from "fast-check";
import { expect, test } from "vitest";
import { hashId, type ResolvedEntry, use } from "../src/locale/i18n.ts";
import { sentence } from "../src/said/index.ts";
import { applyLanguages, appWords } from "../src/words.ts";

const englishArb = fc.stringMatching(/^[A-Z][A-Za-z ,.!?]{0,30}$/);
const appArb = fc.stringMatching(/^[a-z]{1,8}$/).map((name) => `pol-${name}`);
const entry = (text: string): ResolvedEntry => ({ text, loc: "en", tier: 4, stale: false });

test("on a device that reads English, an English source is said as the app's own words for it, never as os's wording of the same source (fix 4da561c70)", async () => {
  await applyLanguages(["en"]);
  fc.assert(
    fc.property(appArb, englishArb, englishArb, fc.option(englishArb, { nil: undefined }), (app, src, osText, ownText) => {
      const id = hashId(src, "");
      const dict = new Map([["os", new Map([[id, entry(osText)]])]]);
      if (ownText !== undefined) dict.set(app, new Map([[id, entry(ownText)]]));
      use(dict, { save: false });
      const want = ownText ?? src;
      expect(appWords(app)(src)).toBe(want);
      expect(sentence(app, src)).toBe(want);
      expect(appWords("os")(src)).toBe(osText);
    }),
    { numRuns: 100 },
  );
});
