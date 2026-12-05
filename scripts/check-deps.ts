import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { type AstNode, parseModule, staticStringValue, walkAst } from "./ast.ts";

const EXEMPT_FILE = "scripts/check-deps-exempt.json";

/** Legacy dependency rule exemption in `check-deps-exempt.json`. */
export interface Exempt {
  readonly from: string;
  readonly to: string;
  readonly rule: string;
  readonly why: string;
}

/** Five architectural package kinds governing import direction across `pol`. */
export const KINDS = {
  base: ["@pol/zu", "@pol/boot", "@pol/contract"],
  kit: ["@pol/app-kit", "@pol/health-kit", "@pol/landing", "@pol/locale", "@pol/qr", "@pol/svc-kit", "@pol/ui-kit", "@pol/ui"],
  framework: [
    "@pol/apps",
    "@pol/device",
    "@pol/host",
    "@pol/places",
    "@pol/pod",
    "@pol/ui-layout",
    "@pol/ui-theme",
    "@pol/ui-tree",
    "@pol/views",
  ],
  domain: [
    "@pol/ui-city",
    "@pol/ui-desk",
    "@pol/ui-widgets",
    "@pol/ui-identity",
    "@pol/ui-notes",
    "@pol/app-hall",
    "@pol/app-log",
    "@pol/app-passport",
    "@pol/app-vault",
    "@pol/app-push",
    "@pol/app-services",
    "@pol/app-workshop",
    "@pol/upgrade",
    "@pol/garden",
    "@pol/names",
    "@pol/near",
    "@pol/city-head",
    "@pol/city-index",
    "@pol/devdir",
    "@pol/svc-ai",
    "@pol/svc-art",
    "@pol/svc-config",
    "@pol/svc-echo",
    "@pol/svc-geo",
    "@pol/svc-link",
    "@pol/svc-live",
    "@pol/svc-quota",
    "@pol/svc-shot",
    "@pol/svc-social",
    "@pol/svc-sola",
    "@pol/svc-stt",
    "@pol/svc-switch",
    "@pol/svc-zutalk",
    "@pol-market/*",
  ],
  compose: [
    "@pol/bundle-base",
    "@pol/bundle-dev",
    "@pol/bundle-device",
    "@pol/bundle-host",
    "@pol/bundle-page",
    "@pol/page-testing",
    "@pol/cli",
    "@pol/web",
  ],
} as const satisfies Record<string, readonly string[]>;

/** Union of the five architectural package kinds. */
export type Kind = keyof typeof KINDS;

/** Resolve the architectural kind of a workspace package name. */
export function kindOf(name: string): Kind | undefined {
  for (const [kind, names] of Object.entries(KINDS) as [Kind, readonly string[]][]) {
    if (names.some((n) => n === name || (n.endsWith("/*") && name.startsWith(n.slice(0, -1))))) return kind;
  }
  return undefined;
}

/** Explain why package kind `from` may not import `to` (`code` vs type-only); `undefined` when permitted. */
export function kindBreak(from: Kind, to: Kind, code: boolean): string | undefined {
  if (from === "compose" || to === "base") return undefined;
  if (to === "compose") return "imports a composition";
  if (from === "base") return `is the base, which imports only the base; a ${to} is not`;
  if (to === "kit") return undefined;
  if (from === "kit") return "is a kit, which takes nothing of a plugin, not even types";
  if (from === "framework" && to === "domain") return "is framework, which knows no domain: not even its types";
  return code
    ? `takes code of a ${to} plugin: of a plugin only its types; what it does goes through ctx, what it draws through slots`
    : undefined;
}

/** Actionable remediation instruction printed alongside dependency gate failures. */
export function fixForProblem(problem: string): string | undefined {
  if (problem.includes(": undeclared: ") || problem.includes(": unused: ")) {
    return "Fix: run 'node scripts/check-deps.ts --write' to synchronize package.json dependencies.";
  }
  if (problem.includes(": cycle: ")) {
    return "Fix: extract shared schemas/types into @pol/contract or @pol/app-kit so package imports form a DAG.";
  }
  if (problem.includes(": kind: is of no kind:")) {
    return "Fix: classify the new package under base, kit, framework, domain, or compose in KINDS (scripts/check-deps.ts).";
  }
  if (problem.includes(": kind: ")) {
    return "Fix: change cross-plugin imports to 'import type' and cross boundaries via ctx services, ctx.slots, or signed records.";
  }
  return undefined;
}

const CHECKED = ["apps", "packages", "packages/client", "market"];
const VENDOR = "vendor";
const SECTIONS = ["dependencies", "peerDependencies", "devDependencies", "optionalDependencies"] as const;
const BUILTIN = new Set(builtinModules);

interface Manifest {
  name: string;
  [section: string]: unknown;
}

interface Package {
  readonly name: string;
  readonly dir: string;
  readonly manifest: Manifest;
}

interface Use {
  readonly from: string;
  readonly to: string;
  code: boolean;
}

function packagesIn(root: string, group: string): Package[] {
  if (!statSync(join(root, group), { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(join(root, group)).flatMap((name) => {
    const dir = `${group}/${name}`;
    const file = join(root, dir, "package.json");
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return [];
    const manifest = JSON.parse(readFileSync(file, "utf8")) as Manifest;
    return [{ name: manifest.name, dir, manifest }];
  });
}

function sources(root: string, dir: string, out: string[] = []): string[] {
  if (!statSync(join(root, dir), { throwIfNoEntry: false })?.isDirectory()) return out;
  for (const name of readdirSync(join(root, dir))) {
    if (name === "node_modules" || name === "test" || name === "__tests__") continue;
    const path = `${dir}/${name}`;
    if (statSync(join(root, path)).isDirectory()) sources(root, path, out);
    else if (/\.(ts|tsx|js|jsx|mjs)$/.test(name) && !/\.(test|spec)\.\w+$/.test(name) && !name.endsWith(".d.ts")) out.push(path);
  }
  return out;
}

/** Resolve the npm/workspace package name of a module specifier, or `undefined` for relative/builtin/virtual paths. */
export function packageOf(specifier: string): string | undefined {
  const bare = specifier.split("?")[0] ?? "";
  if (bare === "" || bare.startsWith(".") || bare.startsWith("/") || bare.startsWith("node:") || bare.includes(":")) return undefined;
  const parts = bare.split("/");
  const name = bare.startsWith("@") ? `${parts[0]}/${parts[1]}` : (parts[0] ?? "");
  return BUILTIN.has(name) ? undefined : name;
}

/** Parse every static, re-exported, and dynamic module import from AST and classify whether it brings runtime code. */
export function importsOf(text: string, path?: string): { specifier: string; code: boolean }[] {
  let ast: AstNode;
  try {
    ast = parseModule(text, path);
  } catch {
    return [];
  }
  const out: { specifier: string; code: boolean }[] = [];
  walkAst(ast, (node) => {
    if (node.type === "ImportDeclaration") {
      const specifier = staticStringValue(node.source);
      if (specifier === undefined) return;
      if (node.importKind === "type") {
        out.push({ specifier, code: false });
        return;
      }
      const specs = (node.specifiers as unknown[] | undefined) ?? [];
      if (specs.length === 0) {
        out.push({ specifier, code: true });
        return;
      }
      const allTypeSpecs = specs.every((s) => {
        const spec = s as AstNode | undefined;
        return spec?.type === "ImportSpecifier" && spec.importKind === "type";
      });
      out.push({ specifier, code: !allTypeSpecs });
    } else if (node.type === "ExportNamedDeclaration" && node.source) {
      const specifier = staticStringValue(node.source);
      if (specifier === undefined) return;
      if (node.exportKind === "type") {
        out.push({ specifier, code: false });
        return;
      }
      const specs = (node.specifiers as unknown[] | undefined) ?? [];
      const allTypeSpecs =
        specs.length > 0 &&
        specs.every((s) => {
          const spec = s as AstNode | undefined;
          return spec?.exportKind === "type";
        });
      out.push({ specifier, code: !allTypeSpecs });
    } else if (node.type === "ExportAllDeclaration") {
      const specifier = staticStringValue(node.source);
      if (specifier !== undefined) out.push({ specifier, code: node.exportKind !== "type" });
    } else if (node.type === "ImportExpression") {
      const specifier = staticStringValue(node.source);
      if (specifier !== undefined) out.push({ specifier, code: true });
    }
  });
  return out;
}

const declared = (manifest: Manifest): Set<string> =>
  new Set(SECTIONS.flatMap((s) => Object.keys((manifest[s] as Record<string, string> | undefined) ?? {})));

function cycleEdges(uses: readonly Use[]): Use[] {
  const out = new Map<string, Use[]>();
  for (const u of uses) out.set(u.from, [...(out.get(u.from) ?? []), u]);
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const component = new Map<string, number>();
  let next = 0;
  let components = 0;
  const visit = (v: string): void => {
    index.set(v, next);
    low.set(v, next);
    next += 1;
    stack.push(v);
    onStack.add(v);
    for (const { to } of out.get(v) ?? []) {
      if (!index.has(to)) {
        visit(to);
        low.set(v, Math.min(low.get(v) ?? 0, low.get(to) ?? 0));
      } else if (onStack.has(to)) low.set(v, Math.min(low.get(v) ?? 0, index.get(to) ?? 0));
    }
    if (low.get(v) === index.get(v)) {
      for (let w = stack.pop(); w !== undefined; w = stack.pop()) {
        onStack.delete(w);
        component.set(w, components);
        if (w === v) break;
      }
      components += 1;
    }
  };
  for (const v of out.keys()) if (!index.has(v)) visit(v);
  const size = new Map<number, number>();
  for (const c of component.values()) size.set(c, (size.get(c) ?? 0) + 1);
  return uses.filter((u) => component.get(u.from) === component.get(u.to) && (size.get(component.get(u.from) ?? -1) ?? 0) > 1);
}

/** List rule IDs known by `scripts/check-deps.ts` at `ref`. */
export function rulesAt(root: string, ref: string): string[] {
  try {
    const text = execFileSync("git", ["-C", root, "show", `${ref}:scripts/check-deps.ts`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return [...(text.match(/const RULES = \[([^\]]*)\]/)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? "");
  } catch {
    return [];
  }
}

/** Read `check-deps-exempt.json` at `ref`, or `undefined` when absent. */
export function listAt(root: string, ref: string): Exempt[] | undefined {
  try {
    return JSON.parse(
      execFileSync("git", ["-C", root, "show", `${ref}:${EXEMPT_FILE}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
    );
  } catch {
    return undefined;
  }
}

const RULES = ["undeclared", "unused", "cycle", "kind"] as const;

/** Validate package manifests, cycles, and five-kind import boundaries across `root`. */
export function check(root: string, before: readonly Exempt[] | undefined, write = false, known?: readonly string[]): string[] {
  const problems: string[] = [];
  const exempt = JSON.parse(readFileSync(join(root, EXEMPT_FILE), "utf8")) as Exempt[];
  const packages = CHECKED.flatMap((group) => packagesIn(root, group));
  const workspace = new Set([...packages, ...packagesIn(root, VENDOR)].map((p) => p.name));
  const versionOf = (name: string): string => {
    if (workspace.has(name)) return "*";
    for (const p of packages) {
      for (const s of SECTIONS) {
        const v = (p.manifest[s] as Record<string, string> | undefined)?.[name];
        if (v !== undefined) return v;
      }
    }
    return "*";
  };

  const found: { from: string; to: string; rule: string; says: string }[] = [];
  const uses: Use[] = [];
  for (const pkg of packages) {
    const has = declared(pkg.manifest);
    const missing = new Set<string>();
    const imported = new Set<string>();
    const mine = new Map<string, Use>();
    for (const path of sources(root, `${pkg.dir}/src`)) {
      for (const { specifier, code } of importsOf(readFileSync(join(root, path), "utf8"), path)) {
        const to = packageOf(specifier);
        if (to === undefined || to === pkg.name) continue;
        imported.add(to);
        if (!has.has(to)) missing.add(to);
        if (!workspace.has(to) || specifier.endsWith(".css")) continue;
        const use = mine.get(to) ?? { from: pkg.name, to, code: false };
        use.code ||= code;
        mine.set(to, use);
      }
    }
    uses.push(...mine.values());
    if (!pkg.dir.startsWith(`${VENDOR}/`) && kindOf(pkg.name) === undefined) {
      found.push({ from: pkg.name, to: "", rule: "kind", says: "is of no kind: name its kind in KINDS (scripts/check-deps.ts)" });
    }
    for (const section of ["dependencies", "peerDependencies"] as const) {
      const listed = (pkg.manifest[section] as Record<string, string> | undefined) ?? {};
      for (const to of Object.keys(listed)) {
        if (imported.has(to) || workspace.has(to)) continue;
        const kept = exempt.some((e) => e.from === pkg.name && e.to === to && e.rule === "unused");
        if (write && !kept) {
          delete listed[to];
          writeFileSync(join(root, pkg.dir, "package.json"), `${JSON.stringify(pkg.manifest, null, 2)}\n`);
        } else found.push({ from: pkg.name, to, rule: "unused", says: `lists ${to} in ${section}, which its code does not import` });
      }
    }
    if (missing.size > 0 && write) {
      const section = pkg.name.startsWith("@pol-market/") ? "devDependencies" : "dependencies";
      const deps = { ...((pkg.manifest[section] as Record<string, string> | undefined) ?? {}) };
      for (const to of missing) deps[to] = versionOf(to);
      pkg.manifest[section] = Object.fromEntries(Object.entries(deps).sort(([a], [b]) => (a < b ? -1 : 1)));
      writeFileSync(join(root, pkg.dir, "package.json"), `${JSON.stringify(pkg.manifest, null, 2)}\n`);
    } else {
      for (const to of missing)
        found.push({ from: pkg.name, to, rule: "undeclared", says: `imports ${to}, which its package.json does not list` });
    }
  }
  for (const u of uses) {
    const from = kindOf(u.from);
    const to = kindOf(u.to);
    if (from === undefined || to === undefined) continue;
    const why = kindBreak(from, to, u.code);
    if (why) found.push({ ...u, rule: "kind", says: `${why} (${u.to})` });
  }
  for (const u of cycleEdges(uses)) found.push({ ...u, rule: "cycle", says: `imports ${u.to}, which imports it back, directly or around` });

  const used = new Set<Exempt>();
  for (const f of found) {
    const entry = exempt.find((e) => e.from === f.from && e.to === f.to && e.rule === f.rule);
    if (entry) used.add(entry);
    else problems.push(`${f.from}: ${f.rule}: ${f.says}`);
  }
  for (const entry of exempt) {
    const name = `${entry.from} → ${entry.to} (${entry.rule})`;
    if (!(RULES as readonly string[]).includes(entry.rule)) problems.push(`${EXEMPT_FILE}: ${name} names no rule called ${entry.rule}`);
    else if (!used.has(entry)) problems.push(`${EXEMPT_FILE}: ${name} breaks it no more: take the entry out`);
    if (entry.why.trim() === "") problems.push(`${EXEMPT_FILE}: ${name} says no why`);
  }
  if (before) {
    for (const entry of exempt) {
      if (known !== undefined && !known.includes(entry.rule)) continue;
      if (!before.some((b) => b.from === entry.from && b.to === entry.to && b.rule === entry.rule)) {
        problems.push(`${EXEMPT_FILE}: ${entry.from} → ${entry.to} (${entry.rule}) is not in origin/main's list; the list only shrinks`);
      }
    }
  }
  return problems;
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  const problems = check(root, listAt(root, "origin/main"), process.argv.includes("--write"), rulesAt(root, "origin/main"));
  for (const problem of problems) {
    console.error(`BAD ${problem}`);
    const fix = fixForProblem(problem);
    if (fix) console.error(`    ${fix}`);
  }
  if (problems.length > 0) process.exit(1);
  console.log(
    `ok  each package lists what it imports, none imports another back, each imports what its kind may (${EXEMPT_FILE} lists what came before)`,
  );
}
