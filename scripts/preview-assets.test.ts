import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { carryAssets } from "./preview-assets.ts";

test("repeated rollbacks keep the outgoing page's assets without accumulating older builds", () => {
  const root = mkdtempSync(join(tmpdir(), "pol-preview-assets-"));
  try {
    for (const name of ["a", "b", "c"]) {
      const site = join(root, name);
      mkdirSync(join(site, "assets"), { recursive: true });
      writeFileSync(join(site, "precache.json"), JSON.stringify([`/assets/${name}.js`]));
      writeFileSync(join(site, "assets", `${name}.js`), name);
    }
    const a = join(root, "a");
    const b = join(root, "b");
    const c = join(root, "c");
    carryAssets(b, a);
    expect(readdirSync(join(a, "assets")).sort()).toEqual(["a.js", "b.js"]);
    carryAssets(a, c);
    expect(readdirSync(join(c, "assets")).sort()).toEqual(["a.js", "c.js"]);
    carryAssets(c, a);
    expect(readdirSync(join(a, "assets")).sort()).toEqual(["a.js", "c.js"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
