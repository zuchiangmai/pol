// What nginx compresses is the same on every machine that serves the page, WebAssembly included: an app's model
// (播客's noise model is 34 MB) would otherwise cross the network whole, at roughly three times its gzipped size.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const CONFIGS = ["deploy/polis.exe.xyz/nginx.conf", "deploy/polis2.exe.xyz/nginx.conf", "deploy/zuchiangmai.com/locations.inc"];

const typesOf = (path: string): string[] => {
  const line = /^\s*gzip_types\s+([^;]+);/m.exec(readFileSync(join(ROOT, path), "utf8"))?.[1] ?? "";
  return line.split(/\s+/).filter(Boolean).sort();
};

test("every machine gzips the same types, WebAssembly among them", () => {
  const [first, ...rest] = CONFIGS.map(typesOf);
  expect(first).toContain("application/wasm");
  expect(first).toContain("application/javascript");
  expect(first).toContain("text/javascript");
  for (const types of rest) expect(types).toEqual(first);
});

test("every machine sends a release's precompressed files as they are, and says the answer varies by encoding", () => {
  for (const path of CONFIGS) {
    const text = readFileSync(join(ROOT, path), "utf8");
    expect(text, path).toMatch(/^\s*gzip_static on;/m);
    expect(text, path).toMatch(/^\s*gzip_vary on;/m);
  }
});
