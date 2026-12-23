import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readRepo, TestInputs } from "./test-inputs.ts";

export const CACHE_SCHEMA = "pol-test-cache-v3";
export const DEFAULT_MAX_DIGESTS = 12_000;
export const TIMINGS_VERSION = 1;
export const TIMINGS_EMA_ALPHA = 0.4;
const FULL_SHA = /^[0-9a-f]{40}$/;

export interface PassCacheFile {
  readonly version: 1;
  readonly schema: string;
  readonly digests: readonly string[];
}

export interface DigestManifest {
  readonly version: 1;
  readonly schema: string;
  readonly head?: string;
  readonly tree?: string;
  readonly files: Readonly<Record<string, string>>;
}

export interface TestTimingsFile {
  readonly version: 1;
  readonly timings: Readonly<Record<string, number>>;
}

export function computeAllTestDigests(root: string): Map<string, string> {
  const inputs = new TestInputs(readRepo(root));
  return inputs.digests(`${CACHE_SCHEMA}\0${inputs.runner()}`);
}

export function loadPassSet(cacheFile: string): Set<string> {
  if (!statSync(cacheFile, { throwIfNoEntry: false })?.isFile()) return new Set();
  try {
    const parsed = JSON.parse(readFileSync(cacheFile, "utf8")) as Partial<PassCacheFile>;
    if (parsed.version !== 1 || parsed.schema !== CACHE_SCHEMA || !Array.isArray(parsed.digests)) return new Set();
    return new Set(parsed.digests.filter((d): d is string => typeof d === "string" && /^[0-9a-f]{64}$/.test(d)));
  } catch {
    return new Set();
  }
}

export function mergePassCache(
  existing: readonly string[],
  incoming: readonly string[],
  maxDigests: number = DEFAULT_MAX_DIGESTS,
): { readonly digests: string[]; readonly added: number } {
  const validExisting = existing.filter((d) => /^[0-9a-f]{64}$/.test(d));
  const validIncoming = incoming.filter((d) => /^[0-9a-f]{64}$/.test(d));
  const existingSet = new Set(validExisting);
  let added = 0;
  for (const d of validIncoming) {
    if (!existingSet.has(d)) {
      existingSet.add(d);
      added++;
    }
  }
  const incomingSet = new Set(validIncoming);
  const ordered = [...validExisting.filter((d) => !incomingSet.has(d)), ...new Set(validIncoming)];
  const trimmed = ordered.length > maxDigests ? ordered.slice(ordered.length - maxDigests) : ordered;
  return { digests: trimmed, added };
}

export function writePassCacheFile(cacheFile: string, incoming: readonly string[], maxDigests: number = DEFAULT_MAX_DIGESTS): number {
  let existing: string[] = [];
  if (statSync(cacheFile, { throwIfNoEntry: false })?.isFile()) {
    try {
      const parsed = JSON.parse(readFileSync(cacheFile, "utf8")) as Partial<PassCacheFile>;
      if (parsed.version === 1 && parsed.schema === CACHE_SCHEMA && Array.isArray(parsed.digests)) {
        existing = parsed.digests.filter((d): d is string => typeof d === "string");
      }
    } catch {
      existing = [];
    }
  }
  const { digests, added } = mergePassCache(existing, incoming, maxDigests);
  mkdirSync(dirname(cacheFile), { recursive: true });
  const out: PassCacheFile = { version: 1, schema: CACHE_SCHEMA, digests };
  writeFileSync(cacheFile, `${JSON.stringify(out)}\n`);
  return added;
}

export interface ManifestMeta {
  readonly head?: string | undefined;
  readonly tree?: string | undefined;
}

export interface MergeManifestResult {
  readonly totalDigests: number;
  readonly addedDigests: number;
  readonly measuredTimings: number;
  readonly totalTimings: number;
  readonly changed: boolean;
}

export function validateManifestMeta(meta?: ManifestMeta): void {
  if (meta?.head !== undefined && !FULL_SHA.test(meta.head)) {
    throw new Error(`Invalid --head SHA: ${meta.head}`);
  }
  if (meta?.tree !== undefined && !FULL_SHA.test(meta.tree)) {
    throw new Error(`Invalid --tree SHA: ${meta.tree}`);
  }
}

export function buildDigestManifestFromDigests(digests: ReadonlyMap<string, string>, meta?: ManifestMeta): DigestManifest {
  validateManifestMeta(meta);
  return {
    version: 1,
    schema: CACHE_SCHEMA,
    ...(meta?.head !== undefined ? { head: meta.head } : {}),
    ...(meta?.tree !== undefined ? { tree: meta.tree } : {}),
    files: Object.fromEntries([...digests.entries()].sort(([a], [b]) => a.localeCompare(b))),
  };
}

export function buildDigestManifest(root: string, meta?: ManifestMeta): DigestManifest {
  validateManifestMeta(meta);
  return buildDigestManifestFromDigests(computeAllTestDigests(root), meta);
}

export function loadTimingsFile(timingsFile: string): Record<string, number> {
  if (!statSync(timingsFile, { throwIfNoEntry: false })?.isFile()) return {};
  try {
    const parsed = JSON.parse(readFileSync(timingsFile, "utf8")) as Partial<TestTimingsFile>;
    if (parsed.version !== TIMINGS_VERSION || typeof parsed.timings !== "object" || parsed.timings === null) return {};
    const out: Record<string, number> = {};
    for (const [relPath, value] of Object.entries(parsed.timings)) {
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
        out[relPath] = Math.round(value);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function mergeTimings(
  existing: Readonly<Record<string, number>>,
  incoming: Readonly<Record<string, number>>,
  validFiles?: ReadonlySet<string>,
  alpha: number = TIMINGS_EMA_ALPHA,
): { readonly timings: Record<string, number>; readonly changed: boolean } {
  const merged: Record<string, number> = {};
  for (const [relPath, value] of Object.entries(existing)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) continue;
    if (validFiles !== undefined && !validFiles.has(relPath)) continue;
    merged[relPath] = Math.round(value);
  }
  for (const [relPath, value] of Object.entries(incoming)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) continue;
    if (validFiles !== undefined && !validFiles.has(relPath)) continue;
    const prev = merged[relPath];
    merged[relPath] = prev !== undefined ? Math.round(prev * (1 - alpha) + value * alpha) : Math.round(value);
  }
  const sortedEntries = Object.entries(merged).sort(([a], [b]) => a.localeCompare(b));
  const sorted = Object.fromEntries(sortedEntries);
  const existingKeys = Object.keys(existing);
  let changed = sortedEntries.length !== existingKeys.length;
  if (!changed) {
    for (const [relPath, value] of sortedEntries) {
      if (existing[relPath] !== value) {
        changed = true;
        break;
      }
    }
  }
  return { timings: sorted, changed };
}

export function writeTimingsFile(timingsFile: string, timings: Readonly<Record<string, number>>): void {
  const sorted = Object.fromEntries(
    Object.entries(timings)
      .filter(([, value]) => typeof value === "number" && Number.isFinite(value) && value >= 0)
      .map(([relPath, value]) => [relPath, Math.round(value)] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  mkdirSync(dirname(timingsFile), { recursive: true });
  const out: TestTimingsFile = { version: TIMINGS_VERSION, timings: sorted };
  writeFileSync(timingsFile, `${JSON.stringify(out)}\n`);
}

export function mergeTimingsDir(
  cacheFile: string,
  timingsDir: string | undefined,
  validFiles?: ReadonlySet<string>,
  alpha: number = TIMINGS_EMA_ALPHA,
): { readonly total: number; readonly measured: number; readonly changed: boolean } {
  const existing = loadTimingsFile(cacheFile);
  const incoming: Record<string, number> = {};
  let measured = 0;
  if (timingsDir && statSync(timingsDir, { throwIfNoEntry: false })?.isDirectory()) {
    for (const name of readdirSync(timingsDir).sort()) {
      if (!name.endsWith(".json")) continue;
      const shardTimings = loadTimingsFile(join(timingsDir, name));
      for (const [relPath, value] of Object.entries(shardTimings)) {
        incoming[relPath] = value;
        measured++;
      }
    }
  }
  const { timings, changed } = mergeTimings(existing, incoming, validFiles, alpha);
  const total = Object.keys(timings).length;
  if ((changed || (total > 0 && !statSync(cacheFile, { throwIfNoEntry: false })?.isFile())) && total > 0) {
    writeTimingsFile(cacheFile, timings);
  }
  return { total, measured, changed };
}

export function mergeDigestManifestFile(
  manifestPath: string,
  cachePath: string,
  options: { readonly timingsFile?: string | undefined; readonly timingsDir?: string | undefined } = {},
): MergeManifestResult {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Partial<DigestManifest>;
  if (manifest.version !== 1 || manifest.schema !== CACHE_SCHEMA) {
    throw new Error(`Incompatible digest manifest schema: ${String(manifest.schema)}`);
  }
  if (!manifest.files || typeof manifest.files !== "object" || Array.isArray(manifest.files)) {
    throw new Error("Invalid digest manifest files map");
  }
  const incoming = Object.values(manifest.files).filter((d): d is string => typeof d === "string");
  const addedDigests = writePassCacheFile(cachePath, incoming);
  if (options.timingsFile) {
    const merged = mergeTimingsDir(options.timingsFile, options.timingsDir, new Set(Object.keys(manifest.files)));
    return {
      totalDigests: incoming.length,
      addedDigests,
      measuredTimings: merged.measured,
      totalTimings: merged.total,
      changed: addedDigests > 0 || merged.changed,
    };
  }
  return {
    totalDigests: incoming.length,
    addedDigests,
    measuredTimings: 0,
    totalTimings: 0,
    changed: addedDigests > 0,
  };
}

function flagValue(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  const value = args[idx + 1];
  if (!value || value.startsWith("--")) throw new Error(`Missing value after ${flag}`);
  return value;
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  const args = process.argv.slice(2);
  const idxWrite = args.indexOf("--write-manifest");
  const idxRecord = args.indexOf("--record");
  const idxMergeManifest = args.indexOf("--merge-manifest");

  if (idxWrite !== -1) {
    const outPath = args[idxWrite + 1];
    if (!outPath) throw new Error("Missing path after --write-manifest");
    const head = flagValue(args, "--head");
    const tree = flagValue(args, "--tree");
    const manifest = buildDigestManifest(root, { head, tree });
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(manifest)}\n`);
    console.error(`test-cache: wrote ${Object.keys(manifest.files).length} test digest(s) to ${outPath}`);
    process.exit(0);
  }

  if (idxRecord !== -1) {
    const cachePath = args[idxRecord + 1];
    if (!cachePath) throw new Error("Missing path after --record");
    const timingsFile = flagValue(args, "--timings-file");
    const timingsDir = flagValue(args, "--timings-dir");
    const digests = computeAllTestDigests(root);
    const added = writePassCacheFile(cachePath, [...digests.values()]);
    let timingsChanged = false;
    if (timingsFile) {
      const merged = mergeTimingsDir(timingsFile, timingsDir, new Set(digests.keys()));
      timingsChanged = merged.changed;
      console.error(`test-cache: recorded ${digests.size} digest(s) (${added} new), ${merged.measured} timing(s) (${merged.total} total)`);
    } else {
      console.error(`test-cache: recorded ${digests.size} digest(s) (${added} new) in ${cachePath}`);
    }
    console.log(`changed=${added > 0 || timingsChanged ? "true" : "false"}`);
    process.exit(0);
  }

  if (idxMergeManifest !== -1) {
    const manifestPath = args[idxMergeManifest + 1];
    const cachePath = args[idxMergeManifest + 2];
    if (!manifestPath || !cachePath) throw new Error("Usage: --merge-manifest <manifest.json> <digests.json>");
    const timingsFile = flagValue(args, "--timings-file");
    const timingsDir = flagValue(args, "--timings-dir");
    const merged = mergeDigestManifestFile(manifestPath, cachePath, { timingsFile, timingsDir });
    if (timingsFile) {
      console.error(
        `test-cache: merged ${merged.totalDigests} digest(s) (${merged.addedDigests} new), ${merged.measuredTimings} timing(s) (${merged.totalTimings} total)`,
      );
    } else {
      console.error(`test-cache: merged ${merged.totalDigests} digest(s) (${merged.addedDigests} new) into ${cachePath}`);
    }
    console.log(`changed=${merged.changed ? "true" : "false"}`);
    process.exit(0);
  }

  const test = flagValue(args, "--inputs");
  if (test) {
    for (const input of new TestInputs(readRepo(root)).inputsOf(test)) console.log(input);
    process.exit(0);
  }

  const digests = computeAllTestDigests(root);
  console.log(`computed ${digests.size} test file digests`);
}
