import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { type PluginDescriptor, parsePluginDescriptor, SHORT_NAME, WEB_PLATFORM_ABI } from "@pol/contract/market";

export interface DeployPluginOptions {
  readonly plugin: string;
  readonly buildDir: string;
  readonly pluginsDir: string;
  readonly keep?: number;
  readonly dryRun?: boolean;
}

export interface DeployPluginResult {
  readonly plugin: string;
  readonly rev: string;
  readonly previousRev: string | undefined;
  readonly stagedFiles: number;
  readonly prunedRevs: readonly string[];
  readonly dryRun: boolean;
}

export interface RollbackPluginOptions {
  readonly plugin: string;
  readonly pluginsDir: string;
  readonly rev?: string;
  readonly dryRun?: boolean;
}

export interface RollbackPluginResult {
  readonly plugin: string;
  readonly rev: string;
  readonly previousRev: string | undefined;
  readonly dryRun: boolean;
}

function assertValidPluginName(name: string): void {
  if (!SHORT_NAME.test(name) || /^health(?:-|$)/.test(name)) {
    throw new Error(`Invalid plugin name: ${name}`);
  }
}

async function atomicWriteFile(targetPath: string, content: string | Uint8Array): Promise<void> {
  await mkdir(dirname(targetPath), { recursive: true });
  const tmp = join(dirname(targetPath), `.${targetPath.split("/").pop() ?? "tmp"}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  await writeFile(tmp, content);
  await rename(tmp, targetPath);
}

async function atomicCopyFile(srcPath: string, destPath: string): Promise<void> {
  await mkdir(dirname(destPath), { recursive: true });
  const tmp = join(dirname(destPath), `.${destPath.split("/").pop() ?? "tmp"}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  await copyFile(srcPath, tmp);
  await rename(tmp, destPath);
}

async function readDescriptorFile(path: string, expectedPlugin: string): Promise<PluginDescriptor | undefined> {
  try {
    const parsed = parsePluginDescriptor(JSON.parse(await readFile(path, "utf8")));
    if (!parsed || parsed.name !== expectedPlugin || parsed.abi !== WEB_PLATFORM_ABI) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

async function verifyDescriptorFiles(descriptor: PluginDescriptor, rootDir: string): Promise<void> {
  for (const [assetPath, info] of Object.entries(descriptor.files)) {
    const fullPath = join(rootDir, assetPath.slice(1));
    const body = await readFile(fullPath);
    if (body.byteLength !== info.bytes) {
      throw new Error(`Size mismatch for ${assetPath}: expected ${info.bytes}, got ${body.byteLength}`);
    }
    const actual = `sha256-${createHash("sha256").update(body).digest("base64")}`;
    if (actual !== info.integrity) {
      throw new Error(`Integrity mismatch for ${assetPath}: expected ${info.integrity}, got ${actual}`);
    }
  }
}

async function prunePluginHistory(plugin: string, pluginsDir: string, activeRev: string, keep: number): Promise<readonly string[]> {
  const historyDir = join(pluginsDir, "history", plugin);
  let names: string[];
  try {
    names = (await readdir(historyDir)).filter((entry) => entry.endsWith(".json"));
  } catch {
    return [];
  }
  const records = await Promise.all(
    names.map(async (entry) => {
      const fullPath = join(historyDir, entry);
      const st = await stat(fullPath);
      const rev = entry.slice(0, -".json".length);
      return { rev, fullPath, mtimeMs: st.mtimeMs };
    }),
  );
  records.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.rev < b.rev ? -1 : a.rev > b.rev ? 1 : 0));

  const kept = new Set<string>([activeRev]);
  for (const rec of records) {
    if (kept.size >= Math.max(1, keep)) break;
    kept.add(rec.rev);
  }

  const pruned: string[] = [];
  for (const rec of records) {
    if (kept.has(rec.rev)) continue;
    await rm(rec.fullPath, { force: true });
    for (const prefix of [`@pol-market/${plugin}`, `@pol-view/${plugin}`]) {
      await rm(join(pluginsDir, "store", "assets", "plugins", rec.rev, prefix), { recursive: true, force: true });
    }
    pruned.push(rec.rev);
  }
  return pruned;
}

export async function deployPluginToDir(options: DeployPluginOptions): Promise<DeployPluginResult> {
  assertValidPluginName(options.plugin);
  const buildDir = resolve(options.buildDir);
  const pluginsDir = resolve(options.pluginsDir);
  const keep = options.keep ?? 5;
  const dryRun = options.dryRun === true;

  const builtDescriptorPath = join(buildDir, "plugins", "entries", `${options.plugin}.json`);
  const descriptor = await readDescriptorFile(builtDescriptorPath, options.plugin);
  if (!descriptor) {
    throw new Error(`Invalid or missing plugin descriptor at ${builtDescriptorPath}`);
  }
  await verifyDescriptorFiles(descriptor, buildDir);

  const entryTarget = join(pluginsDir, "entries", `${options.plugin}.json`);
  const existing = await readDescriptorFile(entryTarget, options.plugin);
  const filePaths = Object.keys(descriptor.files);

  if (dryRun) {
    return {
      plugin: options.plugin,
      rev: descriptor.rev,
      previousRev: existing?.rev,
      stagedFiles: filePaths.length,
      prunedRevs: [],
      dryRun: true,
    };
  }

  const storeDir = join(pluginsDir, "store");
  for (const assetPath of filePaths) {
    const src = join(buildDir, assetPath.slice(1));
    const dest = join(storeDir, assetPath.slice(1));
    await atomicCopyFile(src, dest);
    const gzSrc = `${src}.gz`;
    if (existsSync(gzSrc)) {
      await atomicCopyFile(gzSrc, `${dest}.gz`);
    }
  }

  const serialized = `${JSON.stringify(descriptor)}\n`;
  await atomicWriteFile(join(pluginsDir, "history", options.plugin, `${descriptor.rev}.json`), serialized);
  await atomicWriteFile(entryTarget, serialized);

  const prunedRevs = await prunePluginHistory(options.plugin, pluginsDir, descriptor.rev, keep);
  return {
    plugin: options.plugin,
    rev: descriptor.rev,
    previousRev: existing?.rev,
    stagedFiles: filePaths.length,
    prunedRevs,
    dryRun: false,
  };
}

export async function rollbackPluginInDir(options: RollbackPluginOptions): Promise<RollbackPluginResult> {
  assertValidPluginName(options.plugin);
  const pluginsDir = resolve(options.pluginsDir);
  const dryRun = options.dryRun === true;
  const entryTarget = join(pluginsDir, "entries", `${options.plugin}.json`);
  const current = await readDescriptorFile(entryTarget, options.plugin);
  const historyDir = join(pluginsDir, "history", options.plugin);

  let targetRev = options.rev?.trim();
  if (!targetRev) {
    let entries: string[];
    try {
      entries = (await readdir(historyDir)).filter((entry) => entry.endsWith(".json"));
    } catch {
      throw new Error(`No rollback history found for ${options.plugin}`);
    }
    const candidates = await Promise.all(
      entries.map(async (entry) => {
        const fullPath = join(historyDir, entry);
        const st = await stat(fullPath);
        return { rev: entry.slice(0, -".json".length), mtimeMs: st.mtimeMs };
      }),
    );
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const prev = candidates.find((item) => item.rev !== current?.rev);
    if (!prev) throw new Error(`No previous revision available to roll back ${options.plugin}`);
    targetRev = prev.rev;
  }

  if (!/^[a-f0-9]{12,64}$/.test(targetRev)) {
    throw new Error(`Invalid target revision: ${targetRev}`);
  }

  const targetHistoryPath = join(historyDir, `${targetRev}.json`);
  const targetDescriptor = await readDescriptorFile(targetHistoryPath, options.plugin);
  if (!targetDescriptor) {
    throw new Error(`Missing or invalid history descriptor for ${options.plugin} rev ${targetRev}`);
  }
  await verifyDescriptorFiles(targetDescriptor, join(pluginsDir, "store"));

  if (!dryRun) {
    await atomicWriteFile(entryTarget, `${JSON.stringify(targetDescriptor)}\n`);
  }

  return {
    plugin: options.plugin,
    rev: targetDescriptor.rev,
    previousRev: current?.rev,
    dryRun,
  };
}

function isRemoteTarget(target: string): boolean {
  return target.includes(":") && !target.startsWith("/") && !target.startsWith(".");
}

function parseRemoteTarget(target: string): { readonly host: string; readonly dir: string } {
  const idx = target.indexOf(":");
  const host = target.slice(0, idx);
  const dir = target.slice(idx + 1) || "/srv/pol-plugins";
  if (!host || !dir.startsWith("/")) {
    throw new Error(`Remote target must be <user@host>:</abs/path>, got ${target}`);
  }
  return { host, dir };
}

async function deployPluginRemote(options: {
  readonly plugin: string;
  readonly buildDir: string;
  readonly target: string;
  readonly site?: string;
  readonly keep: number;
  readonly dryRun: boolean;
}): Promise<void> {
  assertValidPluginName(options.plugin);
  const { host, dir } = parseRemoteTarget(options.target);
  const buildDir = resolve(options.buildDir);
  const descriptorPath = join(buildDir, "plugins", "entries", `${options.plugin}.json`);
  const descriptor = await readDescriptorFile(descriptorPath, options.plugin);
  if (!descriptor) throw new Error(`Invalid or missing plugin descriptor at ${descriptorPath}`);
  await verifyDescriptorFiles(descriptor, buildDir);

  if (options.dryRun) {
    console.log(`[dry-run] deploy ${options.plugin} rev=${descriptor.rev} -> ${host}:${dir}`);
    return;
  }

  const assetsRoot = join(buildDir, "assets", "plugins");
  execFileSync("ssh", [host, `mkdir -p ${dir}/store/assets/plugins ${dir}/entries ${dir}/history/${options.plugin}`], {
    stdio: "inherit",
  });
  execFileSync("rsync", ["-az", `${assetsRoot}/`, `${host}:${dir}/store/assets/plugins/`], { stdio: "inherit" });
  const tmpRemote = `${dir}/entries/.${options.plugin}.json.${process.pid}.tmp`;
  execFileSync("rsync", ["-az", descriptorPath, `${host}:${tmpRemote}`], { stdio: "inherit" });
  const remoteScript = [
    `set -euo pipefail`,
    `cp "${tmpRemote}" "${dir}/history/${options.plugin}/${descriptor.rev}.json"`,
    `mv "${tmpRemote}" "${dir}/entries/${options.plugin}.json"`,
    `ls -1t "${dir}/history/${options.plugin}"/*.json 2>/dev/null | tail -n +${options.keep + 1} | while read -r old; do`,
    `  old_rev="$(basename "$old" .json)"`,
    `  if [ "$old_rev" != "${descriptor.rev}" ]; then rm -f "$old"; fi`,
    `done`,
  ].join("\n");
  execFileSync("ssh", [host, "bash", "-s"], { input: remoteScript, stdio: ["pipe", "inherit", "inherit"] });
  if (options.site) {
    const res = await fetch(`${options.site.replace(/\/+$/, "")}/plugins/index.json`, { cache: "no-store" });
    if (!res.ok) throw new Error(`Verification fetch failed with HTTP ${res.status}`);
    const body = (await res.json()) as { plugins?: { name: string; rev: string }[] };
    const live = body.plugins?.find((item) => item.name === options.plugin);
    if (live?.rev !== descriptor.rev) {
      throw new Error(`Live catalog rev mismatch for ${options.plugin}: expected ${descriptor.rev}, got ${live?.rev ?? "missing"}`);
    }
  }
  console.log(`deployed ${options.plugin} rev=${descriptor.rev} -> ${host}:${dir}`);
}

async function rollbackPluginRemote(options: {
  readonly plugin: string;
  readonly target: string;
  readonly rev?: string;
  readonly dryRun: boolean;
}): Promise<void> {
  assertValidPluginName(options.plugin);
  const { host, dir } = parseRemoteTarget(options.target);
  const targetRev = options.rev?.trim() ?? "";
  if (targetRev && !/^[a-f0-9]{12,64}$/.test(targetRev)) {
    throw new Error(`Invalid target revision: ${targetRev}`);
  }
  if (options.dryRun) {
    console.log(`[dry-run] rollback ${options.plugin} rev=${targetRev || "<previous>"} on ${host}:${dir}`);
    return;
  }
  const script = [
    `set -euo pipefail`,
    `entry="${dir}/entries/${options.plugin}.json"`,
    `hist="${dir}/history/${options.plugin}"`,
    `target="${targetRev}"`,
    `if [ -z "$target" ]; then`,
    `  current="$(node -e 'const fs=require("node:fs"); try { console.log(JSON.parse(fs.readFileSync(process.argv[1],"utf8")).rev||""); } catch {}' "$entry")"`,
    `  for f in $(ls -1t "$hist"/*.json 2>/dev/null); do`,
    `    r="$(basename "$f" .json)"`,
    `    if [ "$r" != "$current" ]; then target="$r"; break; fi`,
    `  done`,
    `fi`,
    `if [ -z "$target" ] || [ ! -f "$hist/$target.json" ]; then echo "No rollback target for ${options.plugin}" >&2; exit 1; fi`,
    `tmp="${dir}/entries/.${options.plugin}.json.$$.tmp"`,
    `cp "$hist/$target.json" "$tmp"`,
    `mv "$tmp" "$entry"`,
    `echo "rolled back ${options.plugin} -> $target"`,
  ].join("\n");
  execFileSync("ssh", [host, "bash", "-s"], { input: script, stdio: ["pipe", "inherit", "inherit"] });
}

function parseCli(argv: readonly string[]) {
  let plugin = "";
  let buildDir = resolve(import.meta.dirname, "..", "apps", "web", "dist-plugin");
  let target = "";
  let site = "";
  let rollback = false;
  let rollbackRev = "";
  let keep = 5;
  let dryRun = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--plugin") {
      plugin = argv[++i] ?? "";
    } else if (arg === "--build-dir") {
      buildDir = resolve(argv[++i] ?? "");
    } else if (arg === "--target") {
      target = argv[++i] ?? "";
    } else if (arg === "--site") {
      site = argv[++i] ?? "";
    } else if (arg === "--keep") {
      keep = Number.parseInt(argv[++i] ?? "5", 10);
      if (!Number.isInteger(keep) || keep < 1) throw new Error("--keep must be a positive integer");
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--rollback") {
      rollback = true;
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        rollbackRev = next;
        i += 1;
      }
    } else {
      throw new Error(`Unknown argument ${arg}`);
    }
  }
  if (!plugin || !target) {
    throw new Error(
      "Usage: node scripts/deploy-plugin.ts --plugin <name> --target <dir|user@host:/path> [--build-dir <dir>] [--site <origin>] [--keep 5] [--dry-run] [--rollback [rev]]",
    );
  }
  return { plugin, buildDir, target, site, rollback, rollbackRev, keep, dryRun };
}

if (import.meta.main) {
  const args = parseCli(process.argv.slice(2));
  if (isRemoteTarget(args.target)) {
    if (args.rollback) {
      await rollbackPluginRemote({
        plugin: args.plugin,
        target: args.target,
        ...(args.rollbackRev ? { rev: args.rollbackRev } : {}),
        dryRun: args.dryRun,
      });
    } else {
      await deployPluginRemote({
        plugin: args.plugin,
        buildDir: args.buildDir,
        target: args.target,
        ...(args.site ? { site: args.site } : {}),
        keep: args.keep,
        dryRun: args.dryRun,
      });
    }
  } else if (args.rollback) {
    const result = await rollbackPluginInDir({
      plugin: args.plugin,
      pluginsDir: args.target,
      ...(args.rollbackRev ? { rev: args.rollbackRev } : {}),
      dryRun: args.dryRun,
    });
    console.log(JSON.stringify(result));
  } else {
    const result = await deployPluginToDir({
      plugin: args.plugin,
      buildDir: args.buildDir,
      pluginsDir: args.target,
      keep: args.keep,
      dryRun: args.dryRun,
    });
    console.log(JSON.stringify(result));
  }
}
