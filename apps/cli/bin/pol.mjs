#!/usr/bin/env node
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const WORKSPACE_SRC_DIRS = [
  ["packages", "command", "src"],
  ["packages", "bundle-cli", "src"],
  ["packages", "profiles", "src"],
  ["packages", "boot", "src"],
];

function latestSrcMtimeMs(dir) {
  let max = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = latestSrcMtimeMs(full);
      if (sub > max) max = sub;
    } else if (entry.isFile()) {
      const mtime = statSync(full).mtimeMs;
      if (mtime > max) max = mtime;
    }
  }
  return max;
}

function resolveEntry(hereDir) {
  const built = join(hereDir, "..", "dist", "pol.mjs");
  const srcDir = join(hereDir, "..", "src");
  const srcMain = join(srcDir, "main.ts");
  if (!existsSync(built)) return srcMain;
  if (!existsSync(srcMain)) return built;
  try {
    const builtMtimeMs = statSync(built).mtimeMs;
    if (latestSrcMtimeMs(srcDir) > builtMtimeMs) {
      return srcMain;
    }
    const repoRoot = join(hereDir, "..", "..", "..");
    for (const segments of WORKSPACE_SRC_DIRS) {
      const candidate = join(repoRoot, ...segments);
      if (statSync(candidate, { throwIfNoEntry: false })?.isDirectory() && latestSrcMtimeMs(candidate) > builtMtimeMs) {
        return srcMain;
      }
    }
  } catch {
    return srcMain;
  }
  return built;
}

Reflect.set(globalThis, Symbol.for("pol.cli.bin"), true);
const here = dirname(fileURLToPath(import.meta.url));
const target = resolveEntry(here);
await import(pathToFileURL(target).href);
