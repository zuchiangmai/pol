import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { importsOf, packageOf } from "./check-deps.ts";
import { externalLockfileDigest } from "./lockfile-digest.ts";

const GROUPS = ["apps", "packages", "packages/client", "market", "vendor"] as const;
const DEP_SECTIONS = ["dependencies", "peerDependencies", "devDependencies", "optionalDependencies"] as const;
const FULL_SUITE_TRIGGERS = new Set(["package.json", "tsconfig.json"]);
const WORDS_TEST = "scripts/words-live.test.ts";
const GIT_MAX_BUFFER_BYTES = 64 * 1024 * 1024;

export interface WorkspaceNode {
  readonly name: string;
  readonly dir: string;
  readonly hasTests: boolean;
  readonly deps: ReadonlySet<string>;
}

export interface AffectedPlan {
  readonly all: boolean;
  readonly targets: readonly string[];
  readonly packages: readonly string[];
}

export interface ResolveAffectedOptions {
  readonly directOnly?: boolean;
  readonly base?: string;
  readonly baseLockfile?: string;
  readonly currentLockfile?: string;
}

function collectSourceFiles(root: string, relDir: string, out: string[] = []): string[] {
  const full = join(root, relDir);
  if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) return out;
  for (const entry of readdirSync(full)) {
    if (entry === "node_modules" || entry === "dist") continue;
    const rel = `${relDir}/${entry}`;
    if (statSync(join(root, rel)).isDirectory()) collectSourceFiles(root, rel, out);
    else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry) && !entry.endsWith(".d.ts")) out.push(rel);
  }
  return out;
}

export function buildWorkspaceGraph(root: string): Map<string, WorkspaceNode> {
  const raw: { name: string; dir: string; manifest: Record<string, unknown> }[] = [];
  for (const group of GROUPS) {
    const gPath = join(root, group);
    if (!statSync(gPath, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const sub of readdirSync(gPath)) {
      const dir = `${group}/${sub}`;
      const pkgFile = join(root, dir, "package.json");
      if (!statSync(pkgFile, { throwIfNoEntry: false })?.isFile()) continue;
      const manifest = JSON.parse(readFileSync(pkgFile, "utf8")) as Record<string, unknown>;
      if (typeof manifest.name === "string") raw.push({ name: manifest.name, dir, manifest });
    }
  }
  const known = new Set(raw.map((p) => p.name));
  const nodes = new Map<string, WorkspaceNode>();

  for (const { name, dir, manifest } of raw) {
    const deps = new Set<string>();
    for (const sec of DEP_SECTIONS) {
      const block = manifest[sec];
      if (block && typeof block === "object") {
        for (const dep of Object.keys(block as Record<string, unknown>)) {
          if (dep !== name && known.has(dep)) deps.add(dep);
        }
      }
    }
    for (const file of [...collectSourceFiles(root, `${dir}/src`), ...collectSourceFiles(root, `${dir}/test`)]) {
      for (const { specifier } of importsOf(readFileSync(join(root, file), "utf8"))) {
        const dep = packageOf(specifier);
        if (dep !== undefined && dep !== name && known.has(dep)) deps.add(dep);
      }
    }
    const hasTests = statSync(join(root, dir, "test"), { throwIfNoEntry: false })?.isDirectory() === true;
    nodes.set(name, { name, dir, hasTests, deps });
  }
  return nodes;
}

function readGitFileAtBase(root: string, base: string, relPath: string): string | undefined {
  let ref = base;
  try {
    const merged = execFileSync("git", ["-C", root, "merge-base", base, "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (merged !== "") ref = merged;
  } catch {
    ref = base;
  }
  try {
    return execFileSync("git", ["-C", root, "show", `${ref}:${relPath}`], {
      encoding: "utf8",
      maxBuffer: GIT_MAX_BUFFER_BYTES,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return undefined;
  }
}

function didExternalLockfileChange(root: string, options: ResolveAffectedOptions): boolean {
  const baseRaw = options.baseLockfile ?? readGitFileAtBase(root, options.base ?? "HEAD", "package-lock.json");
  if (baseRaw === undefined) return true;
  let currentRaw = options.currentLockfile;
  if (currentRaw === undefined) {
    const lockPath = join(root, "package-lock.json");
    if (!statSync(lockPath, { throwIfNoEntry: false })?.isFile()) return true;
    try {
      currentRaw = readFileSync(lockPath, "utf8");
    } catch {
      return true;
    }
  }
  return externalLockfileDigest(baseRaw) !== externalLockfileDigest(currentRaw);
}

export function resolveAffected(
  root: string,
  graph: ReadonlyMap<string, WorkspaceNode>,
  changedFiles: readonly string[],
  options: ResolveAffectedOptions = {},
): AffectedPlan {
  const normalized = [...new Set(changedFiles.map((f) => f.replace(/\\/g, "/").replace(/^\.\//, "")).filter((f) => f !== ""))];
  const fullTrigger =
    normalized.some((f) => FULL_SUITE_TRIGGERS.has(f) || /^vitest\.config\./.test(f)) ||
    (normalized.includes("package-lock.json") && didExternalLockfileChange(root, options));
  if (fullTrigger) {
    const allPkgs = [...graph.values()].filter((n) => n.hasTests);
    return {
      all: true,
      targets: [],
      packages: allPkgs.map((n) => n.name).sort(),
    };
  }

  const byDir = [...graph.values()].sort((a, b) => b.dir.length - a.dir.length);
  const reverseDeps = new Map<string, Set<string>>();
  for (const node of graph.values()) {
    for (const dep of node.deps) {
      let dependents = reverseDeps.get(dep);
      if (!dependents) {
        dependents = new Set();
        reverseDeps.set(dep, dependents);
      }
      dependents.add(node.name);
    }
  }

  const seedPkgs = new Set<string>();
  const scriptTests = new Set<string>();

  for (const file of normalized) {
    const owner = byDir.find((n) => file === n.dir || file.startsWith(`${n.dir}/`));
    if (owner) {
      seedPkgs.add(owner.name);
      continue;
    }
    if (file.startsWith("scripts/")) {
      if (file.endsWith(".test.ts")) {
        if (statSync(join(root, file), { throwIfNoEntry: false })?.isFile()) scriptTests.add(file);
      } else if (file.endsWith(".ts")) {
        const companion = `${file.slice(0, -3)}.test.ts`;
        if (statSync(join(root, companion), { throwIfNoEntry: false })?.isFile()) scriptTests.add(companion);
      }
    }
  }

  if (seedPkgs.size > 0 && statSync(join(root, WORDS_TEST), { throwIfNoEntry: false })?.isFile()) scriptTests.add(WORDS_TEST);

  const visited = new Set<string>(seedPkgs);
  if (!options.directOnly) {
    const queue = [...seedPkgs];
    while (queue.length > 0) {
      const cur = queue.pop() as string;
      for (const dep of reverseDeps.get(cur) ?? []) {
        if (!visited.has(dep)) {
          visited.add(dep);
          queue.push(dep);
        }
      }
    }
  }

  const affectedNodes = [...visited]
    .map((name) => graph.get(name))
    .filter((n): n is WorkspaceNode => n !== undefined)
    .sort((a, b) => a.name.localeCompare(b.name));

  const targets = [...affectedNodes.filter((n) => n.hasTests).map((n) => `${n.dir}/test`), ...[...scriptTests].sort()];

  return {
    all: false,
    targets,
    packages: affectedNodes.map((n) => n.name),
  };
}

function gitLines(root: string, args: readonly string[]): string[] {
  try {
    const out = execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out
      .split("\n")
      .map((s) => s.trim())
      .filter((s) => s !== "");
  } catch {
    return [];
  }
}

export function detectChangedFiles(root: string, base: string): string[] {
  const files = new Set<string>();
  for (const f of gitLines(root, ["diff", "--name-only", `${base}...HEAD`])) files.add(f);
  for (const f of gitLines(root, ["diff", "--name-only"])) files.add(f);
  for (const f of gitLines(root, ["diff", "--name-only", "--cached"])) files.add(f);
  for (const f of gitLines(root, ["ls-files", "--others", "--exclude-standard"])) files.add(f);
  return [...files].sort();
}

export function parseCliArgs(argv: readonly string[]): {
  readonly base: string;
  readonly directOnly: boolean;
  readonly listOnly: boolean;
  readonly vitestArgs: readonly string[];
} {
  let base = "origin/main";
  let directOnly = false;
  let listOnly = false;
  const vitestArgs: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--base" && i + 1 < argv.length) {
      base = argv[++i] ?? base;
    } else if (arg.startsWith("--base=")) {
      base = arg.slice("--base=".length);
    } else if (arg === "--direct") {
      directOnly = true;
    } else if (arg === "--list" || arg === "--dry-run") {
      listOnly = true;
    } else {
      vitestArgs.push(arg);
    }
  }
  return { base, directOnly, listOnly, vitestArgs };
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  const { base, directOnly, listOnly, vitestArgs } = parseCliArgs(process.argv.slice(2));
  const changed = detectChangedFiles(root, base);
  const graph = buildWorkspaceGraph(root);
  const plan = resolveAffected(root, graph, changed, { directOnly, base });

  if (listOnly) {
    if (plan.all) console.log("all");
    else for (const t of plan.targets) console.log(t);
    process.exit(0);
  }

  if (!plan.all && plan.targets.length === 0) {
    console.log("ok  no test suites affected by current changes");
    process.exit(0);
  }

  const label = plan.all ? "all workspaces (root config changed)" : `${plan.targets.length} target(s)`;
  console.log(`running vitest on ${label}${plan.all ? "" : `: ${plan.targets.join(", ")}`}`);
  const bin = join(root, "node_modules", ".bin", "vitest");
  const res = spawnSync(bin, ["run", ...plan.targets, ...vitestArgs], { cwd: root, stdio: "inherit" });
  process.exit(res.status ?? 1);
}
