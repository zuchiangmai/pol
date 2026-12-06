// @vitest-environment happy-dom

import fc from "fast-check";
import { afterEach, expect, test, vi } from "vitest";
import { chosen, clean, followsBrowser, type Layer, type Meta, packsFor, prefs, resolve, SOURCE } from "../src/locale/i18n.ts";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

const LOCALES = ["en", "ja", "fr", "zh-Hans", "zh-Hant"] as const;
const DOMAINS = ["clock", "os"] as const;
const IDS = ["a", "b", "c", "d", "e"] as const;

const idArb = fc.constantFrom(...IDS);
const entriesArb = fc.dictionary(idArb, fc.stringMatching(/^[A-Za-z<&" ]{1,12}$/), { maxKeys: IDS.length });
const layerArb: fc.Arbitrary<Layer> = fc.record({
  domain: fc.constantFrom(...DOMAINS),
  locale: fc.constantFrom(...LOCALES),
  tier: fc.integer({ min: 1, max: 5 }),
  entries: entriesArb,
  safe: fc.boolean(),
  builtin: fc.boolean(),
  at: fc.nat({ max: 5 }),
});
const metaDomainArb = fc.record({
  key: fc.subarray([...IDS]),
  prev: fc.dictionary(idArb, fc.subarray([...IDS], { minLength: 1 }), { maxKeys: IDS.length }),
});
const metaArb: fc.Arbitrary<Meta> = fc.record({ clock: metaDomainArb, os: metaDomainArb });
const chainArb = fc.uniqueArray(fc.constantFrom(...LOCALES), { minLength: 1, maxLength: LOCALES.length });

test("a resolved sentence comes from a pack of the chain, and one held over from an earlier sentence is never the source language's (fix 90fbfb7a2)", () => {
  fc.assert(
    fc.property(chainArb, fc.array(layerArb, { maxLength: 8 }), metaArb, (chain, layers, meta) => {
      const packs = packsFor(chain);
      for (const [domain, got] of resolve(chain, layers, meta)) {
        const said = (loc: string, id: string): readonly string[] =>
          layers
            .filter((l) => l.domain === domain && l.locale === loc)
            .flatMap((l) => [l.entries?.[id]].filter((text): text is string => typeof text === "string"))
            .flatMap((text) => [text, clean(text)]);
        for (const [id, entry] of got) {
          expect(packs).toContain(entry.loc);
          if (!entry.stale) {
            expect(said(entry.loc, id)).toContain(entry.text);
            continue;
          }
          expect(entry.loc).not.toBe(SOURCE);
          const olds = meta[domain]?.prev?.[id] ?? [];
          expect(olds.flatMap((old) => said(entry.loc, old))).toContain(entry.text);
        }
      }
    }),
    { numRuns: 200 },
  );
});

const tagArb = fc.constantFrom("en", "en-US", "fr-FR", "ja", "th", "zh-CN", "zh", "zh-TW", "de", "pt-BR");
const browserArb = fc.uniqueArray(tagArb, { minLength: 1, maxLength: 4 });

test("the browser's languages are read as it names them unless a language was picked on this device: never picked, or picked following the browser (fix c7e3c90b8)", () => {
  fc.assert(
    fc.property(browserArb, fc.option(fc.array(tagArb, { maxLength: 3 }), { nil: undefined }), (browser, kept) => {
      localStorage.clear();
      if (kept !== undefined) localStorage.setItem("pol.langs", JSON.stringify(kept));
      const spy = vi.spyOn(navigator, "languages", "get").mockReturnValue(browser);
      const picked = kept !== undefined && kept.length > 0;
      expect(prefs()).toEqual(picked ? kept : browser);
      expect(followsBrowser()).toBe(!picked);
      expect(chosen()).toBe(kept !== undefined);
      spy.mockRestore();
    }),
    { numRuns: 100 },
  );
});
