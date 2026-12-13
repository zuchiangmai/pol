import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { collectImportedBindings, memberPropName, parseModule, unwrapExpr, walkAst } from "./ast.ts";

const root = new URL("..", import.meta.url).pathname;

const ALLOWED_NODE_FILES = new Set([
  "apps/cli/src/main.ts",
  "scripts/check-entrypoints.ts",
  "scripts/build-market.ts",
  "scripts/check-market.ts",
  "scripts/check-ui.ts",
  "scripts/check-deps.ts",
  "scripts/check-explicit.ts",
  "scripts/check-comments.ts",
  "scripts/check-garden.ts",
  "scripts/check-features.ts",
  "scripts/check-docs.ts",
  "scripts/browse.ts",
  "scripts/fuzz-ui.ts",
  "scripts/check-commits.ts",
  "scripts/check-words.ts",
  "scripts/test-affected.ts",
  "scripts/test-cordis-plugins.ts",
  "scripts/test-cordis.ts",
  "scripts/test-local.ts",
  "scripts/verify-static.ts",
  "scripts/pack-cli.ts",
]);

const LAUNCHER = "packages/boot/src/boot.ts";

function workspaces(base: string): string[] {
  const dirs: string[] = [];
  for (const group of ["apps", "packages", "packages/client"]) {
    const groupDir = join(base, group);
    if (!statSync(groupDir, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const name of readdirSync(groupDir)) {
      const dir = join(groupDir, name);
      if (statSync(join(dir, "package.json"), { throwIfNoEntry: false })) dirs.push(dir);
    }
  }
  return dirs;
}

function json(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

function sources(dir: string, out: string[] = []): string[] {
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return out;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === "test") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.[cm]?ts$/.test(name) && !name.endsWith(".d.ts") && !name.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

export function instantiatesContext(text: string, path?: string): boolean {
  let ast: ReturnType<typeof parseModule>;
  try {
    ast = parseModule(text, path);
  } catch {
    return false;
  }
  const imports = collectImportedBindings(ast);
  const contextNames = new Set<string>(["Context"]);
  const cordisNamespaces = new Set<string>();
  for (const [local, info] of imports) {
    if (!info.typeOnly && info.imported === "Context") contextNames.add(local);
    if (!info.typeOnly && info.source === "cordis" && (info.imported === "*" || info.imported === "default")) {
      cordisNamespaces.add(local);
    }
  }
  let hit = false;
  walkAst(ast, (node) => {
    if (hit || node.type !== "NewExpression") return;
    const callee = unwrapExpr(node.callee);
    if (callee?.type === "Identifier" && contextNames.has(callee.name as string)) hit = true;
    else if (callee?.type === "MemberExpression" && memberPropName(callee) === "Context") {
      const obj = unwrapExpr(callee.object);
      if (obj?.type === "Identifier" && cordisNamespaces.has(obj.name as string)) hit = true;
    }
  });
  return hit;
}

export function checkEntrypoints(base: string): string[] {
  const problems: string[] = [];
  for (const dir of workspaces(base)) {
    const manifest = json(join(dir, "package.json"));
    if (manifest.bin !== undefined && manifest.name !== "@pol/cli") {
      problems.push(
        `${relative(base, dir)}/package.json declares a bin; only @pol/cli starts pol — Fix: remove 'bin' and expose behavior as a plugin row loaded by a profile`,
      );
    }
  }

  const pkgPath = join(base, "package.json");
  if (statSync(pkgPath, { throwIfNoEntry: false })?.isFile()) {
    const scripts = (json(pkgPath).scripts ?? {}) as Record<string, string>;
    for (const [name, command] of Object.entries(scripts)) {
      for (const match of command.matchAll(/\bnode\s+(?:--\S+\s+)*(\S+\.[cm]?[jt]s)\b/g)) {
        const file = match[1] ?? "";
        if (!ALLOWED_NODE_FILES.has(file))
          problems.push(
            `npm script "${name}" runs ${file}; start pol through apps/cli/src/main.ts with a profile — Fix: route app boot through apps/cli/src/main.ts --profile <name>, or register pure verification scripts in ALLOWED_NODE_FILES`,
          );
      }
    }
  }

  for (const dir of workspaces(base)) {
    for (const file of sources(join(dir, "src"))) {
      const where = relative(base, file);
      if (where === LAUNCHER) continue;
      const text = readFileSync(file, "utf8");
      if (instantiatesContext(text, where)) {
        problems.push(
          `${where} makes its own Cordis root; trees start from a profile (${LAUNCHER}) — Fix: boot plugin trees via @pol/boot's profile runner instead of calling new Context()`,
        );
      }
    }
  }
  return problems;
}

if (import.meta.main) {
  const problems = checkEntrypoints(root);
  if (problems.length > 0) {
    console.error(`entry points:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log("entry points: only profiles start pol");
}
