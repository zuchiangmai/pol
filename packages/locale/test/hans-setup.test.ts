import { expect, test } from "vitest";
import { dictOf } from "../src/locale/i18n.ts";
import HANS from "../src/locale/l10n/packs/zh-Hans.json" with { type: "json" };

test("every test starts with the Simplified Chinese pack in use, so pages draw as they did when the code said Chinese", () => {
  const pack = HANS as Record<string, Record<string, string>>;
  for (const [domain, entries] of Object.entries(pack)) {
    for (const [id, text] of Object.entries(entries)) expect(dictOf(domain)[id]).toEqual([text, "zh-Hans"]);
  }
  expect(Object.keys(pack).length).toBeGreaterThan(0);
});
