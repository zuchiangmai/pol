import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, normalize, posix } from "node:path";
import { type AstNode, collectImportedBindings, lineColOf, parseModule, patternBoundNames, staticStringValue, walkAst } from "./ast.ts";
import { kindOf } from "./check-deps.ts";

const EXEMPT_FILE = "scripts/check-comments-exempt.json";
const GROUPS = ["apps", "packages", "packages/client", "market"] as const;
const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs"] as const;
const PLUGIN_WIRING = new Set(["name", "inject", "grants", "Config", "apply"]);

export interface CommentExempt {
  readonly file: string;
  readonly max: number;
}

export interface DisallowedComment {
  readonly line: number;
  readonly col: number;
  readonly preview: string;
}

const LINE_DIRECTIVES = [
  "@ts-expect-error",
  "@ts-ignore",
  "@ts-nocheck",
  "@ts-check",
  "@vitest-environment",
  "biome-ignore",
  "vite-ignore",
  "/ <reference ",
  "/ <amd-",
  "The words of `t`: ",
];

const BLOCK_DIRECTIVES = ["biome-ignore", "@vite-ignore", "@__PURE__", "#__PURE__", "@__NO_SIDE_EFFECTS__", "#__NO_SIDE_EFFECTS__"];

const EXPORTED_MEMBER_TYPES = new Set([
  "TSPropertySignature",
  "TSMethodSignature",
  "TSCallSignatureDeclaration",
  "TSConstructSignatureDeclaration",
  "TSIndexSignature",
  "TSEnumMember",
]);

function declarationBoundNames(decl: AstNode, out: string[] = []): string[] {
  const id = decl.id as AstNode | undefined;
  if (id && typeof id.name === "string") {
    out.push(id.name);
    return out;
  }
  if (decl.type === "VariableDeclaration") {
    const decls = (decl.declarations as unknown[] | undefined) ?? [];
    for (const d of decls) {
      const declarator = d as AstNode | undefined;
      if (declarator) patternBoundNames(declarator.id, out);
    }
  }
  return out;
}

function isTypeDeclaration(stmt: AstNode, decl: AstNode): boolean {
  return stmt.exportKind === "type" || decl.type === "TSInterfaceDeclaration" || decl.type === "TSTypeAliasDeclaration";
}

function markExportedTypeContainer(decl: AstNode | undefined, docTargets: Set<number>): void {
  if (!decl) return;
  if (decl.type === "ClassDeclaration") {
    const classBody = decl.body as AstNode | undefined;
    const elements = (classBody?.body as unknown[] | undefined) ?? [];
    for (const raw of elements) {
      const member = raw as AstNode | undefined;
      if (!member) continue;
      if (member.type === "TSIndexSignature") {
        docTargets.add(member.start);
        continue;
      }
      if (member.type === "PropertyDefinition" || member.type === "MethodDefinition") {
        const key = member.key as AstNode | undefined;
        if (member.accessibility !== "private" && key?.type !== "PrivateIdentifier") {
          docTargets.add(member.start);
          const decs = (member.decorators as AstNode[] | undefined) ?? [];
          if (decs[0]) docTargets.add(decs[0].start);
        }
      }
    }
    return;
  }
  if (decl.type === "TSInterfaceDeclaration" || decl.type === "TSTypeAliasDeclaration" || decl.type === "TSEnumDeclaration") {
    walkAst(decl, (inner) => {
      if (EXPORTED_MEMBER_TYPES.has(inner.type)) docTargets.add(inner.start);
    });
  }
}

function collectAstSpans(
  ast: AstNode,
  publicSymbols?: ReadonlySet<string>,
): {
  readonly nonCode: readonly (readonly [number, number])[];
  readonly docTargets: ReadonlySet<number>;
} {
  const nonCode: [number, number][] = [];
  const docTargets = new Set<number>();
  const body = (ast.body as unknown[] | undefined) ?? [];

  const localExportAliases = new Map<string, Set<string>>();
  for (const raw of body) {
    const stmt = raw as AstNode | undefined;
    if (stmt?.type !== "ExportNamedDeclaration" || stmt.source) continue;
    const specs = (stmt.specifiers as unknown[] | undefined) ?? [];
    for (const spRaw of specs) {
      const sp = spRaw as AstNode | undefined;
      if (!sp) continue;
      const locNode = sp.local as AstNode | undefined;
      const expNode = sp.exported as AstNode | undefined;
      const loc = locNode?.type === "Identifier" && typeof locNode.name === "string" ? locNode.name : undefined;
      const exp =
        expNode?.type === "Identifier" && typeof expNode.name === "string"
          ? expNode.name
          : typeof expNode?.value === "string"
            ? expNode.value
            : undefined;
      if (!loc || !exp) continue;
      let aliases = localExportAliases.get(loc);
      if (!aliases) {
        aliases = new Set();
        localExportAliases.set(loc, aliases);
      }
      aliases.add(exp);
    }
  }

  const isAllowedSymbol = (name: string): boolean => (publicSymbols === undefined ? true : publicSymbols.has(name));

  for (const raw of body) {
    const stmt = raw as AstNode | undefined;
    if (!stmt) continue;
    if (stmt.type === "ExportDefaultDeclaration") {
      if (!isAllowedSymbol("default")) continue;
      docTargets.add(stmt.start);
      const decl = stmt.declaration as AstNode | undefined;
      if (decl) {
        docTargets.add(decl.start);
        const decs = (decl.decorators as AstNode[] | undefined) ?? [];
        if (decs[0]) docTargets.add(decs[0].start);
        markExportedTypeContainer(decl, docTargets);
      }
      continue;
    }
    if (stmt.type === "ExportNamedDeclaration") {
      const decl = stmt.declaration as AstNode | undefined;
      if (!decl) continue;
      const names = declarationBoundNames(decl);
      if (!names.some((n) => isAllowedSymbol(n))) continue;
      docTargets.add(stmt.start);
      docTargets.add(decl.start);
      const decs = (decl.decorators as AstNode[] | undefined) ?? [];
      if (decs[0]) docTargets.add(decs[0].start);
      markExportedTypeContainer(decl, docTargets);
      continue;
    }
    const localNames = declarationBoundNames(stmt);
    if (localNames.length > 0 && localNames.some((n) => [...(localExportAliases.get(n) ?? [])].some((exp) => isAllowedSymbol(exp)))) {
      docTargets.add(stmt.start);
      const decs = (stmt.decorators as AstNode[] | undefined) ?? [];
      if (decs[0]) docTargets.add(decs[0].start);
      markExportedTypeContainer(stmt, docTargets);
    }
  }

  walkAst(ast, (node) => {
    if (node.type === "Literal" || node.type === "TemplateElement" || node.type === "JSXText") {
      if (node.end > node.start) nonCode.push([node.start, node.end]);
    }
  });

  nonCode.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return { nonCode, docTargets };
}

function insideSpans(pos: number, spans: readonly (readonly [number, number])[]): number {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const span = spans[mid];
    if (!span) break;
    if (pos < span[0]) hi = mid - 1;
    else if (pos >= span[1]) lo = mid + 1;
    else return span[1];
  }
  return -1;
}

function isAllowedLineDirective(body: string): boolean {
  const trimmed = body.trimStart();
  return LINE_DIRECTIVES.some((prefix) => trimmed.startsWith(prefix));
}

function isAllowedBlockDirective(body: string): boolean {
  const trimmed = body.trim();
  return BLOCK_DIRECTIVES.some((prefix) => trimmed.startsWith(prefix));
}

function advanceWhitespace(text: string, from: number): number {
  let i = from;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code === 32 || code === 9 || code === 10 || code === 13 || code === 0xfeff) i += 1;
    else break;
  }
  return i;
}

function summarizeComment(raw: string): string {
  const oneLine = raw.replace(/\s+/g, " ").trim();
  return oneLine.length <= 56 ? oneLine : `${oneLine.slice(0, 53)}...`;
}

export function findDisallowedComments(text: string, path?: string, publicSymbols?: ReadonlySet<string>): DisallowedComment[] {
  let ast: AstNode;
  try {
    ast = parseModule(text, path);
  } catch {
    return [];
  }
  const { nonCode, docTargets } = collectAstSpans(ast, publicSymbols);
  const rawComments: {
    kind: "line" | "block";
    start: number;
    end: number;
    raw: string;
    body: string;
  }[] = [];

  let i = text.startsWith("#!") ? text.indexOf("\n") + 1 || text.length : 0;
  while (i < text.length) {
    const skipTo = insideSpans(i, nonCode);
    if (skipTo > i) {
      i = skipTo;
      continue;
    }
    const c0 = text.charCodeAt(i);
    const c1 = text.charCodeAt(i + 1);
    if (c0 === 47 && c1 === 47) {
      const start = i;
      i += 2;
      while (i < text.length && text.charCodeAt(i) !== 10) i += 1;
      rawComments.push({
        kind: "line",
        start,
        end: i,
        raw: text.slice(start, i),
        body: text.slice(start + 2, i),
      });
      continue;
    }
    if (c0 === 47 && c1 === 42) {
      const start = i;
      i += 2;
      while (i < text.length && !(text.charCodeAt(i) === 42 && text.charCodeAt(i + 1) === 47)) i += 1;
      const end = Math.min(text.length, i + 2);
      rawComments.push({
        kind: "block",
        start,
        end,
        raw: text.slice(start, end),
        body: text.slice(start + 2, i),
      });
      i = end;
      continue;
    }
    i += 1;
  }

  const allowedJsDocIndices = new Set<number>();
  for (let idx = rawComments.length - 1; idx >= 0; idx--) {
    const c = rawComments[idx];
    if (c?.kind !== "block") continue;
    if (!c.raw.startsWith("/**") || c.raw.startsWith("/***")) continue;
    const nextTokenPos = advanceWhitespace(text, c.end);
    if (docTargets.has(nextTokenPos)) {
      allowedJsDocIndices.add(idx);
      continue;
    }
    const nextComment = rawComments[idx + 1];
    if (nextComment && nextComment.start === nextTokenPos && allowedJsDocIndices.has(idx + 1)) {
      allowedJsDocIndices.add(idx);
    }
  }

  const violations: DisallowedComment[] = [];
  for (let idx = 0; idx < rawComments.length; idx++) {
    const c = rawComments[idx];
    if (!c) continue;
    if (c.kind === "line" && isAllowedLineDirective(c.body)) continue;
    if (c.kind === "block" && (isAllowedBlockDirective(c.body) || allowedJsDocIndices.has(idx))) continue;
    const { line, col } = lineColOf(text, c.start);
    violations.push({ line, col, preview: summarizeComment(c.raw) });
  }
  return violations;
}

export function findDisallowedCssComments(text: string): DisallowedComment[] {
  const violations: DisallowedComment[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text.charCodeAt(i);
    if (ch === 34 || ch === 39) {
      const quote = ch;
      i += 1;
      while (i < text.length) {
        const cur = text.charCodeAt(i);
        if (cur === 92) {
          i += 2;
          continue;
        }
        i += 1;
        if (cur === quote) break;
      }
      continue;
    }
    if (ch === 47 && text.charCodeAt(i + 1) === 42) {
      const start = i;
      i += 2;
      while (i < text.length && !(text.charCodeAt(i) === 42 && text.charCodeAt(i + 1) === 47)) i += 1;
      const end = Math.min(text.length, i + 2);
      const body = text.slice(start + 2, i);
      if (!body.trim().startsWith("biome-ignore")) {
        const { line, col } = lineColOf(text, start);
        violations.push({
          line,
          col,
          preview: summarizeComment(text.slice(start, end)),
        });
      }
      i = end;
      continue;
    }
    i += 1;
  }
  return violations;
}

const SKIP = new Set(["node_modules", "dist", "l10n", "vendor", "fixtures", "vectors"]);

function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}

function collectDirFiles(root: string, relDir: string, out: string[]): void {
  const full = join(root, relDir);
  if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const name of readdirSync(full)) {
    if (SKIP.has(name)) continue;
    const rel = `${relDir}/${name}`;
    const st = statSync(join(root, rel));
    if (st.isDirectory()) collectDirFiles(root, rel, out);
    else if (/\.(ts|tsx|js|jsx|mjs)$/.test(name) && !name.endsWith(".d.ts")) out.push(rel);
  }
}

function collectCssDirFiles(root: string, relDir: string, out: string[]): void {
  const full = join(root, relDir);
  if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const name of readdirSync(full)) {
    if (SKIP.has(name)) continue;
    const rel = `${relDir}/${name}`;
    const st = statSync(join(root, rel));
    if (st.isDirectory()) collectCssDirFiles(root, rel, out);
    else if (name.endsWith(".css")) out.push(rel);
  }
}

function allCheckedCssFiles(root: string): string[] {
  if (statSync(join(root, ".git"), { throwIfNoEntry: false }) !== undefined) {
    try {
      const listed = execFileSync("git", ["-C", root, "ls-files", "--", "*.css"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).split("\n");
      return listed
        .filter((rel) => /^(?:apps|packages|market)\//.test(rel) && statSync(join(root, rel), { throwIfNoEntry: false })?.isFile() === true)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    } catch {
      return [];
    }
  }
  const out: string[] = [];
  for (const group of GROUPS) {
    const gPath = join(root, group);
    if (!statSync(gPath, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const pkg of readdirSync(gPath)) {
      if (pkg === "client" && group === "packages") continue;
      collectCssDirFiles(root, `${group}/${pkg}`, out);
    }
  }
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function allCheckedFiles(root: string): string[] {
  const out: string[] = [];
  for (const group of GROUPS) {
    const gPath = join(root, group);
    if (!statSync(gPath, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const pkg of readdirSync(gPath)) {
      if (pkg === "client" && group === "packages") continue;
      collectDirFiles(root, `${group}/${pkg}/src`, out);
      collectDirFiles(root, `${group}/${pkg}/test`, out);
      for (const cfg of ["vite.config.ts", "vitest.config.ts"]) {
        const cfgRel = `${group}/${pkg}/${cfg}`;
        if (statSync(join(root, cfgRel), { throwIfNoEntry: false })?.isFile()) out.push(cfgRel);
      }
    }
  }
  collectDirFiles(root, "scripts", out);
  for (const rootCfg of ["vitest.config.ts", "vite.config.ts"]) {
    if (statSync(join(root, rootCfg), { throwIfNoEntry: false })?.isFile()) out.push(rootCfg);
  }
  return [...new Set(out)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function extractExportTargets(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (typeof value === "object" && value !== null) {
    for (const v of Object.values(value as Record<string, unknown>)) extractExportTargets(v, out);
  }
  return out;
}

function resolveRelativeFile(fromFile: string, specifier: string, known: ReadonlySet<string>): string | undefined {
  const clean = specifier.split("?")[0]?.split("#")[0] ?? "";
  if (!clean.startsWith(".")) return undefined;
  const base = toPosix(posix.normalize(posix.join(posix.dirname(fromFile), clean)));
  if (known.has(base)) return base;
  const stripped = base.replace(/\.(js|jsx|mjs|cjs)$/, "");
  if (stripped !== base) {
    for (const ext of EXTENSIONS) if (known.has(`${stripped}${ext}`)) return `${stripped}${ext}`;
  }
  for (const ext of EXTENSIONS) if (known.has(`${base}${ext}`)) return `${base}${ext}`;
  for (const ext of EXTENSIONS) if (known.has(`${base}/index${ext}`)) return `${base}/index${ext}`;
  return undefined;
}

interface ModuleAnalysis {
  readonly decls: readonly {
    readonly exportedName: string;
    readonly isType: boolean;
  }[];
  readonly reExports: readonly {
    readonly source: string;
    readonly all: boolean;
    readonly namespaceExport?: string;
    readonly mappings: readonly {
      readonly local: string;
      readonly exported: string;
      readonly isType: boolean;
    }[];
  }[];
  readonly externalImports: readonly {
    readonly specifier: string;
    readonly names: readonly string[];
    readonly all: boolean;
  }[];
}

function analyzeModuleSurface(text: string, path: string): ModuleAnalysis {
  let ast: AstNode;
  try {
    ast = parseModule(text, path);
  } catch {
    return { decls: [], reExports: [], externalImports: [] };
  }
  const imports = collectImportedBindings(ast);
  const body = (ast.body as unknown[] | undefined) ?? [];
  const topLevelKinds = new Map<string, boolean>();
  for (const raw of body) {
    const stmt = raw as AstNode | undefined;
    if (!stmt || stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportDefaultDeclaration") continue;
    const isType = stmt.type === "TSInterfaceDeclaration" || stmt.type === "TSTypeAliasDeclaration";
    for (const name of declarationBoundNames(stmt)) topLevelKinds.set(name, isType);
  }

  const decls: { exportedName: string; isType: boolean }[] = [];
  const reExportGroups = new Map<string, { local: string; exported: string; isType: boolean }[]>();
  const reExports: {
    source: string;
    all: boolean;
    namespaceExport?: string;
    mappings: { local: string; exported: string; isType: boolean }[];
  }[] = [];
  const extImportMap = new Map<string, { names: Set<string>; all: boolean }>();
  const noteExternal = (spec: string, all: boolean, names: readonly string[]): void => {
    if (spec.startsWith(".")) return;
    let entry = extImportMap.get(spec);
    if (!entry) {
      entry = { names: new Set(), all: false };
      extImportMap.set(spec, entry);
    }
    if (all) entry.all = true;
    for (const n of names) entry.names.add(n);
  };

  for (const raw of body) {
    const stmt = raw as AstNode | undefined;
    if (!stmt) continue;
    if (stmt.type === "ImportDeclaration") {
      const spec = staticStringValue(stmt.source);
      if (!spec || spec.startsWith(".")) continue;
      const specs = (stmt.specifiers as unknown[] | undefined) ?? [];
      let ns = false;
      const names: string[] = [];
      for (const sRaw of specs) {
        const s = sRaw as AstNode | undefined;
        if (!s) continue;
        if (s.type === "ImportNamespaceSpecifier") ns = true;
        else if (s.type === "ImportDefaultSpecifier") names.push("default");
        else if (s.type === "ImportSpecifier") {
          const imp = s.imported as AstNode | undefined;
          const n =
            imp?.type === "Identifier" && typeof imp.name === "string" ? imp.name : typeof imp?.value === "string" ? imp.value : undefined;
          if (n) names.push(n);
        }
      }
      noteExternal(spec, ns, names);
      continue;
    }
    if (stmt.type === "ExportDefaultDeclaration") {
      decls.push({ exportedName: "default", isType: false });
      continue;
    }
    if (stmt.type === "ExportAllDeclaration") {
      const src = staticStringValue(stmt.source);
      if (!src) continue;
      if (!src.startsWith(".")) {
        noteExternal(src, true, []);
        continue;
      }
      const expNode = stmt.exported as AstNode | undefined;
      const nsName =
        expNode?.type === "Identifier" && typeof expNode.name === "string"
          ? expNode.name
          : typeof expNode?.value === "string"
            ? expNode.value
            : undefined;
      if (nsName)
        decls.push({
          exportedName: nsName,
          isType: stmt.exportKind === "type",
        });
      reExports.push({
        source: src,
        all: true,
        ...(nsName ? { namespaceExport: nsName } : {}),
        mappings: [],
      });
      continue;
    }
    if (stmt.type !== "ExportNamedDeclaration") continue;
    const src = stmt.source ? staticStringValue(stmt.source) : undefined;
    const stmtIsType = stmt.exportKind === "type";
    const decl = stmt.declaration as AstNode | undefined;
    if (decl) {
      const isType = isTypeDeclaration(stmt, decl);
      for (const name of declarationBoundNames(decl)) decls.push({ exportedName: name, isType });
    }
    const specs = (stmt.specifiers as unknown[] | undefined) ?? [];
    if (src && !src.startsWith(".")) {
      const names: string[] = [];
      for (const spRaw of specs) {
        const sp = spRaw as AstNode | undefined;
        const locNode = sp?.local as AstNode | undefined;
        const loc =
          locNode?.type === "Identifier" && typeof locNode.name === "string"
            ? locNode.name
            : typeof locNode?.value === "string"
              ? locNode.value
              : undefined;
        if (loc) names.push(loc);
      }
      noteExternal(src, false, names);
      continue;
    }
    for (const spRaw of specs) {
      const sp = spRaw as AstNode | undefined;
      if (!sp) continue;
      const locNode = sp.local as AstNode | undefined;
      const expNode = sp.exported as AstNode | undefined;
      const loc =
        locNode?.type === "Identifier" && typeof locNode.name === "string"
          ? locNode.name
          : typeof locNode?.value === "string"
            ? locNode.value
            : undefined;
      const exp =
        expNode?.type === "Identifier" && typeof expNode.name === "string"
          ? expNode.name
          : typeof expNode?.value === "string"
            ? expNode.value
            : undefined;
      if (!loc || !exp) continue;
      const specIsType = stmtIsType || sp.exportKind === "type";
      if (src) {
        let list = reExportGroups.get(src);
        if (!list) {
          list = [];
          reExportGroups.set(src, list);
        }
        list.push({ local: loc, exported: exp, isType: specIsType });
      } else {
        const imported = imports.get(loc);
        if (imported?.source.startsWith(".") && imported.imported !== "*") {
          let list = reExportGroups.get(imported.source);
          if (!list) {
            list = [];
            reExportGroups.set(imported.source, list);
          }
          list.push({
            local: imported.imported,
            exported: exp,
            isType: specIsType || imported.typeOnly,
          });
        } else {
          decls.push({
            exportedName: exp,
            isType: specIsType || (topLevelKinds.get(loc) ?? false),
          });
        }
      }
    }
  }

  for (const [source, mappings] of reExportGroups) {
    reExports.push({ source, all: false, mappings });
  }
  const externalImports = [...extImportMap.entries()].map(([specifier, v]) => ({
    specifier,
    names: [...v.names],
    all: v.all,
  }));
  return { decls, reExports, externalImports };
}

export function collectPublicContractSymbols(root: string, fileTexts?: ReadonlyMap<string, string>): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  const markPublic = (file: string, sym: string): void => {
    let set = result.get(file);
    if (!set) {
      set = new Set();
      result.set(file, set);
    }
    set.add(sym);
  };

  interface PkgMeta {
    readonly dir: string;
    readonly name: string;
    readonly kind: ReturnType<typeof kindOf>;
    readonly exportMap: ReadonlyMap<string, string>;
    readonly srcSet: ReadonlySet<string>;
    readonly allPkgFiles: readonly string[];
  }
  const pkgs: PkgMeta[] = [];
  const allSrcFiles = new Set<string>();
  const fileToPkgName = new Map<string, string>();
  const specifierToEntry = new Map<string, { readonly pkgName: string; readonly entry: string }>();

  for (const group of GROUPS) {
    const gPath = join(root, group);
    if (!statSync(gPath, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const sub of readdirSync(gPath)) {
      if (group === "packages" && sub === "client") continue;
      const dir = `${group}/${sub}`;
      const pjPath = join(root, dir, "package.json");
      if (!statSync(pjPath, { throwIfNoEntry: false })?.isFile()) continue;
      const pj = JSON.parse(readFileSync(pjPath, "utf8")) as Record<string, unknown>;
      const name = typeof pj.name === "string" ? pj.name : dir;
      const kind = kindOf(name);
      const srcList: string[] = [];
      const testList: string[] = [];
      collectDirFiles(root, `${dir}/src`, srcList);
      collectDirFiles(root, `${dir}/test`, testList);
      for (const f of srcList) {
        allSrcFiles.add(f);
        fileToPkgName.set(f, name);
      }
      for (const f of testList) fileToPkgName.set(f, name);

      const exportMap = new Map<string, string>();
      if (group !== "apps" && !name.startsWith("@pol/bundle-")) {
        const exp = pj.exports;
        if (typeof exp === "string" && exp.startsWith("./")) {
          const r = toPosix(normalize(`${dir}/${exp.slice(2)}`));
          if (allSrcFiles.has(r)) exportMap.set(name, r);
        } else if (typeof exp === "object" && exp !== null) {
          for (const [subKey, val] of Object.entries(exp as Record<string, unknown>)) {
            for (const t of extractExportTargets(val)) {
              if (!t.startsWith("./")) continue;
              if (t.includes("*")) {
                const patternRel = toPosix(normalize(`${dir}/${t.slice(2)}`));
                const prefixDir = posix.dirname(patternRel);
                const escaped = patternRel.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "([^/]+)");
                const re = new RegExp(`^${escaped}$`);
                if (
                  statSync(join(root, prefixDir), {
                    throwIfNoEntry: false,
                  })?.isDirectory()
                ) {
                  for (const cand of readdirSync(join(root, prefixDir)).map((n) => `${prefixDir}/${n}`)) {
                    const m = cand.match(re);
                    if (m && allSrcFiles.has(cand)) {
                      const specName = `${name}/${subKey.slice(2).replace("*", m[1] ?? "")}`;
                      exportMap.set(specName, cand);
                    }
                  }
                }
              } else {
                const resolved = toPosix(normalize(`${dir}/${t.slice(2)}`));
                if (allSrcFiles.has(resolved)) {
                  const specName = subKey === "." ? name : `${name}/${subKey.slice(2)}`;
                  exportMap.set(specName, resolved);
                }
              }
            }
          }
        }
      }
      for (const [specName, entry] of exportMap) specifierToEntry.set(specName, { pkgName: name, entry });
      pkgs.push({
        dir,
        name,
        kind,
        exportMap,
        srcSet: new Set(srcList),
        allPkgFiles: [...srcList, ...testList],
      });
    }
  }

  const moduleCache = new Map<string, ModuleAnalysis>();
  const getAnalysis = (file: string): ModuleAnalysis => {
    const cached = moduleCache.get(file);
    if (cached) return cached;
    const text = fileTexts?.get(file) ?? readFileSync(join(root, file), "utf8");
    const parsed = analyzeModuleSurface(text, file);
    moduleCache.set(file, parsed);
    return parsed;
  };

  const scriptFiles: string[] = [];
  collectDirFiles(root, "scripts", scriptFiles);
  const allConsumerFiles = [...pkgs.flatMap((p) => p.allPkgFiles), ...scriptFiles];
  const crossImportedByEntry = new Map<string, { readonly all: boolean; readonly names: Set<string> }>();

  for (const consumerFile of allConsumerFiles) {
    const fromPkg = fileToPkgName.get(consumerFile);
    const analysis = getAnalysis(consumerFile);
    for (const imp of analysis.externalImports) {
      const target = specifierToEntry.get(imp.specifier);
      if (!target || target.pkgName === fromPkg) continue;
      let rec = crossImportedByEntry.get(target.entry);
      if (!rec) {
        rec = { all: false, names: new Set() };
        crossImportedByEntry.set(target.entry, rec);
      }
      if (imp.all) (rec as { all: boolean }).all = true;
      for (const n of imp.names) rec.names.add(n);
    }
  }

  for (const pkg of pkgs) {
    if (pkg.exportMap.size === 0) continue;
    const isSdk = pkg.kind === "base" || pkg.kind === "kit" || pkg.name === "@pol/page-testing";
    const isCrossContract = pkg.kind === "framework" || pkg.kind === "domain";
    if (!isSdk && !isCrossContract) continue;
    const onlyTypes = pkg.kind === "domain";

    const traceNamed = (file: string, symbol: string, forceTypes: boolean, seen: Set<string>): void => {
      const key = `${file}::${symbol}::${forceTypes ? "t" : "v"}`;
      if (seen.has(key)) return;
      seen.add(key);
      const mod = getAnalysis(file);
      for (const d of mod.decls) {
        if (d.exportedName === symbol) {
          if (!forceTypes || d.isType) markPublic(file, d.exportedName);
          return;
        }
      }
      for (const re of mod.reExports) {
        const target = resolveRelativeFile(file, re.source, pkg.srcSet);
        if (!target) continue;
        if (re.all && symbol !== "default" && re.namespaceExport === undefined) {
          traceNamed(target, symbol, forceTypes, seen);
        } else if (!re.all) {
          for (const m of re.mappings) {
            if (m.exported === symbol) traceNamed(target, m.local, forceTypes || m.isType, seen);
          }
        }
      }
    };

    const traceAll = (file: string, forceTypes: boolean, isEntry: boolean, seen: Set<string>): void => {
      const key = `${file}::${forceTypes ? "t" : "v"}::${isEntry ? "e" : "i"}`;
      if (seen.has(key)) return;
      seen.add(key);
      const mod = getAnalysis(file);
      for (const d of mod.decls) {
        if (!isEntry && d.exportedName === "default") continue;
        if (PLUGIN_WIRING.has(d.exportedName)) continue;
        if (forceTypes && !d.isType) continue;
        markPublic(file, d.exportedName);
      }
      for (const re of mod.reExports) {
        const target = resolveRelativeFile(file, re.source, pkg.srcSet);
        if (!target) continue;
        if (re.all) {
          traceAll(target, forceTypes, false, seen);
        } else {
          for (const m of re.mappings) {
            if (isEntry && PLUGIN_WIRING.has(m.exported)) continue;
            if (forceTypes && !m.isType) continue;
            traceNamed(target, m.local, forceTypes || m.isType, new Set());
          }
        }
      }
    };

    for (const [, entry] of pkg.exportMap) {
      if (isSdk) {
        traceAll(entry, onlyTypes, true, new Set());
      } else {
        const used = crossImportedByEntry.get(entry);
        if (!used) continue;
        if (used.all) {
          traceAll(entry, onlyTypes, true, new Set());
        } else {
          for (const sym of used.names) {
            if (PLUGIN_WIRING.has(sym)) continue;
            traceNamed(entry, sym, onlyTypes, new Set());
          }
        }
      }
    }
  }

  return result;
}

export function listAt(root: string, ref: string): CommentExempt[] | undefined {
  try {
    return JSON.parse(
      execFileSync("git", ["-C", root, "show", `${ref}:${EXEMPT_FILE}`], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }),
    ) as CommentExempt[];
  } catch {
    return undefined;
  }
}

export function scanBaseline(root: string): CommentExempt[] {
  const files = allCheckedFiles(root);
  const texts = new Map<string, string>(files.map((f) => [f, readFileSync(join(root, f), "utf8")]));
  const publicMap = collectPublicContractSymbols(root, texts);
  const empty = new Set<string>();
  const out: CommentExempt[] = [];
  for (const file of files) {
    const count = findDisallowedComments(texts.get(file) ?? "", file, publicMap.get(file) ?? empty).length;
    if (count > 0) out.push({ file, max: count });
  }
  return out;
}

export function check(root: string, before: readonly CommentExempt[] | undefined): string[] {
  const problems: string[] = [];
  const exempt = JSON.parse(readFileSync(join(root, EXEMPT_FILE), "utf8")) as CommentExempt[];
  const byFile = new Map<string, number>();
  for (const entry of exempt) {
    if (byFile.has(entry.file)) problems.push(`${EXEMPT_FILE}: duplicate entry ${entry.file}`);
    if (!Number.isInteger(entry.max) || entry.max <= 0) {
      problems.push(`${EXEMPT_FILE}: ${entry.file} must have a positive integer max (got ${String(entry.max)})`);
    }
    byFile.set(entry.file, entry.max);
  }

  const files = allCheckedFiles(root);
  const texts = new Map<string, string>(files.map((f) => [f, readFileSync(join(root, f), "utf8")]));
  const publicMap = collectPublicContractSymbols(root, texts);
  const empty = new Set<string>();

  for (const file of files) {
    const hits = findDisallowedComments(texts.get(file) ?? "", file, publicMap.get(file) ?? empty);
    const count = hits.length;
    const max = byFile.get(file);
    if (max === undefined) {
      if (count > 0) {
        const first = hits[0];
        problems.push(
          `${file}:${first?.line ?? 1}:${first?.col ?? 1}: no-comments: ${count} disallowed comment(s) (first: ${first?.preview ?? ""}) — Fix: delete '//', '/* */', and internal '/** */' comments; only public API contracts (SDK package.json 'exports' or cross-package imported symbols) may carry '/** ... */' JSDoc`,
        );
      }
      continue;
    }
    if (count > max) {
      const extra = hits[max] ?? hits[0];
      problems.push(
        `${file}:${extra?.line ?? 1}:${extra?.col ?? 1}: no-comments: ${count} disallowed comments exceed ratcheted max ${max} (e.g. ${extra?.preview ?? ""}) — Fix: remove added comments instead of rationalizing in prose`,
      );
    }
  }

  for (const cssFile of allCheckedCssFiles(root)) {
    const hits = findDisallowedCssComments(readFileSync(join(root, cssFile), "utf8"));
    if (hits.length > 0) {
      const first = hits[0];
      problems.push(
        `${cssFile}:${first?.line ?? 1}:${first?.col ?? 1}: no-comments: ${hits.length} disallowed CSS comment(s) (first: ${first?.preview ?? ""}) — Fix: delete '/* ... */' block comments from stylesheets (only '/* biome-ignore ... */' directives are permitted)`,
      );
    }
  }

  if (before) {
    const beforeMap = new Map(before.map((e) => [e.file, e.max]));
    for (const [file, max] of byFile) {
      const prev = beforeMap.get(file);
      if (prev === undefined) {
        problems.push(`${EXEMPT_FILE}: ${file} is not in origin/main's list; new files must have zero implementation comments`);
      } else if (max > prev) {
        problems.push(`${EXEMPT_FILE}: ${file} raised max from ${prev} to ${max}; the comment ratchet only shrinks`);
      }
    }
    if (exempt.length > before.length) {
      problems.push(`${EXEMPT_FILE}: ${exempt.length} entries, origin/main has ${before.length}; the list only shrinks`);
    }
  }

  return problems;
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  if (process.argv.includes("--baseline") || process.argv.includes("--tighten")) {
    const list = scanBaseline(root);
    writeFileSync(join(root, EXEMPT_FILE), `${JSON.stringify(list, null, 2)}\n`);
    const total = list.reduce((sum, e) => sum + e.max, 0);
    console.log(`wrote ${EXEMPT_FILE}: ${total} legacy comments ratcheted across ${list.length} files`);
    process.exit(0);
  }
  const problems = check(root, listAt(root, "origin/main"));
  for (const problem of problems) console.error(`BAD ${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(`ok  zero implementation or internal comments (${EXEMPT_FILE} ratchets legacy comments downward)`);
}
