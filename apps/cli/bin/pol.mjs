#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

function hasNewerSource(dir, since) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory() ? hasNewerSource(full, since) : entry.isFile() && statSync(full).mtimeMs > since) return true;
  }
  return false;
}

function hasNewerPackage(dir, since) {
  if (statSync(join(dir, "package.json"), { throwIfNoEntry: false })?.mtimeMs > since) return true;
  const src = join(dir, "src");
  return statSync(src, { throwIfNoEntry: false })?.isDirectory() && hasNewerSource(src, since);
}

function resolveEntry(hereDir) {
  const cli = dirname(hereDir);
  const built = join(cli, "dist", "pol.mjs");
  const source = join(cli, "src", "main.ts");
  if (!existsSync(built)) return source;
  if (!existsSync(source)) return built;
  try {
    const since = statSync(built).mtimeMs;
    const root = join(cli, "..", "..");
    const manifest = join(cli, "dist", "inputs.json");
    if (existsSync(manifest)) {
      const inputs = JSON.parse(readFileSync(manifest, "utf8"));
      if (!Array.isArray(inputs) || inputs.length === 0) return source;
      return inputs.some((file) => statSync(join(root, file)).mtimeMs > since) ? source : built;
    }
    if (hasNewerPackage(cli, since)) return source;
    for (const folder of ["packages", "market", "vendor"]) {
      const group = join(root, folder);
      if (!existsSync(group)) continue;
      for (const entry of readdirSync(group, { withFileTypes: true })) {
        if (entry.isDirectory() && hasNewerPackage(join(group, entry.name), since)) return source;
      }
    }
  } catch {
    return source;
  }
  return built;
}

Reflect.set(globalThis, Symbol.for("pol.cli.bin"), true);
const here = dirname(fileURLToPath(import.meta.url));
const target = resolveEntry(here);
await import(pathToFileURL(target).href);
