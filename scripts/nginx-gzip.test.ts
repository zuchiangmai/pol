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

test("every machine sends anti-framing headers on the @page_as_built static fallback", () => {
  for (const path of CONFIGS) {
    const text = readFileSync(join(ROOT, path), "utf8");
    const start = text.indexOf("location @page_as_built {");
    expect(start, path).toBeGreaterThanOrEqual(0);
    const block = text.slice(start, text.indexOf("}", start) + 1);
    expect(block, path).toContain('add_header Cache-Control "no-cache";');
    expect(block, path).toContain("add_header Content-Security-Policy \"frame-ancestors 'none'\";");
    expect(block, path).toContain('add_header X-Frame-Options "DENY";');
  }
});
