import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

const KEPT_MS = 7 * 86400 * 1000;

function builtAssets(site: string): Set<string> {
  if (!existsSync(join(site, "precache.json"))) return new Set();
  const files: unknown = JSON.parse(readFileSync(join(site, "precache.json"), "utf8"));
  if (!Array.isArray(files)) throw new Error(`Invalid precache list for ${site}`);
  return new Set(
    files.filter(
      (file): file is string =>
        typeof file === "string" && file.startsWith("/assets/") && !file.split("/").some((part) => part === "." || part === ".."),
    ),
  );
}

/** The files under a site's assets directory, as `/assets/...` paths. */
function storedAssets(site: string): string[] {
  const root = resolve(site, "assets");
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map(
      (entry) =>
        `/${join(entry.parentPath, entry.name)
          .slice(resolve(site).length + 1)
          .split(sep)
          .join("/")}`,
    );
}

/**
 * A page opened before the switch still asks for the scripts of its own build.
 * The target gets the build being replaced, and whatever that one still held
 * from builds of the last 7 days; older leftovers in the target go.
 */
export function carryAssets(from: string, to: string, now = Date.now()): void {
  const own = builtAssets(to);
  const previous = builtAssets(from);
  const cutoff = now - KEPT_MS;
  for (const asset of storedAssets(to)) {
    if (own.has(asset) || previous.has(asset)) continue;
    if (statSync(join(to, asset)).mtimeMs < cutoff) rmSync(join(to, asset));
  }
  for (const asset of storedAssets(from)) {
    const source = join(from, asset);
    const target = join(to, asset);
    if (existsSync(target)) continue;
    const stat = statSync(source);
    if (!previous.has(asset) && stat.mtimeMs < cutoff) continue;
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, `${target}.part`);
    // The 7 days count from the build, not from the last switch.
    utimesSync(`${target}.part`, stat.atime, stat.mtime);
    renameSync(`${target}.part`, target);
  }
}

if (import.meta.main) {
  const [, , from, to] = process.argv;
  if (from === undefined || to === undefined) throw new Error("usage: preview-assets.ts <previous site> <target site>");
  carryAssets(from, to);
}
