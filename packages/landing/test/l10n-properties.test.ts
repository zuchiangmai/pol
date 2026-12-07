import fc from "fast-check";
import { expect, test, vi } from "vitest";
import { prefs } from "../../locale/src/locale/i18n.ts";
import { readPreferredLanguages } from "../src/l10n.ts";
import type { StorageLike } from "../src/storage.ts";

const PICKS = ["pol.langs", "sibian-os:langs", "sibian-os:lang"];

function storageOf(items: Readonly<Record<string, string>>): StorageLike {
  const kept = new Map(Object.entries(items));
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => void kept.set(key, value),
    removeItem: (key) => void kept.delete(key),
  };
}

const tagArb = fc.constantFrom("en", "en-US", "fr-FR", "ja", "th", "zh-CN", "zh", "zh-TW", "de", "pt-BR");
const browserArb = fc.uniqueArray(tagArb, { minLength: 1, maxLength: 4 });
const otherKeysArb = fc.dictionary(
  fc.stringMatching(/^(?:pol|sibian-os)[.:][a-z-]{1,10}$/).filter((key) => !PICKS.includes(key)),
  fc.string({ maxLength: 12 }),
  { maxKeys: 4 },
);
const pickArb = fc.oneof(
  fc.constant({ items: {}, picked: undefined }),
  fc.constant({ items: { "pol.langs": "[]" }, picked: undefined }),
  fc
    .string({ maxLength: 6 })
    .filter((value) => value !== "zh" && value !== "en")
    .map((value) => ({ items: { "sibian-os:lang": value }, picked: undefined })),
  browserArb.map((list) => ({ items: { "pol.langs": JSON.stringify(list) }, picked: list })),
  browserArb.map((list) => ({ items: { "sibian-os:langs": JSON.stringify(list) }, picked: list })),
  fc.constant({ items: { "sibian-os:lang": "zh" }, picked: ["zh-Hans"] }),
  fc.constant({ items: { "sibian-os:lang": "en" }, picked: ["en"] }),
);

test("the landing reads the language picked on the device, and with none picked, whatever else the device keeps, the browser's languages as given (fix c7e3c90b8)", () => {
  fc.assert(
    fc.property(otherKeysArb, pickArb, browserArb, (others, pick, browser) => {
      expect(readPreferredLanguages(storageOf({ ...others, ...pick.items }), browser)).toEqual(pick.picked ?? browser);
      expect(readPreferredLanguages(undefined, browser)).toEqual(browser);
    }),
    { numRuns: 200 },
  );
});

const entryArb = fc.oneof(
  tagArb,
  fc.string({ maxLength: 4 }),
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
  fc.array(tagArb, { maxLength: 2 }),
  fc.constant({}),
);
const keptArb = fc.option(
  fc.oneof(
    browserArb.map((list) => JSON.stringify(list)),
    fc.array(entryArb, { maxLength: 4 }).map((list) => JSON.stringify(list)),
    fc.constantFrom("", "{", "[", '["ja"', "null", "{}", '"ja"', "1", "true"),
    fc.string({ maxLength: 8 }),
  ),
  { nil: undefined },
);
const oldArb = fc.option(fc.oneof(fc.constantFrom("zh", "en"), fc.string({ maxLength: 4 })), { nil: undefined });
const navigatorArb = fc.record({ languages: fc.array(tagArb, { maxLength: 4 }), language: tagArb }, { requiredKeys: ["languages"] });

test("whatever the device keeps under the language keys, damaged lists included, the landing reads the languages @pol/locale reads, before and after it moved V0.2's list", () => {
  fc.assert(
    fc.property(keptArb, keptArb, oldArb, navigatorArb, (langs, legacyLangs, old, nav) => {
      const items = Object.fromEntries(
        [
          ["pol.langs", langs],
          ["sibian-os:langs", legacyLangs],
          ["sibian-os:lang", old],
        ].filter((pair): pair is [string, string] => pair[1] !== undefined),
      );
      const storage = storageOf(items);
      vi.stubGlobal("navigator", nav);
      vi.stubGlobal("localStorage", storageOf(items));
      try {
        const said = prefs();
        expect(readPreferredLanguages(storage, nav.languages)).toEqual(said);
        vi.stubGlobal("localStorage", storage);
        expect(prefs()).toEqual(said);
      } finally {
        vi.unstubAllGlobals();
      }
    }),
    { numRuns: 200 },
  );
});
