// The files 健康's page and workers take from node_modules by a path relative to their own module (the database's
// and the reader's wasm, the PDF reader's fonts and maps, a licence): each path names a file that is there. A path
// that misses fails only in the browser (the worker cannot open the database), so it is checked here.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { expect, test } from "vitest";

const CLIENT = join(import.meta.dirname, "../src/client");

function sources(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) sources(p, out);
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

test("every relative path into node_modules names a file that is there", () => {
  const seen: string[] = [];
  for (const file of sources(CLIENT)) {
    for (const m of readFileSync(file, "utf8").matchAll(/["']((?:\.\.\/)+node_modules\/[^"'?*]+)(?:\?[^"']*)?["']/g)) {
      const target = resolve(dirname(file), m[1] as string);
      seen.push(target);
      expect(existsSync(target), `${file}: ${m[1]}`).toBe(true);
    }
    // A glob (pdf-assets.ts): the folder it reads is there.
    for (const m of readFileSync(file, "utf8").matchAll(/["']((?:\.\.\/)+node_modules\/[^"']*?)\/\*[^"']*["']/g)) {
      const folder = resolve(dirname(file), m[1] as string);
      seen.push(folder);
      expect(existsSync(folder), `${file}: ${m[1]}`).toBe(true);
    }
  }
  // The database's and the reader's wasm, the licence, and the PDF reader's assets are among them.
  expect(seen.some((p) => p.endsWith("sqlite3.wasm"))).toBe(true);
  expect(seen.some((p) => p.endsWith("ort-wasm-simd-threaded.wasm"))).toBe(true);
  expect(seen.some((p) => p.endsWith("cmaps"))).toBe(true);
});
