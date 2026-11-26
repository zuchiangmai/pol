// Only a profile starts pol (AGENTS.md "只经 profile 启动"; dsh's
// verify-application-entrypoints). This check fails when someone adds another
// way in:
//   - a package that declares a `bin`, other than @pol/cli;
//   - a root script that runs a file with node, other than the pol command
//     and these checks;
//   - source that makes its own Cordis root (`new Context(`), other than the
//     launcher (packages/boot/src/boot.ts); tests may.
// Run: node scripts/check-entrypoints.ts

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const problems: string[] = [];

function workspaces(): string[] {
  const dirs: string[] = [];
  for (const group of ["apps", "packages", "packages/client"]) {
    for (const name of readdirSync(join(root, group))) {
      const dir = join(root, group, name);
      if (statSync(join(dir, "package.json"), { throwIfNoEntry: false })) dirs.push(dir);
    }
  }
  return dirs;
}

function json(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

for (const dir of workspaces()) {
  const manifest = json(join(dir, "package.json"));
  if (manifest.bin !== undefined && manifest.name !== "@pol/cli") {
    problems.push(`${relative(root, dir)}/package.json declares a bin; only @pol/cli starts pol`);
  }
}

const ALLOWED_NODE_FILES = new Set([
  "apps/cli/src/main.ts",
  "scripts/check-entrypoints.ts",
  "scripts/build-market.ts",
  "scripts/check-market.ts",
  "scripts/check-ui.ts",
  "scripts/check-deps.ts",
  "scripts/check-explicit.ts",
  "scripts/check-commits.ts",
  "scripts/test-affected.ts",
]);
const scripts = (json(join(root, "package.json")).scripts ?? {}) as Record<string, string>;
for (const [name, command] of Object.entries(scripts)) {
  for (const match of command.matchAll(/\bnode\s+(?:--\S+\s+)*(\S+\.[cm]?[jt]s)\b/g)) {
    const file = match[1] ?? "";
    if (!ALLOWED_NODE_FILES.has(file))
      problems.push(`npm script "${name}" runs ${file}; start pol through apps/cli/src/main.ts with a profile`);
  }
}

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === "test") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.[cm]?ts$/.test(name) && !name.endsWith(".d.ts") && !name.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

const LAUNCHER = "packages/boot/src/boot.ts";
for (const dir of workspaces()) {
  for (const file of sources(join(dir, "src"))) {
    const where = relative(root, file);
    if (where === LAUNCHER) continue;
    const text = readFileSync(file, "utf8");
    if (/\bnew\s+Context\s*\(/.test(text)) problems.push(`${where} makes its own Cordis root; trees start from a profile (${LAUNCHER})`);
  }
}

if (problems.length > 0) {
  console.error(`entry points:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  process.exit(1);
}
console.log("entry points: only profiles start pol");
