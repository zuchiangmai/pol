// How pol's packages depend on each other, where a script can hold it
// (AGENTS.md "约定": 依赖写全; dsh's verify-package-dependencies). The rules:
//
// - undeclared: a package's code imports a package that its package.json
//   does not list. `--write` lists it (a workspace package as "*", an npm
//   package at the version another manifest gives it): in dependencies, or
//   for a workshop app in devDependencies, as the page brings what an app's
//   package imports and the app's package carries none of it.
// - unused: a package lists an npm package in dependencies or
//   peerDependencies that its code does not import. `--write` takes it out.
//   (A workspace package listed and not imported is a row the package needs
//   up before its own, or one its config names: not counted.)
// - cycle: packages import each other, directly or around.
//
// The code is each package's src/, tests not counted; an import of types
// counts as much as one of code. What breaks a
// rule now is listed in check-deps-exempt.json: from, to, which rule, and
// why. That list only shrinks, as check-ui-exempt.json does: an entry that
// origin/main's list does not have fails, and so does an entry that breaks
// nothing any more (take it out). Run by `npm run verify`.
//
//   node scripts/check-deps.ts [--write]

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";

const EXEMPT_FILE = "scripts/check-deps-exempt.json";

/** One entry of the list: an import of `to` by `from` that breaks `rule` for now, and why. */
export interface Exempt {
  readonly from: string;
  readonly to: string;
  readonly rule: string;
  readonly why: string;
}

/** Where the workspace's packages are: those with code checked, and vendor/, whose packages are only imported. */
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

/** An import of one package by another: whether any of it is code (not only types). */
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

/** The package a module specifier names, or undefined for a relative path, a builtin, or a virtual module. */
export function packageOf(specifier: string): string | undefined {
  const bare = specifier.split("?")[0] ?? "";
  if (bare === "" || bare.startsWith(".") || bare.startsWith("/") || bare.startsWith("node:") || bare.includes(":")) return undefined;
  const parts = bare.split("/");
  const name = bare.startsWith("@") ? `${parts[0]}/${parts[1]}` : (parts[0] ?? "");
  return BUILTIN.has(name) ? undefined : name;
}

const STATIC = /(?:^|[\n;])\s*(import|export)\s+(type\s+)?([^;"'`]*?)\s*from\s*["']([^"']+)["']/g;
const BARE = /(?:^|[\n;])\s*import\s*["']([^"']+)["']/g;
const DYNAMIC = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

/** Each module a file imports, and whether the import brings code (an import of types only does not). */
export function importsOf(text: string): { specifier: string; code: boolean }[] {
  const out: { specifier: string; code: boolean }[] = [];
  for (const m of text.matchAll(STATIC)) {
    const [, , typeWord, clause = "", specifier = ""] = m;
    const named = clause.match(/^\{([\s\S]*)\}$/);
    const typesOnly =
      typeWord !== undefined ||
      (named !== null &&
        named[1]
          ?.split(",")
          .map((s) => s.trim())
          .filter((s) => s !== "")
          .every((s) => s.startsWith("type ")) === true &&
        (named[1] ?? "").trim() !== "");
    out.push({ specifier, code: !typesOnly });
  }
  for (const m of text.matchAll(BARE)) out.push({ specifier: m[1] ?? "", code: true });
  for (const m of text.matchAll(DYNAMIC)) out.push({ specifier: m[1] ?? "", code: true });
  return out;
}

const declared = (manifest: Manifest): Set<string> =>
  new Set(SECTIONS.flatMap((s) => Object.keys((manifest[s] as Record<string, string> | undefined) ?? {})));

/** Edges inside a strongly connected component of more than one package: those that close a cycle. */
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

/** The list as a branch's tree holds it; undefined when that tree has none. */
export function listAt(root: string, ref: string): Exempt[] | undefined {
  try {
    return JSON.parse(
      execFileSync("git", ["-C", root, "show", `${ref}:${EXEMPT_FILE}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
    );
  } catch {
    return undefined;
  }
}

const RULES = ["undeclared", "unused", "cycle"] as const;

/**
 * What breaks the rules in the repository at `root`, unlisted; and what is wrong with the list: an entry that breaks
 * nothing any more, one with no why, and one that `before` (origin/main's list) does not have. With `write`, an
 * undeclared import is listed in the package's manifest instead.
 */
export function check(root: string, before: readonly Exempt[] | undefined, write = false): string[] {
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
      for (const { specifier, code } of importsOf(readFileSync(join(root, path), "utf8"))) {
        const to = packageOf(specifier);
        if (to === undefined || to === pkg.name) continue;
        imported.add(to);
        if (!has.has(to)) missing.add(to);
        if (!workspace.has(to)) continue;
        const use = mine.get(to) ?? { from: pkg.name, to, code: false };
        use.code ||= code;
        mine.set(to, use);
      }
    }
    uses.push(...mine.values());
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
  // The list only shrinks (no list on main: this is the first).
  if (before) {
    for (const entry of exempt) {
      if (!before.some((b) => b.from === entry.from && b.to === entry.to && b.rule === entry.rule)) {
        problems.push(`${EXEMPT_FILE}: ${entry.from} → ${entry.to} (${entry.rule}) is not in origin/main's list; the list only shrinks`);
      }
    }
  }
  return problems;
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  const problems = check(root, listAt(root, "origin/main"), process.argv.includes("--write"));
  for (const problem of problems) console.error(`BAD ${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(
    `ok  each package lists what its code imports, and no two import each other (${EXEMPT_FILE} lists what came before the rules)`,
  );
}
