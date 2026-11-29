import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { carryAssets } from "./preview-assets.ts";

const DAY = 86400 * 1000;

test("a switch carries the outgoing build and builds of the last 7 days, and drops older leftovers", () => {
  const root = mkdtempSync(join(tmpdir(), "pol-preview-assets-"));
  const now = Date.UTC(2026, 10, 26);
  const site = (name: string) => join(root, name);
  const assets = (name: string) => readdirSync(join(site(name), "assets")).sort();
  try {
    for (const [name, age] of [
      ["a", 9],
      ["b", 3],
      ["c", 1],
      ["d", 0],
    ] as const) {
      mkdirSync(join(site(name), "assets"), { recursive: true });
      writeFileSync(join(site(name), "precache.json"), JSON.stringify([`/assets/${name}.js`]));
      const file = join(site(name), "assets", `${name}.js`);
      writeFileSync(file, name);
      const built = new Date(now - age * DAY);
      utimesSync(file, built, built);
    }
    carryAssets(site("a"), site("b"), now);
    expect(assets("b")).toEqual(["a.js", "b.js"]);
    carryAssets(site("b"), site("c"), now);
    expect(assets("c")).toEqual(["b.js", "c.js"]);
    carryAssets(site("c"), site("d"), now);
    expect(assets("d")).toEqual(["b.js", "c.js", "d.js"]);
    carryAssets(site("d"), site("b"), now + 7 * DAY);
    expect(assets("b")).toEqual(["b.js", "d.js"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
