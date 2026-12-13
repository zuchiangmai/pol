import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { importsOf, packageOf } from "./check-deps.ts";

const DEFAULT_REPO_ROOT = resolve(import.meta.dirname, "..");
const DEFAULT_REL_OUT_DIR = join("dist", "pol-cli-pkg");
const PACKAGE_NAME = "@zuchiangmai/pol";
const SHEBANG = "#!/usr/bin/env node";
const DEP_SECTIONS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const;
const WORKSPACE_GROUPS = ["apps", "packages", "packages/client", "market", "vendor"] as const;

export interface PackCliOptions {
  readonly repoRoot?: string;
  readonly outDir?: string;
  readonly tarball?: boolean | string;
  readonly skipBuild?: boolean;
}

export interface PackCliResult {
  readonly ok: true;
  readonly name: typeof PACKAGE_NAME;
  readonly version: string;
  readonly outDir: string;
  readonly entry: string;
  readonly filesCount: number;
  readonly totalBytes: number;
  readonly tarball?: string;
  readonly tarballBytes?: number;
}

export interface PackCliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
}

const DEFAULT_IO: PackCliIo = {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
};

const PACK_USAGE = `Usage:
  node scripts/pack-cli.ts [--out-dir <path>] [--tarball [file.tgz]] [--skip-build] [--json]

Stage a standalone ${PACKAGE_NAME} CLI package from apps/cli/dist and optionally pack a release tarball.

Options:
  --out-dir <path>      Target directory for staged package files (default: dist/pol-cli-pkg)
  --tarball [file.tgz]  Create zuchiangmai-pol-<version>.tgz via npm pack (or write to file.tgz)
  --skip-build          Reuse existing apps/cli/dist/pol.mjs without running rolldown
  --json                Output machine-readable JSON summary
  -h, --help            Show this help message`;

function withNodePathEnv(): NodeJS.ProcessEnv {
  const nodeBinDir = dirname(process.execPath);
  const pathSep = process.platform === "win32" ? ";" : ":";
  const currentPath = process.env.PATH ?? "";
  return {
    ...process.env,
    PATH: currentPath === "" ? nodeBinDir : `${nodeBinDir}${pathSep}${currentPath}`,
  };
}

function readJsonRecord(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

function collectWorkspaceManifests(repoRoot: string): Record<string, unknown>[] {
  const manifests: Record<string, unknown>[] = [];
  const rootManifest = join(repoRoot, "package.json");
  if (statSync(rootManifest, { throwIfNoEntry: false })?.isFile()) {
    manifests.push(readJsonRecord(rootManifest));
  }
  for (const group of WORKSPACE_GROUPS) {
    const groupDir = join(repoRoot, group);
    if (!statSync(groupDir, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const entry of readdirSync(groupDir)) {
      const pkgFile = join(groupDir, entry, "package.json");
      if (statSync(pkgFile, { throwIfNoEntry: false })?.isFile()) {
        manifests.push(readJsonRecord(pkgFile));
      }
    }
  }
  return manifests;
}

function isConcreteVersion(version: string): boolean {
  const trimmed = version.trim();
  return trimmed !== "" && trimmed !== "*" && !trimmed.startsWith("workspace:");
}

export function resolveBundleDependencies(repoRoot: string, bundleFiles: readonly string[]): Record<string, string> {
  const referenced = new Set<string>();
  for (const file of bundleFiles) {
    const source = readFileSync(file, "utf8");
    for (const { specifier } of importsOf(source, file)) {
      const pkg = packageOf(specifier);
      if (pkg !== undefined) referenced.add(pkg);
    }
  }
  if (referenced.size === 0) return {};

  const manifests = collectWorkspaceManifests(repoRoot);
  const workspaceNames = new Set<string>();
  const pinnedVersions = new Map<string, string>();

  for (const manifest of manifests) {
    if (typeof manifest.name === "string" && manifest.name !== "pol") {
      workspaceNames.add(manifest.name);
    }
    for (const section of DEP_SECTIONS) {
      const record = manifest[section];
      if (!record || typeof record !== "object") continue;
      for (const [dep, rawVer] of Object.entries(record as Record<string, unknown>)) {
        if (typeof rawVer === "string" && isConcreteVersion(rawVer) && !pinnedVersions.has(dep)) {
          pinnedVersions.set(dep, rawVer.trim());
        }
      }
    }
  }

  const out: Record<string, string> = {};
  for (const dep of [...referenced].sort()) {
    if (workspaceNames.has(dep)) {
      throw new Error(`CLI bundle references unbundled workspace package "${dep}".`);
    }
    const pinned = pinnedVersions.get(dep);
    if (pinned === undefined) {
      throw new Error(`Cannot resolve pinned version for external CLI dependency "${dep}".`);
    }
    out[dep] = pinned;
  }
  return out;
}

function buildStandaloneReadme(): string {
  return `# ${PACKAGE_NAME}

Standalone CLI and MCP server for the Pol local-first city platform.

## Get started

Install a local build named pol-cli.tgz to keep the pol command on your path.
For a one-time look at a published build, run \`npx ${PACKAGE_NAME} --help\`.

\`\`\`sh
npm install --global ./pol-cli.tgz
pol --version
pol --list
pol identity whoami --local
pol tui --local
\`\`\`

Press q to exit the terminal interface. To connect a city, run
\`pol tui --city <url>\` with your city's address and choose Sign In.
Use Accounts to switch identities and Settings to save defaults.

## Reuse a local process

\`\`\`sh
pol daemon start --local
pol daemon status
pol notes list --local --daemon --json
pol daemon stop
\`\`\`

Use the same directory, city and local mode for each command.
Run \`pol config set daemon true\` to prefer an existing daemon.

## Connect an MCP client

Use \`pol mcp --local\` as the stdio server command for offline access.
Use \`pol mcp --help\` for city and app filters.

## Requirements

- Node.js \`>=22.5.0\` (uses built-in \`node:sqlite\`)
`;
}

function runRolldownBuild(repoRoot: string): void {
  const binName = process.platform === "win32" ? "rolldown.cmd" : "rolldown";
  const localBin = join(repoRoot, "node_modules", ".bin", binName);
  const command = existsSync(localBin) ? localBin : binName;
  execFileSync(command, ["-c", "apps/cli/rolldown.config.mjs"], {
    cwd: repoRoot,
    env: withNodePathEnv(),
    stdio: "pipe",
  });
}

function packTarball(outDir: string, version: string, tarballOption: true | string): { readonly path: string; readonly bytes: number } {
  const packTmp = mkdtempSync(join(tmpdir(), "pol-cli-pack-"));
  try {
    const cacheDir = join(packTmp, "cache");
    const destDir = join(packTmp, "dest");
    mkdirSync(cacheDir, { recursive: true });
    mkdirSync(destDir, { recursive: true });

    const npmName = process.platform === "win32" ? "npm.cmd" : "npm";
    const siblingNpm = join(dirname(process.execPath), npmName);
    const npmBin = existsSync(siblingNpm) ? siblingNpm : npmName;

    execFileSync(npmBin, ["pack", "--quiet", "--cache", cacheDir, "--pack-destination", destDir], {
      cwd: outDir,
      encoding: "utf8",
      env: {
        ...withNodePathEnv(),
        npm_config_update_notifier: "false",
        npm_config_audit: "false",
        npm_config_fund: "false",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    const packedFile = readdirSync(destDir).find((name) => name.endsWith(".tgz"));
    if (packedFile === undefined) {
      throw new Error("npm pack completed without producing a .tgz archive.");
    }

    const defaultName = `zuchiangmai-pol-${version}.tgz`;
    let targetPath: string;
    if (tarballOption === true) {
      targetPath = join(outDir, defaultName);
    } else {
      const resolved = resolve(tarballOption);
      targetPath = statSync(resolved, { throwIfNoEntry: false })?.isDirectory() ? join(resolved, defaultName) : resolved;
    }

    mkdirSync(dirname(targetPath), { recursive: true });
    copyFileSync(join(destDir, packedFile), targetPath);
    return {
      path: targetPath,
      bytes: statSync(targetPath).size,
    };
  } finally {
    rmSync(packTmp, { recursive: true, force: true });
  }
}

export function collectReachableChunks(distEntry: string, cliDistDir: string): string[] {
  const resolvedChunksDir = resolve(cliDistDir, "chunks");
  const visited = new Set<string>([resolve(distEntry)]);
  const queue: string[] = [resolve(distEntry)];
  const chunkNames = new Set<string>();

  while (queue.length > 0) {
    const current = queue.pop();
    if (current === undefined) continue;
    const source = readFileSync(current, "utf8");
    for (const { specifier } of importsOf(source, current)) {
      if (!specifier.startsWith(".")) continue;
      const target = resolve(dirname(current), specifier);
      if (!statSync(target, { throwIfNoEntry: false })?.isFile()) continue;
      if (dirname(target) === resolvedChunksDir && target.endsWith(".mjs")) {
        chunkNames.add(target.slice(resolvedChunksDir.length + 1));
      }
      if (!visited.has(target)) {
        visited.add(target);
        queue.push(target);
      }
    }
  }
  return [...chunkNames].sort();
}

export function packCli(options: PackCliOptions = {}): PackCliResult {
  const repoRoot = resolve(options.repoRoot ?? DEFAULT_REPO_ROOT);
  const outDir = options.outDir !== undefined ? resolve(options.outDir) : join(repoRoot, DEFAULT_REL_OUT_DIR);
  const cliDistDir = join(repoRoot, "apps", "cli", "dist");

  if (outDir === repoRoot || outDir === join(repoRoot, "apps", "cli") || outDir === cliDistDir) {
    throw new Error(`Refusing to stage standalone package directly inside source directory: ${outDir}`);
  }

  const cliPkgPath = join(repoRoot, "apps", "cli", "package.json");
  const cliPkg = readJsonRecord(cliPkgPath);
  const version = typeof cliPkg.version === "string" ? cliPkg.version.trim() : "";
  if (version === "") {
    throw new Error(`Missing valid version in ${cliPkgPath}`);
  }

  if (!options.skipBuild) {
    runRolldownBuild(repoRoot);
  }

  const distEntry = join(cliDistDir, "pol.mjs");
  if (!statSync(distEntry, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Missing CLI bundle at ${distEntry}. Run "npm run build:cli" or omit --skip-build.`);
  }

  const distChunksDir = join(cliDistDir, "chunks");
  const chunkNames = collectReachableChunks(distEntry, cliDistDir);

  const bundleFiles = [distEntry, ...chunkNames.map((name) => join(distChunksDir, name))];
  const neededDeps = resolveBundleDependencies(repoRoot, bundleFiles);

  mkdirSync(outDir, { recursive: true });
  rmSync(join(outDir, "chunks"), { recursive: true, force: true });

  const rawEntryText = readFileSync(distEntry, "utf8");
  const entryText = rawEntryText.startsWith(SHEBANG) ? rawEntryText : `${SHEBANG}\n${rawEntryText}`;
  const stagedEntry = join(outDir, "pol.mjs");
  writeFileSync(stagedEntry, entryText);
  chmodSync(stagedEntry, 0o755);

  const stagedFiles: string[] = [stagedEntry];
  if (chunkNames.length > 0) {
    const stagedChunksDir = join(outDir, "chunks");
    mkdirSync(stagedChunksDir, { recursive: true });
    for (const chunkName of chunkNames) {
      const target = join(stagedChunksDir, chunkName);
      copyFileSync(join(distChunksDir, chunkName), target);
      stagedFiles.push(target);
    }
  }

  const standaloneManifest = {
    name: PACKAGE_NAME,
    version,
    description: "Pol local-first city platform CLI and MCP server",
    type: "module",
    license: "MIT",
    bin: {
      pol: "./pol.mjs",
    },
    files: ["pol.mjs", "chunks", "README.md"],
    engines: {
      node: ">=22.5.0",
    },
    ...(Object.keys(neededDeps).length > 0 ? { dependencies: neededDeps } : {}),
  };

  const stagedPkgPath = join(outDir, "package.json");
  writeFileSync(stagedPkgPath, `${JSON.stringify(standaloneManifest, null, 2)}\n`);
  stagedFiles.push(stagedPkgPath);

  const stagedReadmePath = join(outDir, "README.md");
  writeFileSync(stagedReadmePath, buildStandaloneReadme());
  stagedFiles.push(stagedReadmePath);

  const filesCount = stagedFiles.length;
  const totalBytes = stagedFiles.reduce((sum, file) => sum + statSync(file).size, 0);

  const tarballInfo =
    options.tarball !== undefined && options.tarball !== false ? packTarball(outDir, version, options.tarball) : undefined;

  return {
    ok: true,
    name: PACKAGE_NAME,
    version,
    outDir,
    entry: stagedEntry,
    filesCount,
    totalBytes,
    ...(tarballInfo !== undefined ? { tarball: tarballInfo.path, tarballBytes: tarballInfo.bytes } : {}),
  };
}

interface ParsedPackArgs {
  readonly help: boolean;
  readonly json: boolean;
  readonly skipBuild: boolean;
  readonly outDir?: string;
  readonly tarball?: boolean | string;
}

function parsePackCliArgs(argv: readonly string[]): ParsedPackArgs {
  let help = false;
  let json = false;
  let skipBuild = false;
  let outDir: string | undefined;
  let tarball: boolean | string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    if (token === "--help" || token === "-h") {
      help = true;
      continue;
    }
    if (token === "--json") {
      json = true;
      continue;
    }
    if (token === "--skip-build") {
      skipBuild = true;
      continue;
    }
    if (token === "--out-dir") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new Error("--out-dir requires a <path> value.");
      }
      outDir = next;
      i += 1;
      continue;
    }
    if (token.startsWith("--out-dir=")) {
      const val = token.slice("--out-dir=".length);
      if (val === "") throw new Error("--out-dir requires a non-empty <path> value.");
      outDir = val;
      continue;
    }
    if (token === "--tarball") {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        tarball = next;
        i += 1;
      } else {
        tarball = true;
      }
      continue;
    }
    if (token.startsWith("--tarball=")) {
      const val = token.slice("--tarball=".length);
      if (val === "") throw new Error("--tarball=<file.tgz> requires a non-empty path.");
      tarball = val;
      continue;
    }
    throw new Error(`Unknown argument "${token}". Run with --help for usage.`);
  }

  return {
    help,
    json,
    skipBuild,
    ...(outDir !== undefined ? { outDir } : {}),
    ...(tarball !== undefined ? { tarball } : {}),
  };
}

export function runPackCli(argv: readonly string[], io: PackCliIo = DEFAULT_IO): number {
  const jsonHint = argv.includes("--json");
  let parsed: ParsedPackArgs;
  try {
    parsed = parsePackCliArgs(argv);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (jsonHint) {
      io.stdout(JSON.stringify({ ok: false, error: message }));
    } else {
      io.stderr(`pack-cli: ${message}`);
    }
    return 2;
  }

  if (parsed.help) {
    io.stdout(PACK_USAGE);
    return 0;
  }

  try {
    const result = packCli({
      skipBuild: parsed.skipBuild,
      ...(parsed.outDir !== undefined ? { outDir: parsed.outDir } : {}),
      ...(parsed.tarball !== undefined ? { tarball: parsed.tarball } : {}),
    });
    if (parsed.json) {
      io.stdout(JSON.stringify(result));
    } else {
      io.stdout(`Staged ${result.name}@${result.version} in ${result.outDir} (${result.filesCount} files, ${result.totalBytes} bytes)`);
      if (result.tarball !== undefined) {
        io.stdout(`Tarball: ${result.tarball} (${result.tarballBytes ?? 0} bytes)`);
      }
    }
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (parsed.json) {
      io.stdout(JSON.stringify({ ok: false, error: message }));
    } else {
      io.stderr(`pack-cli: ${message}`);
    }
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = runPackCli(process.argv.slice(2));
}
