import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  type Stats,
  statSync,
  utimesSync,
} from "node:fs";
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

function isBuiltAsset(built: ReadonlySet<string>, asset: string): boolean {
  return built.has(asset) || (asset.endsWith(".gz") && built.has(asset.slice(0, -3)));
}

function isCrossLinkRefused(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false;
  return error.code === "EXDEV" || error.code === "EPERM" || error.code === "EACCES";
}

function stageAsset(source: string, part: string, stat: Stats): void {
  rmSync(part, { force: true });
  try {
    linkSync(source, part);
  } catch (error) {
    if (!isCrossLinkRefused(error)) throw error;
    copyFileSync(source, part);
    utimesSync(part, stat.atime, stat.mtime);
  }
}

function storedFiles(site: string, subdir: string): string[] {
  const root = resolve(site, subdir);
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

function carryLegacyMarket(from: string, to: string, cutoff: number): void {
  for (const file of storedFiles(to, "market")) {
    if (statSync(join(to, file)).mtimeMs < cutoff) rmSync(join(to, file));
  }
  const legacyFiles = storedFiles(from, "market");
  if (!legacyFiles.some((file) => file.endsWith(".js"))) return;
  for (const file of legacyFiles) {
    const source = join(from, file);
    const target = join(to, file);
    if (existsSync(target)) continue;
    const stat = statSync(source);
    if (stat.mtimeMs < cutoff) continue;
    mkdirSync(dirname(target), { recursive: true });
    const part = `${target}.part`;
    stageAsset(source, part, stat);
    renameSync(part, target);
  }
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
  for (const asset of storedFiles(to, "assets")) {
    if (isBuiltAsset(own, asset) || isBuiltAsset(previous, asset)) continue;
    if (statSync(join(to, asset)).mtimeMs < cutoff) rmSync(join(to, asset));
  }
  for (const asset of storedFiles(from, "assets")) {
    const source = join(from, asset);
    const target = join(to, asset);
    if (existsSync(target)) continue;
    const stat = statSync(source);
    if (!isBuiltAsset(previous, asset) && stat.mtimeMs < cutoff) continue;
    mkdirSync(dirname(target), { recursive: true });
    const part = `${target}.part`;
    stageAsset(source, part, stat);
    renameSync(part, target);
  }
  carryLegacyMarket(from, to, cutoff);
}

if (import.meta.main) {
  const [, , from, to] = process.argv;
  if (from === undefined || to === undefined) throw new Error("usage: preview-assets.ts <previous site> <target site>");
  carryAssets(from, to);
}
