import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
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

test("carried assets hardlink the source inode, preserve build mtime and .gz siblings, and unlink cleanly on expiry", () => {
  const root = mkdtempSync(join(tmpdir(), "pol-preview-assets-link-"));
  const now = Date.UTC(2026, 11, 2);
  const site = (name: string) => join(root, name);
  const assets = (name: string) => readdirSync(join(site(name), "assets")).sort();
  try {
    for (const [name, age] of [
      ["a", 9],
      ["b", 2],
      ["c", 1],
      ["d", 0],
    ] as const) {
      mkdirSync(join(site(name), "assets"), { recursive: true });
      writeFileSync(join(site(name), "precache.json"), JSON.stringify([`/assets/${name}.js`]));
      const js = join(site(name), "assets", `${name}.js`);
      const gz = `${js}.gz`;
      writeFileSync(js, `body-${name}`);
      writeFileSync(gz, `gz-${name}`);
      const built = new Date(now - age * DAY);
      utimesSync(js, built, built);
      utimesSync(gz, built, built);
    }

    carryAssets(site("a"), site("b"), now);
    expect(assets("b")).toEqual(["a.js", "a.js.gz", "b.js", "b.js.gz"]);
    expect(statSync(join(site("b"), "assets", "a.js")).ino).toBe(statSync(join(site("a"), "assets", "a.js")).ino);
    expect(statSync(join(site("b"), "assets", "a.js.gz")).ino).toBe(statSync(join(site("a"), "assets", "a.js.gz")).ino);

    const bBuiltMs = statSync(join(site("b"), "assets", "b.js")).mtimeMs;
    carryAssets(site("b"), site("c"), now);
    expect(assets("c")).toEqual(["b.js", "b.js.gz", "c.js", "c.js.gz"]);
    expect(statSync(join(site("c"), "assets", "b.js")).ino).toBe(statSync(join(site("b"), "assets", "b.js")).ino);
    expect(statSync(join(site("c"), "assets", "b.js")).mtimeMs).toBe(bBuiltMs);

    carryAssets(site("c"), site("d"), now + 6 * DAY);
    expect(assets("d")).toEqual(["c.js", "c.js.gz", "d.js", "d.js.gz"]);
    expect(readFileSync(join(site("b"), "assets", "b.js"), "utf8")).toBe("body-b");
    expect(readFileSync(join(site("c"), "assets", "b.js"), "utf8")).toBe("body-b");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a lazy factory remains available to a pinned old page after a Host switch", () => {
  const root = mkdtempSync(join(tmpdir(), "pol-factory-"));
  const path = "/assets/plugins/0123456789abcdef01234567/@pol-view/events";
  try {
    const previous = join(root, "previous");
    const current = join(root, "current");
    const file = `${path}/client.manage.17.js`;
    mkdirSync(join(previous, path), { recursive: true });
    mkdirSync(join(current, "assets"), { recursive: true });
    writeFileSync(join(previous, "precache.json"), JSON.stringify([file]));
    writeFileSync(join(previous, file), "factory");
    carryAssets(previous, current);
    expect(readFileSync(join(current, file), "utf8")).toBe("factory");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("legacy site/market/*.js bundles are carried for 7 days only when .js bundles exist, and expire cleanly", () => {
  const root = mkdtempSync(join(tmpdir(), "pol-preview-market-"));
  const now = Date.UTC(2026, 11, 3);
  const site = (name: string) => join(root, name);
  try {
    mkdirSync(join(site("legacy"), "assets"), { recursive: true });
    mkdirSync(join(site("legacy"), "market"), { recursive: true });
    writeFileSync(join(site("legacy"), "precache.json"), JSON.stringify(["/assets/a.js"]));
    writeFileSync(join(site("legacy"), "assets", "a.js"), "a");
    const idx = join(site("legacy"), "market", "index.json");
    const ev = join(site("legacy"), "market", "events.js");
    writeFileSync(idx, '[{"name":"events"}]');
    writeFileSync(ev, "legacy-events");
    const twoDaysAgo = new Date(now - 2 * DAY);
    utimesSync(idx, twoDaysAgo, twoDaysAgo);
    utimesSync(ev, twoDaysAgo, twoDaysAgo);

    mkdirSync(join(site("next"), "assets"), { recursive: true });
    writeFileSync(join(site("next"), "precache.json"), JSON.stringify(["/assets/b.js"]));
    writeFileSync(join(site("next"), "assets", "b.js"), "b");

    carryAssets(site("legacy"), site("next"), now);
    expect(readdirSync(join(site("next"), "market")).sort()).toEqual(["events.js", "index.json"]);
    expect(statSync(join(site("next"), "market", "events.js")).ino).toBe(statSync(ev).ino);

    mkdirSync(join(site("later"), "assets"), { recursive: true });
    writeFileSync(join(site("later"), "precache.json"), JSON.stringify(["/assets/c.js"]));
    writeFileSync(join(site("later"), "assets", "c.js"), "c");
    carryAssets(site("next"), site("later"), now + 6 * DAY);
    expect(() => readdirSync(join(site("later"), "market"))).toThrow();

    mkdirSync(join(site("post225"), "assets"), { recursive: true });
    mkdirSync(join(site("post225"), "market"), { recursive: true });
    writeFileSync(join(site("post225"), "precache.json"), JSON.stringify(["/assets/d.js"]));
    writeFileSync(join(site("post225"), "market", "index.json"), '[{"name":"events"}]');
    mkdirSync(join(site("after225"), "assets"), { recursive: true });
    writeFileSync(join(site("after225"), "precache.json"), JSON.stringify(["/assets/e.js"]));
    carryAssets(site("post225"), site("after225"), now);
    expect(() => readdirSync(join(site("after225"), "market"))).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
