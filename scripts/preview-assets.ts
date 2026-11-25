import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

function builtAssets(site: string): Set<string> {
  const files: unknown = JSON.parse(readFileSync(join(site, "precache.json"), "utf8"));
  if (!Array.isArray(files)) throw new Error(`Invalid precache list for ${site}`);
  return new Set(
    files.filter(
      (file): file is string =>
        typeof file === "string" && file.startsWith("/assets/") && !file.split("/").some((part) => part === "." || part === ".."),
    ),
  );
}

/** Keep the target's own build and only the assets of the version being replaced. */
export function carryAssets(from: string, to: string): void {
  const own = builtAssets(to);
  const previous = existsSync(join(from, "precache.json")) ? builtAssets(from) : new Set<string>();
  for (const asset of previous) {
    const source = join(from, asset);
    const target = join(to, asset);
    if (!existsSync(source) || existsSync(target)) continue;
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, `${target}.part`);
    renameSync(`${target}.part`, target);
  }
  const root = resolve(to, "assets");
  if (!existsSync(root)) return;
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const file = join(entry.parentPath, entry.name);
    const relative =
      "/" +
      file
        .slice(resolve(to).length + 1)
        .split(sep)
        .join("/");
    if (!own.has(relative) && !previous.has(relative)) rmSync(file);
  }
}

if (import.meta.main) {
  const [, , from, to] = process.argv;
  if (from === undefined || to === undefined) throw new Error("usage: preview-assets.ts <previous site> <target site>");
  carryAssets(from, to);
}
