import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { depsKey, pruneDeps, restoreDeps, storeDeps } from "./preview-deps.ts";

let root: string;
let releases: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pol-preview-deps-"));
  releases = join(root, "releases");
  mkdirSync(releases, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function makeRelease(name: string, lockContent: string, withModules: boolean): string {
  const dir = join(releases, name);
  mkdirSync(join(dir, "packages", "zu"), { recursive: true });
  mkdirSync(join(dir, "packages", "ui"), { recursive: true });
  writeFileSync(join(dir, "package-lock.json"), lockContent);
  writeFileSync(join(dir, "packages", "zu", "marker.txt"), `zu-${name}`);
  if (withModules) {
    mkdirSync(join(dir, "node_modules", "dep-a"), { recursive: true });
    mkdirSync(join(dir, "node_modules", "@pol"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "dep-a", "index.js"), "export const v = 1;\n");
    symlinkSync("../../packages/zu", join(dir, "node_modules", "@pol", "zu"));
    mkdirSync(join(dir, "packages", "ui", "node_modules", "nested-dep"), { recursive: true });
    writeFileSync(join(dir, "packages", "ui", "node_modules", "nested-dep", "index.js"), "export const nested = true;\n");
  }
  return dir;
}

test("storeDeps and restoreDeps hardlink external packages while keeping relative workspace symlinks pointing to each release", () => {
  const r1 = makeRelease("aaa", '{"lock":1}\n', true);
  const r2 = makeRelease("bbb", '{"lock":1}\n', false);

  expect(restoreDeps(releases, r2)).toBe(false);
  const key = storeDeps(releases, r1);
  expect(key).toBe(depsKey(r1));
  expect(restoreDeps(releases, r2)).toBe(true);

  const file1 = join(r1, "node_modules", "dep-a", "index.js");
  const file2 = join(r2, "node_modules", "dep-a", "index.js");
  expect(statSync(file2).ino).toBe(statSync(file1).ino);

  const nested1 = join(r1, "packages", "ui", "node_modules", "nested-dep", "index.js");
  const nested2 = join(r2, "packages", "ui", "node_modules", "nested-dep", "index.js");
  expect(statSync(nested2).ino).toBe(statSync(nested1).ino);

  const link2 = join(r2, "node_modules", "@pol", "zu");
  expect(lstatSync(link2).isSymbolicLink()).toBe(true);
  expect(readlinkSync(link2)).toBe("../../packages/zu");
  expect(readFileSync(join(link2, "marker.txt"), "utf8")).toBe("zu-bbb");
});

test("different package-lock.json or Node version misses cache, and pruneDeps drops unused caches and stale staging dirs", () => {
  const r1 = makeRelease("aaa", '{"lock":1}\n', true);
  const r2 = makeRelease("bbb", '{"lock":2}\n', true);
  const key1 = storeDeps(releases, r1, "v22.23.4");
  const key2 = storeDeps(releases, r2, "v22.23.4");
  expect(key1).not.toBe(key2);

  const r3 = makeRelease("ccc", '{"lock":1}\n', false);
  expect(restoreDeps(releases, r3, "v22.24.0")).toBe(false);
  expect(restoreDeps(releases, r3, "v22.23.4")).toBe(true);

  mkdirSync(join(releases, ".deps", ".staging-leftover"), { recursive: true });
  rmSync(r1, { recursive: true, force: true });
  rmSync(r3, { recursive: true, force: true });

  const removed = pruneDeps(releases, "v22.23.4");
  expect(removed).toEqual([".staging-leftover", key1].sort());
  expect(existsSync(join(releases, ".deps", key1))).toBe(false);
  expect(existsSync(join(releases, ".deps", key2))).toBe(true);
});
