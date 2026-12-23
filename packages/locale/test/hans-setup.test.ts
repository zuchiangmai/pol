import { readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { dictOf } from "../src/locale/i18n.ts";
import HANS from "../src/locale/l10n/packs/zh-Hans.ts";

test("every test starts with the Simplified Chinese pack in use, so pages draw as they did when the code said Chinese", () => {
  for (const [domain, entries] of Object.entries(HANS)) {
    const actual = dictOf(domain);
    for (const [id, text] of Object.entries(entries)) expect(actual[id]).toEqual([text, "zh-Hans"]);
  }
  const files = readdirSync(join(import.meta.dirname, "../src/locale/l10n/hans")).filter((name) => name.endsWith(".json"));
  expect(Object.keys(HANS).sort()).toEqual(files.map((name) => name.slice(0, -".json".length)).sort());
  expect(files.length).toBeGreaterThan(40);
});
