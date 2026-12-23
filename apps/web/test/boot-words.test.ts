import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { builtinLocales } from "../../../packages/locale/src/locale/l10n/load.ts";

const packs = new URL("../../../packages/locale/src/locale/l10n/packs/", import.meta.url);
const diskLocales = readdirSync(packs)
  .filter((name) => /\.(?:json|ts)$/.test(name))
  .map((name) => name.replace(/\.(?:json|ts)$/, ""))
  .sort();

test("every shipped locale can explain startup failures without loading a language pack", () => {
  expect(builtinLocales().sort()).toEqual(diskLocales);
  const data = readFileSync(new URL("../boot-words.json", import.meta.url), "utf8");
  const words: Record<string, Record<string, string>> = JSON.parse(data);
  expect(Object.keys(words).sort()).toEqual(diskLocales);
  const keys = ["title", "files", "offline", "old", "unknown", "retry", "copy", "copied", "slow", "repair", "update", "reload"];
  for (const [locale, messages] of Object.entries(words)) {
    expect(Object.keys(messages).sort(), locale).toEqual(keys.toSorted());
    for (const [key, text] of Object.entries(messages)) {
      const field = `${locale}.${key}`;
      expect(text, field).toBeTypeOf("string");
      expect(text.trim(), field).not.toBe("");
      expect(text, field).not.toMatch(/[<>{}]|CITY_KEPT|TypeError|undefined/);
      if (locale !== "en") expect(text, field).not.toBe(words.en?.[key]);
    }
  }
});
