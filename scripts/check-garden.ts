import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, posix } from "node:path";
import { type AstNode, parseModule, patternBoundNames, staticStringValue, unwrapExpr, walkAst } from "./ast.ts";

const EXEMPT_FILE = "scripts/check-garden-exempt.json";
const GROUPS = ["apps", "packages", "packages/client", "market"] as const;
const SKIP = new Set(["node_modules", "dist", "l10n", "vendor", "fixtures", "vectors"]);
const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs"] as const;

/** Ratcheted legacy dead-code exemption in `check-garden-exempt.json`. */
export interface GardenExempt {
  readonly file: string;
  readonly rule: "orphan-file" | "unused-export";
  readonly symbols?: readonly string[];
}

interface PkgInfo {
  readonly name: string;
  readonly dir: string;
  readonly manifest: Record<string, unknown>;
  readonly entryFiles: Set<string>;
  readonly srcFiles: string[];
  readonly testFiles: string[];
}

function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}

function collectFiles(root: string, relDir: string, out: string[] = []): string[] {
  const full = join(root, relDir);
  if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) return out;
  for (const name of readdirSync(full)) {
    if (SKIP.has(name)) continue;
    const rel = `${relDir}/${name}`;
    const st = statSync(join(root, rel));
    if (st.isDirectory()) collectFiles(root, rel, out);
    else if (/\.(ts|tsx|js|jsx|mjs)$/.test(name) && !name.endsWith(".d.ts")) out.push(rel);
  }
  return out;
}

function extractExportTargets(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") {
    out.push(value);
  } else if (typeof value === "object" && value !== null) {
    for (const v of Object.values(value as Record<string, unknown>)) extractExportTargets(v, out);
  }
  return out;
}

function resolveRelativeFile(fromFile: string, specifier: string, allKnown: ReadonlySet<string>): string | undefined {
  const cleanSpec = specifier.split("?")[0]?.split("#")[0] ?? "";
  if (!cleanSpec.startsWith(".")) return undefined;
  const base = toPosix(posix.normalize(posix.join(posix.dirname(fromFile), cleanSpec)));
  if (allKnown.has(base)) return base;
  const stripped = base.replace(/\.(js|jsx|mjs|cjs)$/, "");
  if (stripped !== base) {
    for (const ext of EXTENSIONS) {
      if (allKnown.has(`${stripped}${ext}`)) return `${stripped}${ext}`;
    }
  }
  for (const ext of EXTENSIONS) {
    if (allKnown.has(`${base}${ext}`)) return `${base}${ext}`;
  }
  for (const ext of EXTENSIONS) {
    const idx = `${base}/index${ext}`;
    if (allKnown.has(idx)) return idx;
  }
  return undefined;
}

interface ModuleEdge {
  readonly specifier: string;
  readonly all: boolean;
  readonly names: ReadonlySet<string>;
}

function analyzeModule(
  text: string,
  path: string,
): {
  readonly declaredExports: string[];
  readonly edges: ModuleEdge[];
} {
  let ast: AstNode;
  try {
    ast = parseModule(text, path);
  } catch {
    return { declaredExports: [], edges: [] };
  }
  const declaredExports: string[] = [];
  const edgeMap = new Map<string, { all: boolean; names: Set<string> }>();
  const recordEdge = (specifier: string, all: boolean, names: readonly string[] = []): void => {
    let entry = edgeMap.get(specifier);
    if (!entry) {
      entry = { all: false, names: new Set() };
      edgeMap.set(specifier, entry);
    }
    if (all) entry.all = true;
    for (const n of names) entry.names.add(n);
  };

  const body = (ast.body as unknown[] | undefined) ?? [];
  for (const raw of body) {
    const stmt = raw as AstNode | undefined;
    if (!stmt) continue;
    if (stmt.type === "ImportDeclaration") {
      const spec = staticStringValue(stmt.source);
      if (spec === undefined) continue;
      const specs = (stmt.specifiers as unknown[] | undefined) ?? [];
      if (specs.length === 0) {
        recordEdge(spec, false);
        continue;
      }
      let namespace = false;
      const names: string[] = [];
      for (const s of specs) {
        const sp = s as AstNode | undefined;
        if (!sp) continue;
        if (sp.type === "ImportNamespaceSpecifier") namespace = true;
        else if (sp.type === "ImportDefaultSpecifier") names.push("default");
        else if (sp.type === "ImportSpecifier") {
          const imp = sp.imported as AstNode | undefined;
          const name =
            imp?.type === "Identifier" && typeof imp.name === "string" ? imp.name : typeof imp?.value === "string" ? imp.value : undefined;
          if (name) names.push(name);
        }
      }
      recordEdge(spec, namespace, names);
    } else if (stmt.type === "ExportDefaultDeclaration") {
      declaredExports.push("default");
    } else if (stmt.type === "ExportAllDeclaration") {
      const spec = staticStringValue(stmt.source);
      if (spec !== undefined) recordEdge(spec, true);
      const exported = stmt.exported as AstNode | undefined;
      if (exported?.type === "Identifier" && typeof exported.name === "string") declaredExports.push(exported.name);
      else if (exported && typeof exported.value === "string") declaredExports.push(exported.value);
    } else if (stmt.type === "ExportNamedDeclaration") {
      const srcSpec = stmt.source ? staticStringValue(stmt.source) : undefined;
      const decl = stmt.declaration as AstNode | undefined;
      if (decl) {
        if (
          (decl.type === "FunctionDeclaration" ||
            decl.type === "ClassDeclaration" ||
            decl.type === "TSInterfaceDeclaration" ||
            decl.type === "TSTypeAliasDeclaration" ||
            decl.type === "TSEnumDeclaration") &&
          decl.id
        ) {
          const id = decl.id as AstNode;
          if (typeof id.name === "string") declaredExports.push(id.name);
        } else if (decl.type === "VariableDeclaration") {
          const decls = (decl.declarations as unknown[] | undefined) ?? [];
          for (const d of decls) {
            const declarator = d as AstNode | undefined;
            if (declarator) patternBoundNames(declarator.id, declaredExports);
          }
        }
      }
      const specs = (stmt.specifiers as unknown[] | undefined) ?? [];
      const importedFromReexport: string[] = [];
      for (const s of specs) {
        const sp = s as AstNode | undefined;
        if (!sp) continue;
        const exported = sp.exported as AstNode | undefined;
        const expName =
          exported?.type === "Identifier" && typeof exported.name === "string"
            ? exported.name
            : typeof exported?.value === "string"
              ? exported.value
              : undefined;
        if (expName) declaredExports.push(expName);
        if (srcSpec !== undefined) {
          const local = sp.local as AstNode | undefined;
          const locName =
            local?.type === "Identifier" && typeof local.name === "string"
              ? local.name
              : typeof local?.value === "string"
                ? local.value
                : undefined;
          if (locName) importedFromReexport.push(locName);
        }
      }
      if (srcSpec !== undefined) recordEdge(srcSpec, false, importedFromReexport);
    }
  }

  walkAst(ast, (node) => {
    if (node.type === "ImportExpression") {
      const spec = staticStringValue(node.source);
      if (spec !== undefined) recordEdge(spec, true);
    } else if (node.type === "NewExpression") {
      const callee = unwrapExpr(node.callee);
      if (callee?.type === "Identifier" && callee.name === "URL") {
        const first = staticStringValue((node.arguments as unknown[] | undefined)?.[0]);
        if (first?.startsWith(".")) recordEdge(first, true);
      }
    }
  });

  const edges: ModuleEdge[] = [...edgeMap.entries()].map(([specifier, v]) => ({
    specifier,
    all: v.all,
    names: v.names,
  }));
  return { declaredExports: [...new Set(declaredExports)], edges };
}

function discoverPackages(root: string): { pkgs: PkgInfo[]; brokenExports: string[] } {
  const pkgs: PkgInfo[] = [];
  const brokenExports: string[] = [];
  for (const group of GROUPS) {
    const gPath = join(root, group);
    if (!statSync(gPath, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const sub of readdirSync(gPath)) {
      const dir = `${group}/${sub}`;
      const pkgJsonPath = join(root, dir, "package.json");
      if (!statSync(pkgJsonPath, { throwIfNoEntry: false })?.isFile()) continue;
      const manifest = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as Record<string, unknown>;
      const name = typeof manifest.name === "string" ? manifest.name : dir;
      const srcFiles = collectFiles(root, `${dir}/src`);
      const testFiles = collectFiles(root, `${dir}/test`);
      const entryFiles = new Set<string>();
      const rawTargets = [
        ...extractExportTargets(manifest.exports),
        ...extractExportTargets(manifest.main),
        ...extractExportTargets(manifest.bin),
      ];
      for (const relTarget of rawTargets) {
        if (!relTarget.startsWith("./")) continue;
        if (relTarget.includes("*")) {
          const patternRel = toPosix(normalize(`${dir}/${relTarget.slice(2)}`));
          const prefixDir = posix.dirname(patternRel);
          const escaped = patternRel.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]+");
          const re = new RegExp(`^${escaped}$`);
          const candidates = statSync(join(root, prefixDir), { throwIfNoEntry: false })?.isDirectory()
            ? readdirSync(join(root, prefixDir)).map((n) => `${prefixDir}/${n}`)
            : [];
          const matched = candidates.filter((c) => re.test(c) && statSync(join(root, c), { throwIfNoEntry: false })?.isFile());
          if (matched.length === 0) {
            brokenExports.push(
              `${dir}/package.json: broken-export: pattern "${relTarget}" matches no files on disk — Fix: update or remove "${relTarget}" in ${dir}/package.json`,
            );
          } else {
            for (const m of matched) {
              if (/\.(ts|tsx|js|jsx|mjs)$/.test(m)) entryFiles.add(m);
            }
          }
          continue;
        }
        const resolved = toPosix(normalize(`${dir}/${relTarget.slice(2)}`));
        if (!statSync(join(root, resolved), { throwIfNoEntry: false })?.isFile()) {
          brokenExports.push(
            `${dir}/package.json: broken-export: "${relTarget}" does not exist on disk — Fix: update or remove "${relTarget}" in ${dir}/package.json`,
          );
        } else if (/\.(ts|tsx|js|jsx|mjs)$/.test(resolved)) {
          entryFiles.add(resolved);
        }
      }
      if (dir === "apps/web") {
        for (const webEntry of ["apps/web/src/main.ts", "apps/web/src/config.ts"]) {
          if (statSync(join(root, webEntry), { throwIfNoEntry: false })?.isFile()) entryFiles.add(webEntry);
        }
      }
      if (dir === "apps/cli") {
        if (statSync(join(root, "apps/cli/src/main.ts"), { throwIfNoEntry: false })?.isFile()) {
          entryFiles.add("apps/cli/src/main.ts");
        }
      }
      if (entryFiles.size === 0) {
        for (const fallback of [`${dir}/src/index.ts`, `${dir}/src/index.tsx`, `${dir}/src/main.ts`]) {
          if (statSync(join(root, fallback), { throwIfNoEntry: false })?.isFile()) entryFiles.add(fallback);
        }
      }
      pkgs.push({ name, dir, manifest, entryFiles, srcFiles, testFiles });
    }
  }
  return { pkgs, brokenExports };
}

function scanFindings(root: string): {
  readonly brokenExports: string[];
  readonly orphanFiles: string[];
  readonly unusedByFile: Map<string, string[]>;
} {
  const { pkgs, brokenExports } = discoverPackages(root);
  const scriptFiles = [
    ...collectFiles(root, "scripts"),
    ...GROUPS.flatMap((g) => {
      const gDir = join(root, g);
      if (!statSync(gDir, { throwIfNoEntry: false })?.isDirectory()) return [];
      return readdirSync(gDir)
        .map((sub) => `${g}/${sub}/vite.config.ts`)
        .filter((rel) => statSync(join(root, rel), { throwIfNoEntry: false })?.isFile());
    }),
  ];

  const allSrcFiles = new Set<string>(pkgs.flatMap((p) => p.srcFiles));
  const allTestAndScriptFiles = [...pkgs.flatMap((p) => p.testFiles), ...scriptFiles];
  const allKnownFiles = new Set<string>([...allSrcFiles, ...allTestAndScriptFiles]);
  const allEntryFiles = new Set<string>(pkgs.flatMap((p) => [...p.entryFiles]));

  const analyzed = new Map<string, ReturnType<typeof analyzeModule>>();
  for (const file of allKnownFiles) {
    analyzed.set(file, analyzeModule(readFileSync(join(root, file), "utf8"), file));
  }

  const adj = new Map<string, Set<string>>();
  const usedSymbols = new Map<string, Set<string>>();
  const usedAll = new Set<string>();

  for (const [fromFile, info] of analyzed) {
    for (const edge of info.edges) {
      const target = resolveRelativeFile(fromFile, edge.specifier, allKnownFiles);
      if (!target) continue;
      let outSet = adj.get(fromFile);
      if (!outSet) {
        outSet = new Set();
        adj.set(fromFile, outSet);
      }
      outSet.add(target);
      if (edge.all) {
        usedAll.add(target);
      } else {
        let symSet = usedSymbols.get(target);
        if (!symSet) {
          symSet = new Set();
          usedSymbols.set(target, symSet);
        }
        for (const n of edge.names) symSet.add(n);
      }
    }
  }

  const reachable = new Set<string>();
  const queue: string[] = [...allEntryFiles, ...allTestAndScriptFiles];
  for (const seed of queue) reachable.add(seed);
  while (queue.length > 0) {
    const cur = queue.pop();
    if (!cur) continue;
    for (const next of adj.get(cur) ?? []) {
      if (!reachable.has(next)) {
        reachable.add(next);
        queue.push(next);
      }
    }
  }

  const orphanFiles = [...allSrcFiles].filter((f) => !reachable.has(f)).sort();
  const unusedByFile = new Map<string, string[]>();
  for (const file of [...allSrcFiles].sort()) {
    if (allEntryFiles.has(file) || orphanFiles.includes(file) || usedAll.has(file)) continue;
    const info = analyzed.get(file);
    if (!info || info.declaredExports.length === 0) continue;
    const imported = usedSymbols.get(file) ?? new Set<string>();
    const dead = info.declaredExports.filter((sym) => !imported.has(sym)).sort();
    if (dead.length > 0) unusedByFile.set(file, dead);
  }

  return { brokenExports, orphanFiles, unusedByFile };
}

/** Read `check-garden-exempt.json` at `ref`, or `undefined` when absent. */
export function listAt(root: string, ref: string): GardenExempt[] | undefined {
  try {
    return JSON.parse(
      execFileSync("git", ["-C", root, "show", `${ref}:${EXEMPT_FILE}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
    ) as GardenExempt[];
  } catch {
    return undefined;
  }
}

/** Build a fresh garden baseline from current orphan files and unused internal exports. */
export function scanBaseline(root: string): GardenExempt[] {
  const { orphanFiles, unusedByFile } = scanFindings(root);
  const out: GardenExempt[] = [];
  for (const file of orphanFiles) out.push({ file, rule: "orphan-file" });
  for (const [file, symbols] of unusedByFile) out.push({ file, rule: "unused-export", symbols });
  return out.sort((a, b) => (a.rule !== b.rule ? (a.rule < b.rule ? -1 : 1) : a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/** Check `root` for broken package exports, orphaned `src/` files, and dead internal exports. */
export function check(root: string, before: readonly GardenExempt[] | undefined): string[] {
  const problems: string[] = [];
  const exempt = JSON.parse(readFileSync(join(root, EXEMPT_FILE), "utf8")) as GardenExempt[];
  const exemptOrphans = new Set<string>();
  const exemptSymbols = new Map<string, Set<string>>();

  for (const entry of exempt) {
    if (entry.rule === "orphan-file") {
      if (exemptOrphans.has(entry.file)) problems.push(`${EXEMPT_FILE}: duplicate orphan-file entry ${entry.file}`);
      exemptOrphans.add(entry.file);
    } else if (entry.rule === "unused-export") {
      if (exemptSymbols.has(entry.file)) problems.push(`${EXEMPT_FILE}: duplicate unused-export entry ${entry.file}`);
      exemptSymbols.set(entry.file, new Set(entry.symbols ?? []));
    }
  }

  const { brokenExports, orphanFiles, unusedByFile } = scanFindings(root);
  problems.push(...brokenExports);

  for (const file of orphanFiles) {
    if (!exemptOrphans.has(file)) {
      problems.push(
        `${file}: orphan-file: unreferenced source module not reachable from package exports, tests, or scripts — Fix: delete ${file} or wire it into the package entry`,
      );
    }
  }

  for (const [file, dead] of unusedByFile) {
    const allowed = exemptSymbols.get(file);
    const newlyDead = allowed ? dead.filter((s) => !allowed.has(s)) : dead;
    if (newlyDead.length > 0) {
      problems.push(
        `${file}: unused-export: internal export(s) [${newlyDead.join(", ")}] are imported nowhere — Fix: drop 'export' or delete the dead declaration(s) to keep the codebase garden clean`,
      );
    }
  }

  if (before) {
    const beforeOrphans = new Set(before.filter((e) => e.rule === "orphan-file").map((e) => e.file));
    const beforeSymbols = new Map(before.filter((e) => e.rule === "unused-export").map((e) => [e.file, new Set(e.symbols ?? [])]));
    for (const file of exemptOrphans) {
      if (!beforeOrphans.has(file)) {
        problems.push(`${EXEMPT_FILE}: orphan-file ${file} is not in origin/main's list; the garden ratchet only shrinks`);
      }
    }
    for (const [file, syms] of exemptSymbols) {
      const prev = beforeSymbols.get(file);
      if (!prev) {
        problems.push(`${EXEMPT_FILE}: unused-export ${file} is not in origin/main's list; the garden ratchet only shrinks`);
        continue;
      }
      const added = [...syms].filter((s) => !prev.has(s));
      if (added.length > 0) {
        problems.push(
          `${EXEMPT_FILE}: unused-export ${file} added [${added.join(", ")}] beyond origin/main; the garden ratchet only shrinks`,
        );
      }
    }
  }

  return problems;
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  if (process.argv.includes("--baseline") || process.argv.includes("--tighten")) {
    const list = scanBaseline(root);
    mkdirSync(dirname(join(root, EXEMPT_FILE)), { recursive: true });
    writeFileSync(join(root, EXEMPT_FILE), `${JSON.stringify(list, null, 2)}\n`);
    const orphans = list.filter((e) => e.rule === "orphan-file").length;
    const exportsCount = list.filter((e) => e.rule === "unused-export").reduce((s, e) => s + (e.symbols?.length ?? 0), 0);
    console.log(`wrote ${EXEMPT_FILE}: ${orphans} orphan-file, ${exportsCount} unused-export across ${list.length} entries`);
    process.exit(0);
  }
  const problems = check(root, listAt(root, "origin/main"));
  for (const p of problems) console.error(`BAD ${p}`);
  if (problems.length > 0) process.exit(1);
  console.log(`ok  codebase garden is pruned (${EXEMPT_FILE} ratchets legacy dead code downward)`);
}
