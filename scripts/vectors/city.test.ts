// vectors/city.json is what scripts/vectors/city.ts writes, byte for byte: its keys come from fixed seeds and
// Ed25519 signatures are deterministic, so a difference is a change to the generator or to packages/zu.

import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { cityVectors } from "./city.ts";

test("regenerating vectors/city.json gives the same bytes", async () => {
  const written = readFileSync(new URL("../../vectors/city.json", import.meta.url), "utf8");
  expect(await cityVectors()).toBe(written);
});
