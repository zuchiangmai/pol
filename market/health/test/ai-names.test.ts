import { expect, it } from "vitest";
import { createNameLookup } from "../src/client/lib/ai/names.ts";

it("a lexicon that failed to load is loaded again on the next lookup", async () => {
  let tries = 0;
  const lookup = createNameLookup(async () => {
    tries++;
    if (tries === 1) throw new TypeError("Failed to fetch dynamically imported module");
    return import("../src/client/lib/health/ocr/loinc.json");
  });
  await expect(lookup(["glucose"])).rejects.toThrow(/Failed to fetch/);
  expect((await lookup(["血糖"])).length).toBeGreaterThan(0);
  expect(tries).toBe(2);
});
