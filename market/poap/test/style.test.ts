import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, test } from "vitest";

const tokens = readFileSync(createRequire(import.meta.url).resolve("@pol/ui-theme/tokens.css"), "utf8");
const sheet = readFileSync(new URL("../src/client/poap.css", import.meta.url), "utf8");

test("every theme token poap's sheet reads is one the theme defines", () => {
  const defined = new Set([...tokens.matchAll(/(--ui-[\w-]+)\s*:/g)].map((m) => m[1]));
  const read = new Set([...sheet.matchAll(/var\(\s*(--ui-[\w-]+)/g)].map((m) => m[1]));
  expect([...read].filter((name) => !defined.has(name))).toEqual([]);
});
