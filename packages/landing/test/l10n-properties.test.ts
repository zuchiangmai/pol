import fc from "fast-check";
import { expect, test } from "vitest";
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
