import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const DEPS_DIR = ".deps";
const READY_FILE = ".ready";
const TREE_DIR = "tree";
const LOCK_FILE = "package-lock.json";
const SKIP_DIRS = new Set(["site", ".git", ".npm-cache"]);

function isCrossLinkRefused(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false;
  return error.code === "EXDEV" || error.code === "EPERM" || error.code === "EACCES";
}

function linkFile(source: string, target: string): void {
  try {
    linkSync(source, target);
  } catch (error) {
    if (!isCrossLinkRefused(error)) throw error;
    copyFileSync(source, target);
  }
}

function mirrorTree(sourceDir: string, targetDir: string): void {
  mkdirSync(targetDir, { recursive: true });
  for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
    const src = join(sourceDir, entry.name);
    const dst = join(targetDir, entry.name);
    if (entry.isDirectory()) {
      mirrorTree(src, dst);
    } else if (entry.isSymbolicLink()) {
      rmSync(dst, { force: true });
      symlinkSync(readlinkSync(src), dst);
    } else if (entry.isFile()) {
      rmSync(dst, { force: true });
      linkFile(src, dst);
    }
  }
}

function findNodeModulesDirs(root: string, current = root, out: string[] = []): string[] {
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name === "node_modules") {
      out.push(relative(root, join(current, entry.name)));
      continue;
    }
    if (current === root && SKIP_DIRS.has(entry.name)) continue;
    if (entry.name.startsWith(".")) continue;
    findNodeModulesDirs(root, join(current, entry.name), out);
  }
  return out.sort();
}

/** Cache key for a release's runtime dependencies: SHA-256 of `package-lock.json` and the Node.js version. */
export function depsKey(releaseDir: string, nodeVersion = process.version): string {
  const lock = readFileSync(join(releaseDir, LOCK_FILE));
  return createHash("sha256").update(lock).update("\n").update(nodeVersion).digest("hex");
}

/** Stores every `node_modules` tree of `releaseDir` in `<releasesDir>/.deps/<key>` via hardlinks. */
export function storeDeps(releasesDir: string, releaseDir: string, nodeVersion = process.version): string {
  const key = depsKey(releaseDir, nodeVersion);
  const depsRoot = join(resolve(releasesDir), DEPS_DIR);
  const finalDir = join(depsRoot, key);
  if (existsSync(join(finalDir, READY_FILE))) return key;

  mkdirSync(depsRoot, { recursive: true });
  const modulesDirs = findNodeModulesDirs(resolve(releaseDir));
  const stagingDir = join(depsRoot, `.staging-${key}-${process.pid}`);
  rmSync(stagingDir, { recursive: true, force: true });
  let committed = false;
  try {
    const treeRoot = join(stagingDir, TREE_DIR);
    mkdirSync(treeRoot, { recursive: true });
    for (const rel of modulesDirs) {
      mirrorTree(join(releaseDir, rel), join(treeRoot, rel));
    }
    writeFileSync(join(stagingDir, READY_FILE), `${key}\n`);
    if (existsSync(finalDir)) {
      if (existsSync(join(finalDir, READY_FILE))) return key;
      rmSync(finalDir, { recursive: true, force: true });
    }
    renameSync(stagingDir, finalDir);
    committed = true;
  } finally {
    if (!committed) rmSync(stagingDir, { recursive: true, force: true });
  }
  return key;
}

/** Restores cached `node_modules` trees into `targetDir` via hardlinks while preserving relative workspace symlinks. */
export function restoreDeps(releasesDir: string, targetDir: string, nodeVersion = process.version): boolean {
  const key = depsKey(targetDir, nodeVersion);
  const entryDir = join(resolve(releasesDir), DEPS_DIR, key);
  const treeRoot = join(entryDir, TREE_DIR);
  if (!existsSync(join(entryDir, READY_FILE)) || !existsSync(treeRoot)) return false;

  const rels = findNodeModulesDirs(treeRoot);
  if (rels.length === 0) return false;
  const created: string[] = [];
  try {
    for (const rel of rels) {
      const dst = join(targetDir, rel);
      mkdirSync(dirname(dst), { recursive: true });
      rmSync(dst, { recursive: true, force: true });
      created.push(dst);
      mirrorTree(join(treeRoot, rel), dst);
    }
    return true;
  } catch (error) {
    for (const dir of created) rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

/** Removes `.deps` entries not referenced by any remaining release under `releasesDir`, plus stale staging dirs. */
export function pruneDeps(releasesDir: string, nodeVersion = process.version): string[] {
  const root = resolve(releasesDir);
  const depsRoot = join(root, DEPS_DIR);
  if (!existsSync(depsRoot)) return [];

  const active = new Set<string>();
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const relDir = join(root, entry.name);
    if (!existsSync(join(relDir, LOCK_FILE))) continue;
    active.add(depsKey(relDir, nodeVersion));
  }

  const removed: string[] = [];
  for (const entry of readdirSync(depsRoot)) {
    const full = join(depsRoot, entry);
    if (entry.startsWith(".") || !active.has(entry) || !lstatSync(full).isDirectory()) {
      rmSync(full, { recursive: true, force: true });
      removed.push(entry);
    }
  }
  return removed.sort();
}

if (import.meta.main) {
  const [command, first, second] = process.argv.slice(2);
  if (command === "restore" && first !== undefined && second !== undefined) {
    process.exit(restoreDeps(first, second) ? 0 : 1);
  }
  if (command === "store" && first !== undefined && second !== undefined) {
    storeDeps(first, second);
    process.exit(0);
  }
  if (command === "prune" && first !== undefined) {
    for (const name of pruneDeps(first)) console.log(name);
    process.exit(0);
  }
  console.error("usage: preview-deps.ts restore <releases> <shipped> | store <releases> <release> | prune <releases>");
  process.exit(2);
}
