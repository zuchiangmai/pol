import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { audienceOf, codeCid, manifestFromExports, optionalFromExports, type ShippedEntry } from "@pol/contract/market";
import { readClientFills, readHasTile } from "./build-market.ts";

const DEFAULT_ROOT = join(import.meta.dirname, "..", "market");

interface MarketPackageJson {
  readonly version: string;
  readonly pol: Record<string, string> & {
    readonly default?: boolean;
    readonly for?: readonly string[];
    readonly desk?: boolean;
  };
}

async function sourceCid(dir: string): Promise<string> {
  const pkgPath = join(dir, "package.json");
  const srcRoot = join(dir, "src");
  const entries = await readdir(srcRoot, { recursive: true, withFileTypes: true });
  const files = [
    pkgPath,
    ...entries
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort(),
  ];
  const digests = await Promise.all(
    files.map(async (file) => {
      const rel = relative(dir, file).split(sep).join("/");
      const hash = createHash("sha256")
        .update(await readFile(file))
        .digest("hex");
      return `${rel}:${hash}`;
    }),
  );
  return codeCid(`pol-shipped-v1\n${digests.join("\n")}\n`);
}

async function readShippedApp(dir: string, cacheBust?: string): Promise<ShippedEntry> {
  const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as MarketPackageJson;
  const entryHref = pathToFileURL(join(dir, "src", "index.ts")).href;
  const modUrl = cacheBust ? `${entryHref}?t=${encodeURIComponent(cacheBust)}` : entryHref;
  const [mod, fills, hasTile, cid] = await Promise.all([
    import(modUrl) as Promise<unknown>,
    readClientFills(dir),
    readHasTile(dir),
    sourceCid(dir),
  ]);
  const manifest = manifestFromExports(mod);
  const optional = optionalFromExports(mod);
  const { name = "", title = "", summary = "", category = "工具", icon = "a-sheet", color = "blue" } = pkg.pol;
  return {
    name,
    title,
    summary,
    version: pkg.version,
    category,
    icon,
    color,
    default: pkg.pol.default === true,
    for: audienceOf(pkg.pol.for),
    desk: pkg.pol.desk !== false,
    cid,
    grants: manifest.grants as ShippedEntry["grants"],
    services: manifest.services,
    ...(optional.length > 0 ? { optional } : {}),
    ...(manifest.types.length > 0 ? { types: manifest.types } : {}),
    ...(fills.length > 0 ? { fills } : {}),
    ...(hasTile ? { hasTile: true } : {}),
  };
}

/** Reads every built-in app under `market/` into deterministic precompiled `ShippedEntry` metadata. */
export async function readShippedCatalog(marketRoot = DEFAULT_ROOT, cacheBust?: string): Promise<readonly ShippedEntry[]> {
  const entries = await readdir(marketRoot, { withFileTypes: true });
  const dirs = entries
    .filter((entry) => entry.isDirectory() && entry.name !== "dist" && entry.name !== "node_modules")
    .map((entry) => join(marketRoot, entry.name))
    .sort();
  return Promise.all(dirs.map((dir) => readShippedApp(dir, cacheBust)));
}
