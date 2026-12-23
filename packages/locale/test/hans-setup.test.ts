import { expect, test } from "vitest";
import { dictOf } from "../src/locale/i18n.ts";
import HANS from "../src/locale/l10n/packs/zh-Hans.ts";

test("every test starts with the Simplified Chinese pack in use, so pages draw as they did when the code said Chinese", () => {
  for (const [domain, entries] of Object.entries(HANS)) {
    const actual = dictOf(domain);
    for (const [id, text] of Object.entries(entries)) expect(actual[id]).toEqual([text, "zh-Hans"]);
  }
  expect(Object.keys(HANS).length).toBe(51);
});
