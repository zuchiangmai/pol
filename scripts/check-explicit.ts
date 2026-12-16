import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import {
  type AstNode,
  collectImportedBindings,
  type ImportedBinding,
  lineColOf,
  memberPropName,
  parseModule,
  patternBoundNames,
  staticStringValue,
  unwrapExpr,
  walkAst,
} from "./ast.ts";
import { kindOf } from "./check-deps.ts";

const EXEMPT_FILE = "scripts/check-explicit-exempt.json";
const CLI_CATALOG_FILE = "packages/bundle-cli/src/catalog.ts";
const CLI_FIRST_EXEMPT_PKGS = new Set(["market/health", "market/health-desk", "packages/app-kit"]);
const CLOCK_PROVIDER_FILES = new Set(["packages/device/src/clock.ts", "packages/app-kit/src/time.ts"]);

export interface DocBudget {
  readonly path: string;
  readonly maxBytes: number;
  readonly maxLines: number;
}

export const DOC_BUDGETS: readonly DocBudget[] = [
  { path: "AGENTS.md", maxBytes: 2_000, maxLines: 35 },
  { path: "ARCHITECTURE.md", maxBytes: 4_000, maxLines: 65 },
  { path: "docs/frontend-standards.md", maxBytes: 3_500, maxLines: 60 },
  { path: "docs/plugin-guide.md", maxBytes: 4_500, maxLines: 75 },
];

const MARKET_ENTRY_EXPORTS: ReadonlySet<string> = new Set(["name", "inject", "grants", "types", "Config", "apply", "commands"]);
const DOM_COMMAND_TYPES: ReadonlySet<string> = new Set([
  "File",
  "Blob",
  "FileList",
  "FormData",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "CustomEvent",
  "MouseEvent",
  "KeyboardEvent",
  "InputEvent",
  "FocusEvent",
  "PointerEvent",
]);

export interface CommandBoundaryHit {
  readonly kind: "dom-type" | "promise-boolean";
  readonly target: string;
  readonly line: number;
  readonly col: number;
}

export interface ModelCommandShadowHit {
  readonly name: string;
  readonly line: number;
  readonly col: number;
}

const MODEL_RESERVED_PROPS: ReadonlySet<string> = new Set(["sources", "commands"]);

function memberKeyName(node: AstNode): string | undefined {
  const key = node.key as AstNode | undefined;
  if (!key) return undefined;
  if (!node.computed && key.type === "Identifier" && typeof key.name === "string") return key.name;
  return staticStringValue(key);
}

function typeRefName(node: AstNode): string | undefined {
  if (node.type !== "TSTypeReference") return undefined;
  const typeName = node.typeName as AstNode | undefined;
  if (typeName?.type === "Identifier" && typeof typeName.name === "string") return typeName.name;
  if (typeName?.type === "TSQualifiedName") {
    const right = typeName.right as AstNode | undefined;
    if (right?.type === "Identifier" && typeof right.name === "string") return right.name;
  }
  return undefined;
}

function extendsModelInterface(decl: AstNode): boolean {
  const heritage = (decl.extends as unknown[] | undefined) ?? [];
  for (const raw of heritage) {
    const h = raw as AstNode | undefined;
    const expr = h?.expression as AstNode | undefined;
    if (!expr) continue;
    if (expr.type === "Identifier" && expr.name === "Model") return true;
    if (expr.type === "MemberExpression" && memberPropName(expr) === "Model") return true;
    if (expr.type === "TSQualifiedName") {
      const right = expr.right as AstNode | undefined;
      if (right?.type === "Identifier" && right.name === "Model") return true;
    }
  }
  return false;
}

function typeIncludesModelRef(node: AstNode | undefined): boolean {
  if (!node) return false;
  if (node.type === "TSParenthesizedType") return typeIncludesModelRef(node.typeAnnotation as AstNode | undefined);
  if (node.type === "TSTypeReference") return typeRefName(node) === "Model";
  if (node.type === "TSIntersectionType") {
    return ((node.types as unknown[] | undefined) ?? []).some((t) => typeIncludesModelRef(t as AstNode | undefined));
  }
  return false;
}

function membersContainModelField(members: readonly unknown[]): boolean {
  for (const raw of members) {
    const m = raw as AstNode | undefined;
    if (!m || (m.type !== "TSPropertySignature" && m.type !== "TSMethodSignature")) continue;
    const name = memberKeyName(m);
    if (name === "commands" || name === "sources") return true;
  }
  return false;
}

function typeContainsModelField(node: AstNode | undefined): boolean {
  if (!node) return false;
  if (node.type === "TSParenthesizedType") return typeContainsModelField(node.typeAnnotation as AstNode | undefined);
  if (node.type === "TSTypeLiteral") return membersContainModelField((node.members as unknown[] | undefined) ?? []);
  if (node.type === "TSIntersectionType") {
    return ((node.types as unknown[] | undefined) ?? []).some((t) => typeContainsModelField(t as AstNode | undefined));
  }
  return false;
}

function collectTypeRefNames(node: AstNode | undefined, out: Set<string>): void {
  if (!node) return;
  if (node.type === "TSParenthesizedType") {
    collectTypeRefNames(node.typeAnnotation as AstNode | undefined, out);
    return;
  }
  if (node.type === "TSTypeReference") {
    const name = typeRefName(node);
    if (name && name !== "Model") out.add(name);
    return;
  }
  if (node.type === "TSIntersectionType") {
    for (const raw of (node.types as unknown[] | undefined) ?? []) {
      collectTypeRefNames(raw as AstNode | undefined, out);
    }
  }
}

export function collectCordisModelTypeNames(text: string, path?: string): Set<string> {
  const ast = safeParse(text, path);
  if (!ast) return new Set();
  const names = new Set<string>();
  walkAst(ast, (node) => {
    if (node.type !== "TSModuleDeclaration") return;
    const id = node.id as AstNode | undefined;
    if (staticStringValue(id) !== "cordis") return;
    walkAst(node, (inner) => {
      if (inner.type !== "TSInterfaceDeclaration") return;
      const ifaceId = inner.id as AstNode | undefined;
      if (ifaceId?.type !== "Identifier" || ifaceId.name !== "Context") return;
      const body = (inner.body as AstNode | undefined)?.body as unknown[] | undefined;
      for (const raw of body ?? []) {
        const member = raw as AstNode | undefined;
        if (member?.type !== "TSPropertySignature") continue;
        const propName = memberKeyName(member);
        if (!propName?.startsWith("model.")) continue;
        const ann = (member.typeAnnotation as AstNode | undefined)?.typeAnnotation as AstNode | undefined;
        collectTypeRefNames(ann, names);
      }
    });
  });
  return names;
}

function resolveLocalModule(fromPath: string, specifier: string, files: ReadonlyMap<string, string>): string | undefined {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return undefined;
  const base = posix.normalize(posix.join(posix.dirname(fromPath), specifier));
  const candidates: string[] = [base];
  if (base.endsWith(".js") || base.endsWith(".mjs")) {
    const stem = base.replace(/\.m?js$/, "");
    candidates.push(`${stem}.ts`, `${stem}.tsx`);
  }
  candidates.push(`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`);
  for (const candidate of candidates) {
    if (files.has(candidate)) return candidate;
  }
  return undefined;
}

export function extractDefinedCommandNames(text: string, path?: string, files?: ReadonlyMap<string, string>): Set<string> {
  const names = new Set<string>();
  const visited = new Set<string>();

  const collectFromFile = (fileText: string, filePath?: string): void => {
    if (filePath !== undefined) {
      if (visited.has(filePath)) return;
      visited.add(filePath);
    }
    const ast = safeParse(fileText, filePath);
    if (!ast) return;
    const imports = collectImportedBindings(ast);
    const defineNames = new Set<string>(["defineCommands"]);
    for (const [local, info] of imports) {
      if (!info.typeOnly && info.imported === "defineCommands") defineNames.add(local);
    }
    const localObjects = new Map<string, AstNode>();
    walkAst(ast, (node) => {
      if (node.type !== "VariableDeclarator") return;
      const id = node.id as AstNode | undefined;
      const init = unwrapExpr(node.init);
      if (id?.type === "Identifier" && typeof id.name === "string" && init?.type === "ObjectExpression") {
        localObjects.set(id.name, init);
      }
    });
    const collectObjectKeys = (obj: AstNode, seenObj: Set<AstNode>): void => {
      if (seenObj.has(obj)) return;
      seenObj.add(obj);
      for (const raw of (obj.properties as unknown[] | undefined) ?? []) {
        const prop = raw as AstNode | undefined;
        if (prop?.type === "Property") {
          const name = memberKeyName(prop);
          if (name && !MODEL_RESERVED_PROPS.has(name)) names.add(name);
        } else if (prop?.type === "SpreadElement") {
          const spreadArg = unwrapExpr(prop.argument);
          if (spreadArg?.type === "ObjectExpression") {
            collectObjectKeys(spreadArg, seenObj);
          } else if (spreadArg?.type === "Identifier" && typeof spreadArg.name === "string") {
            const target = localObjects.get(spreadArg.name);
            if (target) collectObjectKeys(target, seenObj);
          }
        }
      }
    };
    walkAst(ast, (node) => {
      if (node.type !== "CallExpression") return;
      const callee = unwrapExpr(node.callee);
      const isDefineCall =
        (callee?.type === "Identifier" && defineNames.has(callee.name as string)) ||
        (callee?.type === "MemberExpression" && memberPropName(callee) === "defineCommands");
      if (!isDefineCall) return;
      const rawArg = unwrapExpr((node.arguments as unknown[] | undefined)?.[0]);
      const obj =
        rawArg?.type === "ObjectExpression"
          ? rawArg
          : rawArg?.type === "Identifier" && typeof rawArg.name === "string"
            ? localObjects.get(rawArg.name)
            : undefined;
      if (obj?.type !== "ObjectExpression") return;
      collectObjectKeys(obj, new Set());
    });

    if (filePath !== undefined && files) {
      const followSpecifier = (spec: string | undefined): void => {
        if (!spec) return;
        const target = resolveLocalModule(filePath, spec, files);
        if (!target) return;
        const targetText = files.get(target);
        if (targetText !== undefined) collectFromFile(targetText, target);
      };
      for (const raw of (ast.body as unknown[] | undefined) ?? []) {
        const stmt = raw as AstNode | undefined;
        if (!stmt) continue;
        if (stmt.type === "ExportAllDeclaration" && stmt.exportKind !== "type") {
          followSpecifier(staticStringValue(stmt.source));
        } else if (stmt.type === "ExportNamedDeclaration" && stmt.exportKind !== "type") {
          if (stmt.source) {
            const specifiers = (stmt.specifiers as AstNode[] | undefined) ?? [];
            const hasValueExport = specifiers.length === 0 || specifiers.some((sp) => sp.exportKind !== "type");
            if (hasValueExport) followSpecifier(staticStringValue(stmt.source));
          } else if (stmt.declaration) {
            const decl = stmt.declaration as AstNode;
            if (decl.type === "VariableDeclaration") {
              for (const d of (decl.declarations as AstNode[] | undefined) ?? []) {
                const init = unwrapExpr(d.init);
                if (init?.type === "Identifier" && typeof init.name === "string") {
                  const imp = imports.get(init.name);
                  if (imp && !imp.typeOnly) followSpecifier(imp.source);
                }
              }
            }
          } else {
            for (const sp of (stmt.specifiers as AstNode[] | undefined) ?? []) {
              if (sp.exportKind === "type") continue;
              const local = sp.local as AstNode | undefined;
              if (local?.type === "Identifier" && typeof local.name === "string") {
                const imp = imports.get(local.name);
                if (imp && !imp.typeOnly) followSpecifier(imp.source);
              }
            }
          }
        } else if (stmt.type === "ExportDefaultDeclaration") {
          const inner = unwrapExpr(stmt.declaration);
          if (inner?.type === "Identifier" && typeof inner.name === "string") {
            const imp = imports.get(inner.name);
            if (imp && !imp.typeOnly) followSpecifier(imp.source);
          }
        }
      }
    }
  };

  collectFromFile(text, path);
  return names;
}

type ExportTarget =
  | { readonly kind: "local"; readonly localName: string; readonly node?: AstNode }
  | { readonly kind: "reexport"; readonly source: string; readonly imported: string };

interface ParsedShadowModule {
  readonly path: string | undefined;
  readonly text: string;
  readonly ast: AstNode;
  readonly imports: Map<string, ImportedBinding>;
  readonly topDecls: Map<string, AstNode>;
  readonly exports: Map<string, ExportTarget>;
  readonly starExports: string[];
}

function exportSpecifierName(node: AstNode | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === "Identifier" && typeof node.name === "string") return node.name;
  return staticStringValue(node);
}

function buildParsedShadowModule(text: string, path: string | undefined): ParsedShadowModule | undefined {
  const ast = safeParse(text, path);
  if (!ast) return undefined;
  const imports = collectImportedBindings(ast);
  const topDecls = new Map<string, AstNode>();
  const exports = new Map<string, ExportTarget>();
  const starExports: string[] = [];

  const indexDecl = (decl: AstNode, exported: boolean): void => {
    if (decl.type === "VariableDeclaration") {
      for (const raw of (decl.declarations as unknown[] | undefined) ?? []) {
        const d = raw as AstNode | undefined;
        const id = d?.id as AstNode | undefined;
        if (id?.type === "Identifier" && typeof id.name === "string") {
          const init = unwrapExpr(d?.init);
          if (init) {
            topDecls.set(id.name, init);
            if (exported) exports.set(id.name, { kind: "local", localName: id.name, node: init });
          }
        }
      }
    } else if (decl.type === "FunctionDeclaration" || decl.type === "ClassDeclaration") {
      const id = decl.id as AstNode | undefined;
      if (id?.type === "Identifier" && typeof id.name === "string") {
        topDecls.set(id.name, decl);
        if (exported) exports.set(id.name, { kind: "local", localName: id.name, node: decl });
      }
    }
  };

  for (const raw of (ast.body as unknown[] | undefined) ?? []) {
    const stmt = raw as AstNode | undefined;
    if (!stmt) continue;
    if (stmt.type === "ExportNamedDeclaration") {
      if (stmt.exportKind === "type") continue;
      if (stmt.declaration) {
        indexDecl(stmt.declaration as AstNode, true);
      } else if (stmt.source) {
        const spec = staticStringValue(stmt.source);
        if (!spec) continue;
        for (const sp of (stmt.specifiers as AstNode[] | undefined) ?? []) {
          if (sp.exportKind === "type") continue;
          const localName = exportSpecifierName(sp.local as AstNode | undefined);
          const exportedName = exportSpecifierName(sp.exported as AstNode | undefined) ?? localName;
          if (localName && exportedName) {
            exports.set(exportedName, { kind: "reexport", source: spec, imported: localName });
          }
        }
      } else {
        for (const sp of (stmt.specifiers as AstNode[] | undefined) ?? []) {
          if (sp.exportKind === "type") continue;
          const localName = exportSpecifierName(sp.local as AstNode | undefined);
          const exportedName = exportSpecifierName(sp.exported as AstNode | undefined) ?? localName;
          if (localName && exportedName) {
            exports.set(exportedName, { kind: "local", localName });
          }
        }
      }
    } else if (stmt.type === "ExportDefaultDeclaration") {
      const decl = unwrapExpr(stmt.declaration);
      if (decl) {
        if (decl.type === "Identifier" && typeof decl.name === "string") {
          exports.set("default", { kind: "local", localName: decl.name });
        } else {
          exports.set("default", { kind: "local", localName: "default", node: decl });
        }
      }
    } else if (stmt.type === "ExportAllDeclaration" && stmt.exportKind !== "type") {
      const spec = staticStringValue(stmt.source);
      if (spec) starExports.push(spec);
    } else {
      indexDecl(stmt, false);
    }
  }

  return { path, text, ast, imports, topDecls, exports, starExports };
}

function classImplementsModel(decl: AstNode): boolean {
  const impls = (decl.implements as unknown[] | undefined) ?? [];
  for (const raw of impls) {
    const item = raw as AstNode | undefined;
    const expr = item?.expression as AstNode | undefined;
    if (!expr) continue;
    if (expr.type === "Identifier" && expr.name === "Model") return true;
    if (expr.type === "MemberExpression" && memberPropName(expr) === "Model") return true;
    if (expr.type === "TSQualifiedName") {
      const right = expr.right as AstNode | undefined;
      if (right?.type === "Identifier" && right.name === "Model") return true;
    }
  }
  return false;
}

function classHasModelField(decl: AstNode): boolean {
  const body = ((decl.body as AstNode | undefined)?.body as unknown[] | undefined) ?? [];
  for (const raw of body) {
    const m = raw as AstNode | undefined;
    if (!m || m.static === true) continue;
    if (m.type !== "PropertyDefinition" && m.type !== "MethodDefinition" && m.type !== "AccessorProperty") continue;
    const name = memberKeyName(m);
    if (name === "commands" || name === "sources") return true;
  }
  return false;
}

function isObjectStaticCall(callee: AstNode | undefined, method: string): boolean {
  if (callee?.type !== "MemberExpression" || memberPropName(callee) !== method) return false;
  const obj = unwrapExpr(callee.object);
  return obj?.type === "Identifier" && obj.name === "Object";
}

function collectFunctionReturns(fnNode: AstNode): readonly { readonly expr: AstNode; readonly scopeStack: readonly AstNode[] }[] {
  const body = fnNode.body as AstNode | undefined;
  if (!body) return [];
  if (body.type !== "BlockStatement") {
    const expr = unwrapExpr(body);
    return expr ? [{ expr, scopeStack: [] }] : [];
  }
  const results: { readonly expr: AstNode; readonly scopeStack: readonly AstNode[] }[] = [];
  const stack: AstNode[] = [body];
  const visit = (node: AstNode): void => {
    if (node.type === "ReturnStatement") {
      const arg = unwrapExpr(node.argument);
      if (arg) results.push({ expr: arg, scopeStack: [...stack] });
      return;
    }
    if (
      node.type === "FunctionDeclaration" ||
      node.type === "FunctionExpression" ||
      node.type === "ArrowFunctionExpression" ||
      node.type === "ClassDeclaration" ||
      node.type === "ClassExpression"
    ) {
      return;
    }
    const pushed = node.type === "BlockStatement" && node !== body;
    if (pushed) stack.push(node);
    for (const key in node) {
      if (key === "type" || key === "start" || key === "end") continue;
      const val = node[key];
      if (val === null || val === undefined || typeof val !== "object") continue;
      if (Array.isArray(val)) {
        for (const item of val) {
          if (item && typeof item === "object" && typeof (item as { type?: unknown }).type === "string") {
            visit(item as AstNode);
          }
        }
      } else if (typeof (val as { type?: unknown }).type === "string") {
        visit(val as AstNode);
      }
    }
    if (pushed) stack.pop();
  };
  for (const raw of (body.body as unknown[] | undefined) ?? []) {
    const stmt = raw as AstNode | undefined;
    if (stmt) visit(stmt);
  }
  return results;
}

export function findModelCommandShadows(
  text: string,
  commandNames: ReadonlySet<string>,
  path?: string,
  extraModelTypes?: ReadonlySet<string>,
  files?: ReadonlyMap<string, string>,
): ModelCommandShadowHit[] {
  if (commandNames.size === 0) return [];
  const primaryMod = buildParsedShadowModule(text, path);
  if (!primaryMod) return [];
  const ast = primaryMod.ast;
  const modCache = new Map<string, ParsedShadowModule | null>();
  if (path !== undefined) modCache.set(path, primaryMod);
  const loadMod = (targetPath: string): ParsedShadowModule | undefined => {
    const cached = modCache.get(targetPath);
    if (cached !== undefined) return cached ?? undefined;
    const fileText = files?.get(targetPath);
    if (fileText === undefined) {
      modCache.set(targetPath, null);
      return undefined;
    }
    const parsed = buildParsedShadowModule(fileText, targetPath) ?? null;
    modCache.set(targetPath, parsed);
    return parsed ?? undefined;
  };

  const cordisModelTypes = collectCordisModelTypeNames(text, path);
  if (extraModelTypes) {
    for (const name of extraModelTypes) cordisModelTypes.add(name);
  }
  const hits: ModelCommandShadowHit[] = [];
  const seen = new Set<string>();
  const record = (name: string | undefined, offset: number): void => {
    if (!name || MODEL_RESERVED_PROPS.has(name) || !commandNames.has(name)) return;
    const loc = lineColOf(text, offset);
    const key = `${loc.line}:${loc.col}:${name}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push({ name, line: loc.line, col: loc.col });
  };
  const recordAt = (name: string | undefined, offset: number, mod: ParsedShadowModule, fallbackOffset: number): void => {
    record(name, mod.path === path ? offset : fallbackOffset);
  };
  const checkTypeMembers = (members: readonly unknown[]): void => {
    for (const raw of members) {
      const m = raw as AstNode | undefined;
      if (!m || (m.type !== "TSPropertySignature" && m.type !== "TSMethodSignature")) continue;
      const key = (m.key as AstNode | undefined) ?? m;
      record(memberKeyName(m), key.start);
    }
  };
  const checkTypeNode = (node: AstNode | undefined): void => {
    if (!node) return;
    if (node.type === "TSParenthesizedType") {
      checkTypeNode(node.typeAnnotation as AstNode | undefined);
      return;
    }
    if (node.type === "TSTypeLiteral") {
      checkTypeMembers((node.members as unknown[] | undefined) ?? []);
      return;
    }
    if (node.type === "TSIntersectionType") {
      for (const raw of (node.types as unknown[] | undefined) ?? []) {
        checkTypeNode(raw as AstNode | undefined);
      }
    }
  };

  interface ResolvedBinding {
    readonly mod: ParsedShadowModule;
    readonly expr: AstNode;
    readonly scopeBlock?: AstNode;
    readonly bindingName?: string;
  }

  const resolveExported = (mod: ParsedShadowModule, exportedName: string, seenExports: Set<string>): ResolvedBinding | undefined => {
    const key = `${mod.path ?? "<self>"}#${exportedName}`;
    if (seenExports.has(key)) return undefined;
    seenExports.add(key);

    const direct = mod.exports.get(exportedName);
    if (direct) {
      if (direct.kind === "local") {
        if (direct.node) return { mod, expr: direct.node, scopeBlock: mod.ast, bindingName: direct.localName };
        return resolveBinding(direct.localName, mod, [mod.ast], seenExports);
      }
      if (mod.path !== undefined && files) {
        const target = resolveLocalModule(mod.path, direct.source, files);
        const targetMod = target ? loadMod(target) : undefined;
        if (targetMod) return resolveExported(targetMod, direct.imported, seenExports);
      }
      return undefined;
    }

    if (mod.path !== undefined && files) {
      for (const spec of mod.starExports) {
        const target = resolveLocalModule(mod.path, spec, files);
        const targetMod = target ? loadMod(target) : undefined;
        if (!targetMod) continue;
        const found = resolveExported(targetMod, exportedName, seenExports);
        if (found) return found;
      }
    }
    return undefined;
  };

  const resolveBinding = (
    name: string,
    mod: ParsedShadowModule,
    ancestors: readonly AstNode[],
    seenExports: Set<string> = new Set(),
  ): ResolvedBinding | undefined => {
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const scope = ancestors[i];
      if (!scope || (scope.type !== "BlockStatement" && scope.type !== "Program")) continue;
      const stmts = (scope.body as unknown[] | undefined) ?? [];
      for (const raw of stmts) {
        const stmt = raw as AstNode | undefined;
        if (!stmt) continue;
        if (stmt.type === "VariableDeclaration") {
          for (const d of (stmt.declarations as unknown[] | undefined) ?? []) {
            const decl = d as AstNode | undefined;
            const id = decl?.id as AstNode | undefined;
            if (id?.type === "Identifier" && id.name === name) {
              const init = unwrapExpr(decl?.init);
              if (init) return { mod, expr: init, scopeBlock: scope, bindingName: name };
            }
          }
        } else if (stmt.type === "FunctionDeclaration" || stmt.type === "ClassDeclaration") {
          const id = stmt.id as AstNode | undefined;
          if (id?.type === "Identifier" && id.name === name) {
            return { mod, expr: stmt, scopeBlock: scope, bindingName: name };
          }
        }
      }
    }
    const top = mod.topDecls.get(name);
    if (top) return { mod, expr: top, scopeBlock: mod.ast, bindingName: name };
    const imp = mod.imports.get(name);
    if (imp && !imp.typeOnly && mod.path !== undefined && files) {
      const target = resolveLocalModule(mod.path, imp.source, files);
      const targetMod = target ? loadMod(target) : undefined;
      if (targetMod) return resolveExported(targetMod, imp.imported, seenExports);
    }
    return undefined;
  };

  const inspectClass = (cls: AstNode, mod: ParsedShadowModule, fallbackOffset: number, visited: Set<string>, depth: number): void => {
    if (depth > 12) return;
    const visitKey = `cls:${mod.path ?? "<self>"}:${cls.start}:${cls.end}`;
    if (visited.has(visitKey)) return;
    visited.add(visitKey);
    const body = ((cls.body as AstNode | undefined)?.body as unknown[] | undefined) ?? [];
    for (const raw of body) {
      const member = raw as AstNode | undefined;
      if (!member || member.static === true || member.accessibility === "private") continue;
      const keyNode = member.key as AstNode | undefined;
      if (keyNode?.type === "PrivateIdentifier") continue;
      if (member.type === "MethodDefinition") {
        if (member.kind === "constructor") {
          const fnVal = member.value as AstNode | undefined;
          for (const p of (fnVal?.params as AstNode[] | undefined) ?? []) {
            if (p.type === "TSParameterProperty" && p.accessibility !== "private") {
              const param = p.parameter as AstNode | undefined;
              const paramId = param?.type === "AssignmentPattern" ? (param.left as AstNode | undefined) : param;
              if (paramId?.type === "Identifier" && typeof paramId.name === "string") {
                recordAt(paramId.name, paramId.start, mod, fallbackOffset);
              }
            }
          }
          const ctorBody = fnVal?.body as AstNode | undefined;
          if (ctorBody?.type === "BlockStatement") {
            const visitCtor = (node: AstNode): void => {
              if (
                node.type === "FunctionDeclaration" ||
                node.type === "FunctionExpression" ||
                node.type === "ArrowFunctionExpression" ||
                node.type === "ClassDeclaration" ||
                node.type === "ClassExpression"
              ) {
                return;
              }
              if (node.type === "AssignmentExpression") {
                const left = unwrapExpr(node.left);
                if (left?.type === "MemberExpression" && unwrapExpr(left.object)?.type === "ThisExpression") {
                  const propName = memberPropName(left);
                  const propNode = (left.property as AstNode | undefined) ?? left;
                  recordAt(propName, propNode.start, mod, fallbackOffset);
                }
              }
              for (const key in node) {
                if (key === "type" || key === "start" || key === "end") continue;
                const val = node[key];
                if (val === null || val === undefined || typeof val !== "object") continue;
                if (Array.isArray(val)) {
                  for (const item of val) {
                    if (item && typeof item === "object" && typeof (item as { type?: unknown }).type === "string") {
                      visitCtor(item as AstNode);
                    }
                  }
                } else if (typeof (val as { type?: unknown }).type === "string") {
                  visitCtor(val as AstNode);
                }
              }
            };
            for (const stmt of (ctorBody.body as AstNode[] | undefined) ?? []) visitCtor(stmt);
          }
          continue;
        }
        recordAt(memberKeyName(member), (keyNode ?? member).start, mod, fallbackOffset);
      } else if (member.type === "PropertyDefinition" || member.type === "AccessorProperty") {
        recordAt(memberKeyName(member), (keyNode ?? member).start, mod, fallbackOffset);
      }
    }
    const sup = unwrapExpr(cls.superClass);
    if (sup?.type === "Identifier" && typeof sup.name === "string") {
      const resolved = resolveBinding(sup.name, mod, [mod.ast]);
      if (resolved && (resolved.expr.type === "ClassDeclaration" || resolved.expr.type === "ClassExpression")) {
        inspectClass(resolved.expr, resolved.mod, fallbackOffset, visited, depth + 1);
      }
    }
  };

  const inspectBlockMutations = (
    bindingName: string,
    scopeBlock: AstNode,
    mod: ParsedShadowModule,
    fallbackOffset: number,
    visited: Set<string>,
    depth: number,
  ): void => {
    const stmts = (scopeBlock.body as unknown[] | undefined) ?? [];
    for (const raw of stmts) {
      const stmt = raw as AstNode | undefined;
      if (stmt?.type !== "ExpressionStatement") continue;
      const expr = unwrapExpr(stmt.expression);
      if (!expr) continue;
      if (expr.type === "CallExpression" && isObjectStaticCall(unwrapExpr(expr.callee), "assign")) {
        const args = (expr.arguments as unknown[] | undefined) ?? [];
        const target = unwrapExpr(args[0]);
        if (target?.type === "Identifier" && target.name === bindingName) {
          for (let i = 1; i < args.length; i++) {
            const arg = args[i] as AstNode | undefined;
            const inner = arg?.type === "SpreadElement" ? unwrapExpr(arg.argument) : unwrapExpr(arg);
            inspectValue(inner, mod, [mod.ast, scopeBlock], fallbackOffset, visited, depth + 1);
          }
        }
      } else if (expr.type === "AssignmentExpression") {
        const left = unwrapExpr(expr.left);
        if (left?.type === "MemberExpression") {
          const obj = unwrapExpr(left.object);
          if (obj?.type === "Identifier" && obj.name === bindingName) {
            const propNode = (left.property as AstNode | undefined) ?? left;
            recordAt(memberPropName(left), propNode.start, mod, fallbackOffset);
          }
        }
      }
    }
  };

  const inspectValue = (
    expr: AstNode | undefined,
    mod: ParsedShadowModule,
    ancestors: readonly AstNode[],
    fallbackOffset: number,
    visited: Set<string>,
    depth: number,
  ): void => {
    if (!expr || depth > 12) return;
    const visitKey = `val:${mod.path ?? "<self>"}:${expr.start}:${expr.end}`;
    if (visited.has(visitKey)) return;
    visited.add(visitKey);

    if (expr.type === "ObjectExpression") {
      for (const raw of (expr.properties as unknown[] | undefined) ?? []) {
        const prop = raw as AstNode | undefined;
        if (!prop) continue;
        if (prop.type === "Property") {
          const key = (prop.key as AstNode | undefined) ?? prop;
          recordAt(memberKeyName(prop), key.start, mod, fallbackOffset);
        } else if (prop.type === "SpreadElement") {
          inspectValue(unwrapExpr(prop.argument), mod, ancestors, fallbackOffset, visited, depth + 1);
        }
      }
      return;
    }

    if (expr.type === "Identifier" && typeof expr.name === "string") {
      const resolved = resolveBinding(expr.name, mod, ancestors);
      if (!resolved) return;
      const nextAncestors = resolved.scopeBlock ? [resolved.mod.ast, resolved.scopeBlock] : [resolved.mod.ast];
      inspectValue(resolved.expr, resolved.mod, nextAncestors, fallbackOffset, visited, depth + 1);
      if (resolved.scopeBlock && resolved.bindingName) {
        inspectBlockMutations(resolved.bindingName, resolved.scopeBlock, resolved.mod, fallbackOffset, visited, depth + 1);
      }
      return;
    }

    if (expr.type === "CallExpression") {
      const callee = unwrapExpr(expr.callee);
      const args = (expr.arguments as unknown[] | undefined) ?? [];
      if (isObjectStaticCall(callee, "assign")) {
        for (const raw of args) {
          const arg = raw as AstNode | undefined;
          const inner = arg?.type === "SpreadElement" ? unwrapExpr(arg.argument) : unwrapExpr(arg);
          inspectValue(inner, mod, ancestors, fallbackOffset, visited, depth + 1);
        }
        return;
      }
      if (isObjectStaticCall(callee, "freeze") || isObjectStaticCall(callee, "seal")) {
        inspectValue(unwrapExpr(args[0]), mod, ancestors, fallbackOffset, visited, depth + 1);
        return;
      }
      let fnNode: AstNode | undefined;
      let fnMod = mod;
      if (callee?.type === "FunctionExpression" || callee?.type === "ArrowFunctionExpression") {
        fnNode = callee;
      } else if (callee?.type === "Identifier" && typeof callee.name === "string") {
        const resolved = resolveBinding(callee.name, mod, ancestors);
        if (
          resolved &&
          (resolved.expr.type === "FunctionDeclaration" ||
            resolved.expr.type === "FunctionExpression" ||
            resolved.expr.type === "ArrowFunctionExpression")
        ) {
          fnNode = resolved.expr;
          fnMod = resolved.mod;
        }
      }
      if (fnNode) {
        for (const ret of collectFunctionReturns(fnNode)) {
          inspectValue(ret.expr, fnMod, [fnMod.ast, ...ret.scopeStack], fallbackOffset, visited, depth + 1);
        }
      }
      return;
    }

    if (expr.type === "NewExpression") {
      const callee = unwrapExpr(expr.callee);
      if (callee?.type === "ClassExpression") {
        inspectClass(callee, mod, fallbackOffset, visited, depth + 1);
      } else if (callee?.type === "Identifier" && typeof callee.name === "string") {
        const resolved = resolveBinding(callee.name, mod, ancestors);
        if (resolved && (resolved.expr.type === "ClassDeclaration" || resolved.expr.type === "ClassExpression")) {
          inspectClass(resolved.expr, resolved.mod, fallbackOffset, visited, depth + 1);
        }
      }
      return;
    }

    if (expr.type === "ClassDeclaration" || expr.type === "ClassExpression") {
      inspectClass(expr, mod, fallbackOffset, visited, depth + 1);
      return;
    }

    if (expr.type === "ConditionalExpression") {
      inspectValue(unwrapExpr(expr.consequent), mod, ancestors, fallbackOffset, visited, depth + 1);
      inspectValue(unwrapExpr(expr.alternate), mod, ancestors, fallbackOffset, visited, depth + 1);
      return;
    }

    if (expr.type === "LogicalExpression") {
      inspectValue(unwrapExpr(expr.left), mod, ancestors, fallbackOffset, visited, depth + 1);
      inspectValue(unwrapExpr(expr.right), mod, ancestors, fallbackOffset, visited, depth + 1);
      return;
    }

    if (expr.type === "SequenceExpression") {
      const exprs = (expr.expressions as unknown[] | undefined) ?? [];
      inspectValue(unwrapExpr(exprs[exprs.length - 1]), mod, ancestors, fallbackOffset, visited, depth + 1);
    }
  };

  const isModelOrIndex = path === undefined || path.endsWith("/src/model.ts") || path.endsWith("/src/index.ts");
  for (const raw of (ast.body as unknown[] | undefined) ?? []) {
    const stmt = raw as AstNode | undefined;
    if (!stmt) continue;
    const isExported = stmt.type === "ExportNamedDeclaration";
    const decl = isExported ? (stmt.declaration as AstNode | undefined) : stmt;
    if (!decl) continue;
    if (decl.type === "TSInterfaceDeclaration") {
      const id = decl.id as AstNode | undefined;
      const name = id?.type === "Identifier" && typeof id.name === "string" ? id.name : undefined;
      if (!name) continue;
      const members = ((decl.body as AstNode | undefined)?.body as unknown[] | undefined) ?? [];
      const isModelDecl =
        cordisModelTypes.has(name) ||
        (isExported && name.endsWith("Model") && (extendsModelInterface(decl) || isModelOrIndex || membersContainModelField(members)));
      if (isModelDecl) checkTypeMembers(members);
    } else if (decl.type === "TSTypeAliasDeclaration") {
      const id = decl.id as AstNode | undefined;
      const name = id?.type === "Identifier" && typeof id.name === "string" ? id.name : undefined;
      if (!name) continue;
      const ann = decl.typeAnnotation as AstNode | undefined;
      const isModelDecl =
        cordisModelTypes.has(name) ||
        (isExported && name.endsWith("Model") && (typeIncludesModelRef(ann) || isModelOrIndex || typeContainsModelField(ann)));
      if (isModelDecl) checkTypeNode(ann);
    } else if (decl.type === "ClassDeclaration") {
      const id = decl.id as AstNode | undefined;
      const name = id?.type === "Identifier" && typeof id.name === "string" ? id.name : undefined;
      if (!name) continue;
      const isModelDecl =
        cordisModelTypes.has(name) ||
        (isExported && name.endsWith("Model") && (classImplementsModel(decl) || isModelOrIndex || classHasModelField(decl)));
      if (isModelDecl) inspectClass(decl, primaryMod, decl.start, new Set(), 0);
    } else if (isExported && decl.type === "VariableDeclaration") {
      for (const rawDecl of (decl.declarations as unknown[] | undefined) ?? []) {
        const d = rawDecl as AstNode | undefined;
        const id = d?.id as AstNode | undefined;
        if (id?.type === "Identifier" && id.name === "model") {
          inspectValue(unwrapExpr(d?.init), primaryMod, [ast], id.start, new Set(), 0);
        }
      }
    }
  }

  walkAst(ast, (node, ancestors) => {
    if (node.type === "TSModuleDeclaration" && staticStringValue(node.id) === "cordis") {
      walkAst(node, (inner) => {
        if (inner.type !== "TSInterfaceDeclaration") return;
        const ifaceId = inner.id as AstNode | undefined;
        if (ifaceId?.type !== "Identifier" || ifaceId.name !== "Context") return;
        const body = (inner.body as AstNode | undefined)?.body as unknown[] | undefined;
        for (const raw of body ?? []) {
          const member = raw as AstNode | undefined;
          if (member?.type !== "TSPropertySignature") continue;
          const propName = memberKeyName(member);
          if (!propName?.startsWith("model.")) continue;
          const ann = (member.typeAnnotation as AstNode | undefined)?.typeAnnotation as AstNode | undefined;
          checkTypeNode(ann);
        }
      });
      return;
    }
    if (node.type !== "CallExpression") return;
    const callee = unwrapExpr(node.callee);
    if (callee?.type !== "MemberExpression" || memberPropName(callee) !== "provide") return;
    const serviceName = staticStringValue((node.arguments as unknown[] | undefined)?.[0]);
    if (!serviceName?.startsWith("model.")) return;
    const rawArg1 = (node.arguments as unknown[] | undefined)?.[1] as AstNode | undefined;
    const arg1 = unwrapExpr(rawArg1);
    inspectValue(arg1, primaryMod, ancestors, (rawArg1 ?? node).start, new Set(), 0);
  });

  return hits;
}

function isDomCommandTypeName(name: string): boolean {
  return DOM_COMMAND_TYPES.has(name) || /^HTML[A-Za-z0-9]*Element$/.test(name);
}

function isPromiseOfBoolean(annWrapper: unknown): boolean {
  const wrapper = annWrapper as AstNode | undefined;
  const ann = wrapper?.type === "TSTypeAnnotation" ? (wrapper.typeAnnotation as AstNode | undefined) : wrapper;
  if (ann?.type !== "TSTypeReference") return false;
  const typeName = ann.typeName as AstNode | undefined;
  if (typeName?.type !== "Identifier" || (typeName.name !== "Promise" && typeName.name !== "PromiseLike")) return false;
  const targs = ann.typeArguments as AstNode | undefined;
  const first = ((targs?.params as AstNode[] | undefined) ?? [])[0];
  return first?.type === "TSBooleanKeyword";
}

export function findCommandBoundaryViolations(text: string, path?: string): CommandBoundaryHit[] {
  const ast = safeParse(text, path);
  if (!ast) return [];
  const imports = collectImportedBindings(ast);
  const localTypes = new Set<string>();
  for (const raw of (ast.body as unknown[] | undefined) ?? []) {
    const stmt = raw as AstNode | undefined;
    const decl = stmt?.type === "ExportNamedDeclaration" ? (stmt.declaration as AstNode | undefined) : stmt;
    if (decl?.type === "TSInterfaceDeclaration" || decl?.type === "TSTypeAliasDeclaration" || decl?.type === "ClassDeclaration") {
      const id = decl.id as AstNode | undefined;
      if (id?.type === "Identifier" && typeof id.name === "string") localTypes.add(id.name);
    }
  }

  const hits: CommandBoundaryHit[] = [];
  const seen = new Set<string>();
  const record = (kind: CommandBoundaryHit["kind"], target: string, offset: number): void => {
    const { line, col } = lineColOf(text, offset);
    const key = `${line}:${col}:${kind}:${target}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push({ kind, target, line, col });
  };

  walkAst(ast, (node) => {
    if (node.type === "TSTypeReference") {
      const typeName = node.typeName as AstNode | undefined;
      if (typeName?.type === "Identifier" && typeof typeName.name === "string") {
        const name = typeName.name;
        if (!imports.has(name) && !localTypes.has(name) && isDomCommandTypeName(name)) {
          record("dom-type", name, node.start);
        }
      } else if (typeName?.type === "TSQualifiedName") {
        const left = typeName.left as AstNode | undefined;
        const right = typeName.right as AstNode | undefined;
        if (
          left?.type === "Identifier" &&
          GLOBAL_ROOTS.has(left.name as string) &&
          right?.type === "Identifier" &&
          typeof right.name === "string" &&
          isDomCommandTypeName(right.name)
        ) {
          record("dom-type", right.name, node.start);
        }
      }
    } else if (node.type === "BinaryExpression" && node.operator === "instanceof") {
      const right = unwrapExpr(node.right);
      if (right?.type === "Identifier" && typeof right.name === "string" && !imports.has(right.name) && isDomCommandTypeName(right.name)) {
        record("dom-type", right.name, right.start);
      }
    } else if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") {
      if (isPromiseOfBoolean(node.returnType)) {
        record("promise-boolean", "Promise<boolean>", (node.returnType as AstNode).start);
      }
    } else if (node.type === "TSMethodSignature" || node.type === "TSFunctionType" || node.type === "TSCallSignatureDeclaration") {
      const ret = node.returnType ?? node.typeAnnotation;
      if (isPromiseOfBoolean(ret)) {
        record("promise-boolean", "Promise<boolean>", (ret as AstNode).start);
      }
    }
  });

  return hits;
}

export interface CliCatalogEntry {
  readonly app?: string;
  readonly commandsPath?: string;
  readonly pkgDir?: string;
  readonly line: number;
  readonly col: number;
}

export interface CliCatalogParseResult {
  readonly found: boolean;
  readonly entries: readonly CliCatalogEntry[];
}

export function extractCliCatalogEntries(text: string, path = CLI_CATALOG_FILE): CliCatalogParseResult {
  const ast = safeParse(text, path);
  if (!ast) return { found: false, entries: [] };
  let specsArr: AstNode | undefined;
  walkAst(ast, (node) => {
    if (specsArr || node.type !== "VariableDeclarator") return;
    const id = node.id as AstNode | undefined;
    if (id?.type !== "Identifier" || id.name !== "APP_SPECS") return;
    const init = unwrapExpr(node.init);
    if (init?.type === "ArrayExpression") specsArr = init;
  });
  if (!specsArr) return { found: false, entries: [] };
  const entries: CliCatalogEntry[] = [];
  for (const rawEl of (specsArr.elements as unknown[] | undefined) ?? []) {
    const el = unwrapExpr(rawEl);
    if (!el) continue;
    const loc = lineColOf(text, el.start);
    if (el.type !== "ObjectExpression") {
      entries.push({ line: loc.line, col: loc.col });
      continue;
    }
    let app: string | undefined;
    let importSpec: string | undefined;
    for (const rawProp of (el.properties as unknown[] | undefined) ?? []) {
      const prop = rawProp as AstNode | undefined;
      if (!prop) continue;
      const key = objectPatternKeyName(prop);
      if (key === "app") {
        app = staticStringValue(prop.value);
      } else if (key === "loadCommands") {
        const loadVal = prop.value as AstNode | undefined;
        if (loadVal) {
          walkAst(loadVal, (n) => {
            if (importSpec !== undefined || n.type !== "ImportExpression") return;
            importSpec = staticStringValue(n.source);
          });
        }
      }
    }
    let commandsPath: string | undefined;
    let pkgDir: string | undefined;
    if (importSpec?.startsWith(".")) {
      const normalized = posix.normalize(posix.join(posix.dirname(path), importSpec));
      if (!normalized.startsWith("..") && normalized.endsWith("/src/commands.ts")) {
        commandsPath = normalized;
        pkgDir = normalized.slice(0, -"/src/commands.ts".length);
      }
    }
    entries.push({
      ...(app !== undefined ? { app } : {}),
      ...(commandsPath !== undefined ? { commandsPath } : {}),
      ...(pkgDir !== undefined ? { pkgDir } : {}),
      line: loc.line,
      col: loc.col,
    });
  }
  return { found: true, entries };
}

export function checkCliCatalogSync(root: string, pkgFiles?: ReadonlyMap<string, ReadonlySet<string>>): string[] {
  const problems: string[] = [];
  const hasCliCatalog = statSync(join(root, CLI_CATALOG_FILE), { throwIfNoEntry: false })?.isFile() ?? false;
  const hasCliPackage =
    (statSync(join(root, "packages/bundle-cli/package.json"), { throwIfNoEntry: false })?.isFile() ?? false) ||
    (statSync(join(root, "apps/cli/package.json"), { throwIfNoEntry: false })?.isFile() ?? false);
  if (!hasCliCatalog && !hasCliPackage) return problems;
  if (!hasCliCatalog) {
    problems.push(
      `[cli-catalog-sync] ${CLI_CATALOG_FILE}: CLI catalog file is missing\n  Fix: restore ${CLI_CATALOG_FILE} with APP_SPECS registering every app commands module`,
    );
    return problems;
  }
  const catalogText = readFileSync(join(root, CLI_CATALOG_FILE), "utf8");
  const { found, entries } = extractCliCatalogEntries(catalogText, CLI_CATALOG_FILE);
  if (!found) {
    problems.push(
      `[cli-catalog-sync] ${CLI_CATALOG_FILE}: missing APP_SPECS array declaration\n  Fix: declare APP_SPECS as an array of { app, loadCommands } entries in ${CLI_CATALOG_FILE}`,
    );
    return problems;
  }
  const seenApps = new Set<string>();
  const seenPkgDirs = new Map<string, string>();
  const registeredPkgDirs = new Set<string>();
  for (const entry of entries) {
    let duplicateApp = false;
    if (!entry.app || entry.app.trim() === "") {
      problems.push(
        `[cli-catalog-sync] ${CLI_CATALOG_FILE}:${entry.line}:${entry.col} — APP_SPECS entry has missing or empty 'app' name\n  Fix: set a unique non-empty string 'app' name on every APP_SPECS entry in ${CLI_CATALOG_FILE}`,
      );
    } else if (seenApps.has(entry.app)) {
      duplicateApp = true;
      problems.push(
        `[cli-catalog-sync] ${CLI_CATALOG_FILE}:${entry.line}:${entry.col} — duplicate APP_SPECS entry for app '${entry.app}'\n  Fix: remove or rename the duplicate '${entry.app}' entry in ${CLI_CATALOG_FILE}`,
      );
    } else {
      seenApps.add(entry.app);
    }
    if (!entry.pkgDir || !entry.commandsPath) {
      problems.push(
        `[cli-catalog-sync] ${CLI_CATALOG_FILE}:${entry.line}:${entry.col} — APP_SPECS entry '${entry.app ?? "<unknown>"}' does not dynamically import a <pkg>/src/commands.ts module\n  Fix: set loadCommands: () => import("../../../<pkg>/src/commands.ts") in ${CLI_CATALOG_FILE}`,
      );
    } else if (!statSync(join(root, entry.commandsPath), { throwIfNoEntry: false })?.isFile()) {
      problems.push(
        `[cli-catalog-sync] ${CLI_CATALOG_FILE}:${entry.line}:${entry.col} — APP_SPECS entry '${entry.app ?? "<unknown>"}' points to missing '${entry.commandsPath}'\n  Fix: remove the dangling entry from ${CLI_CATALOG_FILE} or restore ${entry.commandsPath}`,
      );
    } else {
      registeredPkgDirs.add(entry.pkgDir);
      if (!duplicateApp) {
        const prevApp = seenPkgDirs.get(entry.pkgDir);
        if (prevApp !== undefined) {
          problems.push(
            `[cli-catalog-sync] ${CLI_CATALOG_FILE}:${entry.line}:${entry.col} — APP_SPECS entry '${entry.app ?? "<unknown>"}' duplicates commands module '${entry.commandsPath}' already registered by '${prevApp}'\n  Fix: point each APP_SPECS entry in ${CLI_CATALOG_FILE} to its own <pkg>/src/commands.ts module`,
          );
        } else {
          seenPkgDirs.set(entry.pkgDir, entry.app ?? "<unknown>");
        }
      }
    }
  }
  const commandPkgDirs: string[] = [];
  if (pkgFiles) {
    for (const [pkgDir, fileSet] of pkgFiles) {
      if (CLI_FIRST_EXEMPT_PKGS.has(pkgDir)) continue;
      const isCliApp = pkgDir.startsWith("market/") || pkgDir.startsWith("packages/app-") || pkgDir === "packages/upgrade";
      if (isCliApp && fileSet.has(`${pkgDir}/src/commands.ts`)) commandPkgDirs.push(pkgDir);
    }
  } else {
    for (const group of ["market", "packages"]) {
      const gPath = join(root, group);
      if (!statSync(gPath, { throwIfNoEntry: false })?.isDirectory()) continue;
      for (const name of readdirSync(gPath)) {
        const pkgDir = `${group}/${name}`;
        if (CLI_FIRST_EXEMPT_PKGS.has(pkgDir)) continue;
        const isCliApp = pkgDir.startsWith("market/") || pkgDir.startsWith("packages/app-") || pkgDir === "packages/upgrade";
        if (isCliApp && statSync(join(root, pkgDir, "src/commands.ts"), { throwIfNoEntry: false })?.isFile()) {
          commandPkgDirs.push(pkgDir);
        }
      }
    }
    commandPkgDirs.sort();
  }
  for (const pkgDir of commandPkgDirs) {
    if (!registeredPkgDirs.has(pkgDir)) {
      problems.push(
        `[cli-catalog-sync] ${pkgDir}: ${pkgDir}/src/commands.ts is not registered in ${CLI_CATALOG_FILE}\n  Fix: add an APP_SPECS entry with loadCommands: () => import("../../../${pkgDir}/src/commands.ts") in ${CLI_CATALOG_FILE}`,
      );
    }
  }
  return problems;
}

export interface CommandDocHit {
  readonly command: string;
  readonly kind: "missing-doc" | "empty-doc" | "stub-doc" | "missing-effect" | "invalid-effect";
  readonly doc?: string;
  readonly line: number;
  readonly col: number;
}

export interface CommandMetadataHit {
  readonly command: string;
  readonly kind: "missing-ret" | "missing-confirm";
  readonly line: number;
  readonly col: number;
}

export interface CommandMetadataDebtEntry {
  readonly missingRet?: readonly string[];
  readonly missingConfirm?: readonly string[];
}

export interface VolatileStartupCacheHit {
  readonly field: string;
  readonly line: number;
  readonly col: number;
}

const DESTRUCTIVE_COMMAND_NAME = /^(?:remove|delete|revoke|expel|takedown|withdraw)/i;

export const LEGACY_COMMAND_METADATA_DEBT: Readonly<Record<string, CommandMetadataDebtEntry>> = {
  "market/archive/src/commands.ts": { missingRet: ["design", "show"], missingConfirm: ["remove"] },
  "market/bulletin/src/commands.ts": { missingConfirm: ["takeDown"] },
  "market/card/src/commands.ts": { missingConfirm: ["remove"] },
  "market/curate/src/commands.ts": { missingConfirm: ["removePlace"] },
  "market/embassy/src/commands.ts": {
    missingConfirm: ["remove", "removeCustomProvider", "removeSocialEntity", "revokeGarden", "revokeInvite", "revokeQuota"],
  },
  "market/garden/src/commands.ts": { missingRet: ["loadTapeQuotes", "open"] },
  "market/poap/src/commands.ts": { missingConfirm: ["remove", "revoke"] },
  "market/role/src/commands.ts": { missingConfirm: ["removeBadge", "removeCohort", "revokeBadge"] },
  "market/spaces/src/commands.ts": { missingConfirm: ["removeSpace", "revokeBadge"] },
  "market/who/src/commands.ts": { missingConfirm: ["revokeGarden", "withdraw"] },
  "market/zutalk/src/commands.ts": { missingConfirm: ["revoke"] },
  "packages/app-hall/src/commands.ts": {
    missingRet: [
      "addCity",
      "cities",
      "current",
      "exportCity",
      "forgetCity",
      "leave",
      "quiet",
      "readSpace",
      "recover",
      "removeCity",
      "setAppEnabled",
      "switch",
      "uninstallApp",
      "updateApp",
    ],
  },
  "packages/app-log/src/commands.ts": { missingRet: ["export", "import", "inspect", "query", "transfer", "verify"] },
  "packages/app-passport/src/commands.ts": {
    missingRet: ["acceptReserved", "ask", "claimInvite", "code", "joinWith", "leave", "listVisas", "show", "take"],
  },
  "packages/app-push/src/commands.ts": { missingRet: ["inspect", "list", "publish", "release", "unpublish"] },
  "packages/app-services/src/commands.ts": {
    missingRet: ["choose", "clearPersonalAi", "configurePersonalAi", "deleteKey", "importEnv", "list", "setKey", "status"],
  },
  "packages/app-vault/src/commands.ts": {
    missingRet: ["clear", "exportReadable", "folder", "importCar", "inspect", "previewArchive", "status", "sync", "verify"],
  },
  "packages/app-workshop/src/commands.ts": {
    missingRet: ["disable", "enable", "install", "installed", "list", "remove", "setDefault", "setDesk", "setDown", "update", "visit"],
  },
  "packages/upgrade/src/commands.ts": { missingRet: ["checkName", "inspect", "migrate", "readKey", "setName", "status"] },
};

function returnedObjectExpression(fn: AstNode): AstNode | undefined {
  const body = unwrapExpr(fn.body);
  if (!body) return undefined;
  if (body.type === "ObjectExpression") return body;
  if (body.type !== "BlockStatement") return undefined;
  for (const raw of (body.body as unknown[] | undefined) ?? []) {
    const stmt = raw as AstNode | undefined;
    if (stmt?.type === "ReturnStatement") {
      const arg = unwrapExpr(stmt.argument);
      return arg?.type === "ObjectExpression" ? arg : undefined;
    }
  }
  return undefined;
}

interface ResolvedSpecValue {
  readonly expr: AstNode | undefined;
  readonly offset: number;
}

interface CollectedCommandSpec {
  readonly command: string;
  readonly fallbackOffset: number;
  readonly props: ReadonlyMap<string, ResolvedSpecValue>;
}

function paramIndexMap(fnNode: AstNode): Map<string, number> {
  const paramIdx = new Map<string, number>();
  const params = (fnNode.params as unknown[] | undefined) ?? [];
  for (let i = 0; i < params.length; i++) {
    const p = params[i] as AstNode | undefined;
    const id = p?.type === "AssignmentPattern" ? (p.left as AstNode | undefined) : p;
    if (id?.type === "Identifier" && typeof id.name === "string") paramIdx.set(id.name, i);
  }
  return paramIdx;
}

function collectDefinedCommandSpecs(text: string, path?: string): CollectedCommandSpec[] {
  const ast = safeParse(text, path);
  if (!ast) return [];
  const defineNames = new Set<string>(["defineCommands"]);
  for (const [local, info] of collectImportedBindings(ast)) {
    if (!info.typeOnly && info.imported === "defineCommands") defineNames.add(local);
  }
  const localObjects = new Map<string, AstNode>();
  const helpers = new Map<string, AstNode>();
  walkAst(ast, (node) => {
    if (node.type === "VariableDeclarator") {
      const id = node.id as AstNode | undefined;
      const init = unwrapExpr(node.init);
      if (id?.type === "Identifier" && typeof id.name === "string" && init) {
        if (init.type === "ObjectExpression") localObjects.set(id.name, init);
        else if (init.type === "ArrowFunctionExpression" || init.type === "FunctionExpression") helpers.set(id.name, init);
      }
    } else if (node.type === "FunctionDeclaration") {
      const id = node.id as AstNode | undefined;
      if (id?.type === "Identifier" && typeof id.name === "string") helpers.set(id.name, node);
    }
  });

  type ValueResolver = (expr: unknown) => ResolvedSpecValue;

  const collectSpecProps = (obj: AstNode, resolve: ValueResolver, seen: Set<AstNode>, out: Map<string, ResolvedSpecValue>): void => {
    if (seen.has(obj)) return;
    seen.add(obj);
    for (const raw of (obj.properties as unknown[] | undefined) ?? []) {
      const prop = raw as AstNode | undefined;
      if (!prop) continue;
      if (prop.type === "Property") {
        const key = objectPatternKeyName(prop);
        if (key) out.set(key, resolve(prop.value));
      } else if (prop.type === "SpreadElement") {
        const spreadArg = unwrapExpr(prop.argument);
        if (!spreadArg) continue;
        if (spreadArg.type === "ObjectExpression") {
          collectSpecProps(spreadArg, resolve, seen, out);
        } else if (spreadArg.type === "Identifier" && typeof spreadArg.name === "string") {
          const target = localObjects.get(spreadArg.name);
          if (target) collectSpecProps(target, resolve, seen, out);
        } else if (spreadArg.type === "CallExpression") {
          const fnCallee = unwrapExpr(spreadArg.callee);
          const fnName = fnCallee?.type === "Identifier" && typeof fnCallee.name === "string" ? fnCallee.name : undefined;
          const fnNode = fnName ? helpers.get(fnName) : undefined;
          const retObj = fnNode ? returnedObjectExpression(fnNode) : undefined;
          if (fnNode && retObj) {
            const pMap = paramIndexMap(fnNode);
            const cArgs = (spreadArg.arguments as unknown[] | undefined) ?? [];
            collectSpecProps(
              retObj,
              (expr) => {
                const inner = unwrapExpr(expr);
                const idx = inner?.type === "Identifier" && typeof inner.name === "string" ? pMap.get(inner.name) : undefined;
                if (idx !== undefined) {
                  const arg = unwrapExpr(cArgs[idx]);
                  return { expr: arg, offset: arg?.start ?? spreadArg.start };
                }
                return { expr: inner, offset: spreadArg.start };
              },
              seen,
              out,
            );
          }
        }
      }
    }
  };

  const results: CollectedCommandSpec[] = [];
  const collectFromMapObj = (mapObj: AstNode, seenObj: Set<AstNode>): void => {
    if (seenObj.has(mapObj)) return;
    seenObj.add(mapObj);
    for (const raw of (mapObj.properties as unknown[] | undefined) ?? []) {
      const prop = raw as AstNode | undefined;
      if (!prop) continue;
      if (prop.type === "SpreadElement") {
        const spreadArg = unwrapExpr(prop.argument);
        if (spreadArg?.type === "ObjectExpression") {
          collectFromMapObj(spreadArg, seenObj);
        } else if (spreadArg?.type === "Identifier" && typeof spreadArg.name === "string") {
          const target = localObjects.get(spreadArg.name);
          if (target) collectFromMapObj(target, seenObj);
        }
        continue;
      }
      if (prop.type !== "Property") continue;
      const command = objectPatternKeyName(prop) ?? "<anonymous>";
      const val = unwrapExpr(prop.value);
      if (!val) continue;
      const props = new Map<string, ResolvedSpecValue>();
      if (val.type === "ObjectExpression") {
        collectSpecProps(
          val,
          (expr) => {
            const inner = unwrapExpr(expr);
            return { expr: inner, offset: inner?.start ?? prop.start };
          },
          new Set(),
          props,
        );
        results.push({ command, fallbackOffset: prop.start, props });
      } else if (val.type === "CallExpression") {
        const helperCallee = unwrapExpr(val.callee);
        const helperName = helperCallee?.type === "Identifier" && typeof helperCallee.name === "string" ? helperCallee.name : undefined;
        const helperFn = helperName ? helpers.get(helperName) : undefined;
        const retObj = helperFn ? returnedObjectExpression(helperFn) : undefined;
        if (helperFn && retObj) {
          const pMap = paramIndexMap(helperFn);
          const callArgs = (val.arguments as unknown[] | undefined) ?? [];
          collectSpecProps(
            retObj,
            (expr) => {
              const inner = unwrapExpr(expr);
              const idx = inner?.type === "Identifier" && typeof inner.name === "string" ? pMap.get(inner.name) : undefined;
              if (idx !== undefined) {
                const arg = unwrapExpr(callArgs[idx]);
                return { expr: arg, offset: arg?.start ?? val.start };
              }
              return { expr: inner, offset: val.start };
            },
            new Set(),
            props,
          );
          results.push({ command, fallbackOffset: val.start, props });
          continue;
        }
        const firstArg = unwrapExpr((val.arguments as unknown[] | undefined)?.[0]);
        if (firstArg?.type === "ObjectExpression") {
          collectSpecProps(
            firstArg,
            (expr) => {
              const inner = unwrapExpr(expr);
              return { expr: inner, offset: inner?.start ?? firstArg.start };
            },
            new Set(),
            props,
          );
          results.push({ command, fallbackOffset: firstArg.start, props });
        }
      }
    }
  };

  walkAst(ast, (node) => {
    if (node.type !== "CallExpression") return;
    const callee = unwrapExpr(node.callee);
    if (callee?.type !== "Identifier" || !defineNames.has(callee.name as string)) return;
    const rawArg = unwrapExpr((node.arguments as unknown[] | undefined)?.[0]);
    const specArg =
      rawArg?.type === "ObjectExpression"
        ? rawArg
        : rawArg?.type === "Identifier" && typeof rawArg.name === "string"
          ? localObjects.get(rawArg.name)
          : undefined;
    if (specArg?.type !== "ObjectExpression") return;
    collectFromMapObj(specArg, new Set());
  });

  return results;
}

export function findCommandDocViolations(text: string, path?: string): CommandDocHit[] {
  const hits: CommandDocHit[] = [];
  const pushHit = (command: string, kind: CommandDocHit["kind"], offset: number, doc?: string): void => {
    const loc = lineColOf(text, offset);
    hits.push({ command, kind, ...(doc !== undefined ? { doc } : {}), line: loc.line, col: loc.col });
  };

  for (const spec of collectDefinedCommandSpecs(text, path)) {
    const docVal = spec.props.get("doc");
    if (!docVal) {
      pushHit(spec.command, "missing-doc", spec.fallbackOffset);
    } else if (!docVal.expr) {
      pushHit(spec.command, "missing-doc", docVal.offset);
    } else {
      const val = staticStringValue(docVal.expr);
      if (val === undefined || val.trim() === "") {
        pushHit(spec.command, "empty-doc", docVal.offset);
      } else {
        const trimmed = val.trim();
        if (trimmed.length < 12 || trimmed.split(/\s+/).length < 3) {
          pushHit(spec.command, "stub-doc", docVal.offset, trimmed);
        }
      }
    }
    const effectVal = spec.props.get("effect");
    if (!effectVal) {
      pushHit(spec.command, "missing-effect", spec.fallbackOffset);
    } else if (!effectVal.expr) {
      pushHit(spec.command, "missing-effect", effectVal.offset);
    } else {
      const val = staticStringValue(effectVal.expr);
      if (val !== "read" && val !== "draft" && val !== "write") {
        pushHit(spec.command, "invalid-effect", effectVal.offset);
      }
    }
  }

  return hits;
}

export function findCommandMetadataViolations(text: string, path?: string): CommandMetadataHit[] {
  const hits: CommandMetadataHit[] = [];
  for (const spec of collectDefinedCommandSpecs(text, path)) {
    const retVal = spec.props.get("ret");
    const isUndefinedRet = !retVal?.expr || (retVal.expr.type === "Identifier" && retVal.expr.name === "undefined");
    if (isUndefinedRet) {
      const loc = lineColOf(text, spec.fallbackOffset);
      hits.push({ command: spec.command, kind: "missing-ret", line: loc.line, col: loc.col });
    }
    const effectVal = spec.props.get("effect");
    const effect = effectVal?.expr ? staticStringValue(effectVal.expr) : undefined;
    if (effect === "write" && DESTRUCTIVE_COMMAND_NAME.test(spec.command)) {
      const confirmVal = spec.props.get("confirm");
      const expr = confirmVal?.expr;
      const hasConfirm =
        expr !== undefined &&
        !(expr.type === "Literal" && (expr.value === false || expr.value === null)) &&
        !(expr.type === "Identifier" && expr.name === "undefined");
      if (!hasConfirm) {
        const loc = lineColOf(text, spec.fallbackOffset);
        hits.push({ command: spec.command, kind: "missing-confirm", line: loc.line, col: loc.col });
      }
    }
  }
  return hits;
}

export function checkCommandMetadataDebtShrink(
  current: Readonly<Record<string, CommandMetadataDebtEntry>>,
  previous: Readonly<Record<string, CommandMetadataDebtEntry>>,
): string[] {
  const problems: string[] = [];
  for (const [file, entry] of Object.entries(current)) {
    const prev = previous[file];
    if (!prev) {
      problems.push(
        `[command-metadata-ratchet] ${file} added to LEGACY_COMMAND_METADATA_DEBT; legacy debt baseline may only shrink toward zero`,
      );
      continue;
    }
    const prevRet = new Set(prev.missingRet ?? []);
    for (const cmd of entry.missingRet ?? []) {
      if (!prevRet.has(cmd)) {
        problems.push(`[command-metadata-ratchet] ${file}: command '${cmd}' added to missingRet; the ratchet only shrinks`);
      }
    }
    const prevConfirm = new Set(prev.missingConfirm ?? []);
    for (const cmd of entry.missingConfirm ?? []) {
      if (!prevConfirm.has(cmd)) {
        problems.push(`[command-metadata-ratchet] ${file}: command '${cmd}' added to missingConfirm; the ratchet only shrinks`);
      }
    }
  }
  return problems;
}

function typeContainsVolatileRef(node: AstNode | undefined, volatileNames: ReadonlySet<string>): boolean {
  if (!node) return false;
  let found = false;
  walkAst(node, (n) => {
    if (found || n.type !== "TSTypeReference") return;
    const name = typeRefName(n);
    if (name && volatileNames.has(name)) found = true;
  });
  return found;
}

function collectLiteralVolatileFields(typeLiteral: AstNode, volatileNames: ReadonlySet<string>, out: Set<string>): void {
  const members = (typeLiteral.members as unknown[] | undefined) ?? (typeLiteral.body as unknown[] | undefined) ?? [];
  for (const raw of members) {
    const member = raw as AstNode | undefined;
    if (member?.type !== "TSPropertySignature") continue;
    const key = memberKeyName(member);
    if (!key) continue;
    const ann = (member.typeAnnotation as AstNode | undefined)?.typeAnnotation as AstNode | undefined;
    if (typeContainsVolatileRef(ann, volatileNames)) out.add(key);
  }
}

function collectTypeRefTargetNames(node: AstNode | undefined, out: Set<string>): void {
  if (!node) return;
  walkAst(node, (n) => {
    if (n.type !== "TSTypeReference") return;
    const name = typeRefName(n);
    if (name && name !== "LiveFields" && name !== "Partial" && name !== "Readonly" && name !== "Required") {
      out.add(name);
    }
  });
}

function findApplyFunctionNodes(ast: AstNode): AstNode[] {
  const fns: AstNode[] = [];
  const checkDeclarator = (decl: AstNode): void => {
    const id = decl.id as AstNode | undefined;
    const init = unwrapExpr(decl.init);
    if (
      id?.type === "Identifier" &&
      id.name === "apply" &&
      init &&
      (init.type === "FunctionExpression" || init.type === "ArrowFunctionExpression")
    ) {
      fns.push(init);
    }
  };
  for (const raw of (ast.body as unknown[] | undefined) ?? []) {
    const stmt = raw as AstNode | undefined;
    if (!stmt) continue;
    const inner = stmt.type === "ExportNamedDeclaration" ? (stmt.declaration as AstNode | undefined) : stmt;
    if (inner?.type === "FunctionDeclaration") {
      const id = inner.id as AstNode | undefined;
      if (id?.type === "Identifier" && id.name === "apply") fns.push(inner);
    } else if (inner?.type === "VariableDeclaration") {
      for (const d of (inner.declarations as unknown[] | undefined) ?? []) {
        if (d) checkDeclarator(d as AstNode);
      }
    } else if (stmt.type === "ExportDefaultDeclaration") {
      const def = unwrapExpr(stmt.declaration);
      if (def?.type === "ObjectExpression") {
        for (const pRaw of (def.properties as unknown[] | undefined) ?? []) {
          const p = pRaw as AstNode | undefined;
          if (p?.type !== "Property" || objectPatternKeyName(p) !== "apply") continue;
          const v = unwrapExpr(p.value);
          if (v && (v.type === "FunctionExpression" || v.type === "ArrowFunctionExpression")) fns.push(v);
        }
      }
    }
  }
  return fns;
}

export function findVolatileStartupCache(text: string, path?: string): VolatileStartupCacheHit[] {
  if ((!text.includes("Volatile") && !text.includes("volatile")) || !text.includes("apply")) return [];
  const ast = safeParse(text, path);
  if (!ast) return [];
  const imports = collectImportedBindings(ast);
  const volatileTypeNames = new Set<string>(["Volatile"]);
  const fieldsFnNames = new Set<string>(["fields"]);
  const fieldObjNames = new Set<string>(["field"]);
  const volatileFnNames = new Set<string>();
  for (const [local, info] of imports) {
    if (info.imported === "Volatile") volatileTypeNames.add(local);
    if (!info.typeOnly && info.imported === "fields") fieldsFnNames.add(local);
    if (!info.typeOnly && info.imported === "field") fieldObjNames.add(local);
    if (!info.typeOnly && info.imported === "volatile") volatileFnNames.add(local);
  }

  walkAst(ast, (node) => {
    if (node.type !== "VariableDeclarator" || !node.init) return;
    const init = unwrapExpr(node.init);
    const id = node.id as AstNode | undefined;
    if (
      id?.type === "Identifier" &&
      typeof id.name === "string" &&
      init?.type === "MemberExpression" &&
      memberPropName(init) === "volatile"
    ) {
      const base = unwrapExpr(init.object);
      if (base?.type === "Identifier" && fieldObjNames.has(base.name as string)) {
        volatileFnNames.add(id.name);
      }
    } else if (id?.type === "ObjectPattern" && init?.type === "Identifier" && fieldObjNames.has(init.name as string)) {
      for (const raw of (id.properties as unknown[] | undefined) ?? []) {
        const prop = raw as AstNode | undefined;
        if (prop && objectPatternKeyName(prop) === "volatile") {
          for (const bound of patternBoundNames(prop.value)) volatileFnNames.add(bound);
        }
      }
    }
  });

  const isVolatileBuilderCall = (expr: AstNode | undefined): boolean => {
    if (expr?.type !== "CallExpression") return false;
    const callee = unwrapExpr(expr.callee);
    if (callee?.type === "Identifier" && volatileFnNames.has(callee.name as string)) return true;
    if (callee?.type === "MemberExpression" && memberPropName(callee) === "volatile") {
      const base = unwrapExpr(callee.object);
      return Boolean(base?.type === "Identifier" && fieldObjNames.has(base.name as string));
    }
    return false;
  };

  const typeVolatileFields = new Map<string, Set<string>>();
  const allTypedVolatileFields = new Set<string>();
  const schemaVolatileFields = new Set<string>();

  for (const raw of (ast.body as unknown[] | undefined) ?? []) {
    const stmt = raw as AstNode | undefined;
    const decl = stmt?.type === "ExportNamedDeclaration" ? (stmt.declaration as AstNode | undefined) : stmt;
    if (decl?.type === "TSInterfaceDeclaration") {
      const id = decl.id as AstNode | undefined;
      if (id?.type === "Identifier" && typeof id.name === "string") {
        const set = new Set<string>();
        const bodyNode = decl.body as AstNode | undefined;
        if (bodyNode) collectLiteralVolatileFields(bodyNode, volatileTypeNames, set);
        typeVolatileFields.set(id.name, set);
        for (const f of set) allTypedVolatileFields.add(f);
      }
    } else if (decl?.type === "TSTypeAliasDeclaration") {
      const id = decl.id as AstNode | undefined;
      if (id?.type === "Identifier" && typeof id.name === "string") {
        const set = new Set<string>();
        const ann = decl.typeAnnotation as AstNode | undefined;
        if (ann) {
          walkAst(ann, (n) => {
            if (n.type === "TSTypeLiteral") collectLiteralVolatileFields(n, volatileTypeNames, set);
          });
        }
        typeVolatileFields.set(id.name, set);
        for (const f of set) allTypedVolatileFields.add(f);
      }
    }
  }

  walkAst(ast, (node) => {
    if (node.type !== "CallExpression") return;
    const callee = unwrapExpr(node.callee);
    if (callee?.type !== "Identifier" || !fieldsFnNames.has(callee.name as string)) return;
    const shapeArg = unwrapExpr((node.arguments as unknown[] | undefined)?.[0]);
    if (shapeArg?.type !== "ObjectExpression") return;
    for (const rawProp of (shapeArg.properties as unknown[] | undefined) ?? []) {
      const prop = rawProp as AstNode | undefined;
      if (prop?.type !== "Property") continue;
      const key = objectPatternKeyName(prop);
      if (key && isVolatileBuilderCall(unwrapExpr(prop.value))) {
        schemaVolatileFields.add(key);
      }
    }
  });

  const hits: VolatileStartupCacheHit[] = [];
  const recorded = new Set<string>();
  const recordHit = (fieldName: string, offset: number): void => {
    const loc = lineColOf(text, offset);
    const k = `${loc.line}:${loc.col}:${fieldName}`;
    if (recorded.has(k)) return;
    recorded.add(k);
    hits.push({ field: fieldName, line: loc.line, col: loc.col });
  };

  for (const applyFn of findApplyFunctionNodes(ast)) {
    const params = (applyFn.params as unknown[] | undefined) ?? [];
    if (params.length < 2) continue;
    const rawParam = params[1] as AstNode | undefined;
    if (!rawParam) continue;
    const paramPattern = rawParam.type === "AssignmentPattern" ? (rawParam.left as AstNode | undefined) : rawParam;
    if (!paramPattern) continue;

    const targetFields = new Set<string>(schemaVolatileFields);
    const typeAnn = (rawParam.typeAnnotation ?? paramPattern.typeAnnotation) as AstNode | undefined;
    if (typeAnn) {
      walkAst(typeAnn, (n) => {
        if (n.type === "TSTypeLiteral") collectLiteralVolatileFields(n, volatileTypeNames, targetFields);
      });
      const refs = new Set<string>();
      collectTypeRefTargetNames(typeAnn, refs);
      let matchedNamedType = false;
      for (const refName of refs) {
        const known = typeVolatileFields.get(refName);
        if (known !== undefined) {
          matchedNamedType = true;
          for (const f of known) targetFields.add(f);
        }
      }
      if (!matchedNamedType && targetFields.size === 0) {
        for (const f of allTypedVolatileFields) targetFields.add(f);
      }
    } else {
      for (const f of allTypedVolatileFields) targetFields.add(f);
    }

    if (targetFields.size === 0) continue;

    const configAliases = new Set<string>();
    const handleAliases = new Map<string, string>();
    if (paramPattern.type === "Identifier" && typeof paramPattern.name === "string") {
      configAliases.add(paramPattern.name);
    } else if (paramPattern.type === "ObjectPattern") {
      for (const rawProp of (paramPattern.properties as unknown[] | undefined) ?? []) {
        const prop = rawProp as AstNode | undefined;
        if (prop?.type !== "Property") continue;
        const fieldName = objectPatternKeyName(prop);
        if (!fieldName || !targetFields.has(fieldName)) continue;
        for (const bound of patternBoundNames(prop.value)) {
          handleAliases.set(bound, fieldName);
        }
      }
    }

    const visitTopLevel = (node: AstNode): void => {
      if (
        node.type === "FunctionDeclaration" ||
        node.type === "FunctionExpression" ||
        node.type === "ArrowFunctionExpression" ||
        node.type === "ClassDeclaration" ||
        node.type === "ClassExpression"
      ) {
        return;
      }

      if (node.type === "CallExpression") {
        const callArgs = (node.arguments as unknown[] | undefined) ?? [];
        const callee = unwrapExpr(node.callee);
        if (callArgs.length === 0 && callee?.type === "MemberExpression" && memberPropName(callee) === "get") {
          const recv = unwrapExpr(callee.object);
          if (recv?.type === "Identifier" && typeof recv.name === "string") {
            const fieldName = handleAliases.get(recv.name);
            if (fieldName !== undefined) recordHit(fieldName, node.start);
          } else if (recv?.type === "MemberExpression") {
            const base = unwrapExpr(recv.object);
            const fieldName = memberPropName(recv);
            if (base?.type === "Identifier" && configAliases.has(base.name as string) && fieldName && targetFields.has(fieldName)) {
              recordHit(fieldName, node.start);
            }
          }
        }
      }

      for (const key in node) {
        if (key === "type" || key === "start" || key === "end") continue;
        const val = node[key];
        if (val === null || val === undefined || typeof val !== "object") continue;
        if (Array.isArray(val)) {
          for (const item of val) {
            if (item && typeof item === "object" && typeof (item as { type?: unknown }).type === "string") {
              visitTopLevel(item as AstNode);
            }
          }
        } else if (typeof (val as { type?: unknown }).type === "string") {
          visitTopLevel(val as AstNode);
        }
      }

      if (node.type === "VariableDeclarator") {
        const id = node.id as AstNode | undefined;
        const init = unwrapExpr(node.init);
        if (id?.type === "Identifier" && typeof id.name === "string") {
          configAliases.delete(id.name);
          handleAliases.delete(id.name);
          if (init?.type === "Identifier" && configAliases.has(init.name as string)) {
            configAliases.add(id.name);
          } else if (init?.type === "Identifier" && handleAliases.has(init.name as string)) {
            const fieldName = handleAliases.get(init.name as string);
            if (fieldName !== undefined) handleAliases.set(id.name, fieldName);
          } else if (init?.type === "MemberExpression") {
            const base = unwrapExpr(init.object);
            const fieldName = memberPropName(init);
            if (base?.type === "Identifier" && configAliases.has(base.name as string) && fieldName && targetFields.has(fieldName)) {
              handleAliases.set(id.name, fieldName);
            }
          }
        } else if (id?.type === "ObjectPattern" && init?.type === "Identifier" && configAliases.has(init.name as string)) {
          for (const rawProp of (id.properties as unknown[] | undefined) ?? []) {
            const prop = rawProp as AstNode | undefined;
            if (prop?.type !== "Property") continue;
            const fieldName = objectPatternKeyName(prop);
            if (!fieldName || !targetFields.has(fieldName)) continue;
            for (const bound of patternBoundNames(prop.value)) {
              handleAliases.set(bound, fieldName);
            }
          }
        }
      }
    };

    const body = applyFn.body as AstNode | undefined;
    if (body) visitTopLevel(body);
  }

  return hits;
}
const CLIENT_ENTRY_EXPORTS: ReadonlySet<string> = new Set(["name", "inject", "Config", "apply"]);
const ALLOWED_SETTLED_RECEIVERS: ReadonlySet<string> = new Set(["city", "services", "cities"]);
const INLINE_UNIT_CALLEES: ReadonlySet<string> = new Set(["sliceUnit", "allUnit"]);
const GENERIC_UNIT_PARAMS: ReadonlySet<string> = new Set(["unit", "u", "sliceUnit", "allUnit"]);
const AMBIENT_GLOBALS: ReadonlySet<string> = new Set([
  "fetch",
  "indexedDB",
  "document",
  "localStorage",
  "sessionStorage",
  "crypto",
  "setTimeout",
  "setInterval",
]);
const GLOBAL_ROOTS: ReadonlySet<string> = new Set(["globalThis", "window", "self"]);
const TS_EXPR_WRAPPERS: ReadonlySet<string> = new Set([
  "TSAsExpression",
  "TSTypeAssertion",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSInstantiationExpression",
]);

export interface MarketAmbientHit {
  readonly target:
    | "fetch"
    | "indexedDB"
    | "document"
    | "localStorage"
    | "sessionStorage"
    | "crypto"
    | "setTimeout"
    | "setInterval"
    | "navigator.storage"
    | "Date.now"
    | "Math.random";
  readonly line: number;
  readonly col: number;
}

export interface ExplicitExempt {
  readonly file: string;
  readonly rule: "domain-watch" | "as-unknown";
  readonly max?: number;
  readonly why: string;
}

interface SourceFile {
  readonly path: string;
  readonly pkgDir: string;
  readonly pkgName: string;
  readonly text: string;
}

const SKIP = new Set(["node_modules", "dist", "test", "l10n", "vendor"]);

function safeParse(text: string, path?: string): AstNode | null {
  try {
    return parseModule(text, path);
  } catch {
    return null;
  }
}

function readPkgName(root: string, pkgDir: string): string {
  try {
    const pkg = JSON.parse(readFileSync(join(root, pkgDir, "package.json"), "utf8")) as { name?: string };
    return pkg.name ?? pkgDir;
  } catch {
    return pkgDir;
  }
}

function collectSources(root: string, pkgDir: string, pkgName: string, relDir: string, out: SourceFile[]): void {
  const full = join(root, relDir);
  if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const name of readdirSync(full)) {
    if (SKIP.has(name)) continue;
    const rel = `${relDir}/${name}`;
    const st = statSync(join(root, rel));
    if (st.isDirectory()) collectSources(root, pkgDir, pkgName, rel, out);
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) {
      out.push({ path: rel, pkgDir, pkgName, text: readFileSync(join(root, rel), "utf8") });
    }
  }
}

function allSources(root: string): SourceFile[] {
  const out: SourceFile[] = [];
  for (const group of ["apps", "packages", "packages/client", "market"]) {
    const gPath = join(root, group);
    if (!statSync(gPath, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const name of readdirSync(gPath)) {
      const pkgDir = `${group}/${name}`;
      if (!statSync(join(root, pkgDir, "src"), { throwIfNoEntry: false })?.isDirectory()) continue;
      collectSources(root, pkgDir, readPkgName(root, pkgDir), `${pkgDir}/src`, out);
    }
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function readPackageTestFiles(root: string, pkgDir: string): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  const walk = (relDir: string): void => {
    const full = join(root, relDir);
    if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) return;
    for (const name of readdirSync(full)) {
      const rel = `${relDir}/${name}`;
      const st = statSync(join(root, rel));
      if (st.isDirectory()) walk(rel);
      else if (/\.(ts|tsx)$/.test(name)) out.push({ path: rel, text: readFileSync(join(root, rel), "utf8") });
    }
  };
  walk(`${pkgDir}/test`);
  return out;
}

export function countAsUnknown(text: string, path?: string): number {
  const ast = safeParse(text, path);
  if (!ast) return 0;
  let count = 0;
  walkAst(ast, (node) => {
    if (node.type !== "TSAsExpression" && node.type !== "TSTypeAssertion") return;
    const ann = node.typeAnnotation as AstNode | undefined;
    if (ann?.type === "TSUnknownKeyword") count += 1;
  });
  return count;
}

export function countUnsafeCasts(text: string, path?: string): { any: number; never: number } {
  const ast = safeParse(text, path);
  if (!ast) return { any: 0, never: 0 };
  let any = 0;
  let never = 0;
  walkAst(ast, (node) => {
    if (node.type !== "TSAsExpression" && node.type !== "TSTypeAssertion") return;
    const ann = node.typeAnnotation as AstNode | undefined;
    if (ann?.type === "TSAnyKeyword") any += 1;
    else if (ann?.type === "TSNeverKeyword") never += 1;
  });
  return { any, never };
}

function isStoreTarget(node: unknown): boolean {
  const inner = unwrapExpr(node);
  if (!inner) return false;
  if (inner.type === "Identifier" && inner.name === "store") return true;
  if (inner.type === "MemberExpression" && memberPropName(inner) === "store") return true;
  return false;
}

export function hasDomainWatch(text: string, path?: string): boolean {
  const ast = safeParse(text, path);
  if (!ast) return false;
  let hit = false;
  walkAst(ast, (node) => {
    if (hit || node.type !== "CallExpression") return;
    const callee = unwrapExpr(node.callee);
    if (callee?.type !== "MemberExpression") return;
    const prop = memberPropName(callee);
    if (prop === "watch" && isStoreTarget(callee.object)) {
      hit = true;
      return;
    }
    if (prop === "on") {
      const eventName = staticStringValue((node.arguments as unknown[] | undefined)?.[0]);
      if (eventName === "store/changed" || eventName === "store/batch") hit = true;
    }
  });
  return hit;
}

export function hasProjectionSettledCall(text: string, path?: string): boolean {
  const ast = safeParse(text, path);
  if (!ast) return false;
  let hit = false;
  walkAst(ast, (node) => {
    if (hit || node.type !== "CallExpression") return;
    const callee = unwrapExpr(node.callee);
    if (callee?.type !== "MemberExpression" || memberPropName(callee) !== "settled") return;
    const receiver = unwrapExpr(callee.object);
    if (!receiver) return;
    if (receiver.type === "Identifier" && ALLOWED_SETTLED_RECEIVERS.has(receiver.name as string)) return;
    if (receiver.type === "MemberExpression") {
      const recvProp = memberPropName(receiver);
      if (recvProp && ALLOWED_SETTLED_RECEIVERS.has(recvProp)) return;
    }
    hit = true;
  });
  return hit;
}

function inSpan(node: AstNode, span: unknown): boolean {
  const target = span as AstNode | undefined;
  return Boolean(target && node.start >= target.start && node.end <= target.end);
}

function isInTypePosition(node: AstNode, ancestors: readonly AstNode[]): boolean {
  for (const anc of ancestors) {
    if (anc.type === "ImportDeclaration" && anc.importKind === "type") return true;
    if (anc.type === "ImportSpecifier" && anc.importKind === "type") return true;
    if (!anc.type.startsWith("TS")) continue;
    if (!TS_EXPR_WRAPPERS.has(anc.type)) return true;
    if (inSpan(node, anc.typeAnnotation) || inSpan(node, anc.typeArguments)) return true;
  }
  return false;
}

function collectScopeBindings(scope: AstNode, out: Set<string>): void {
  const params = (scope.params as unknown[] | undefined) ?? [];
  for (const p of params) {
    for (const n of patternBoundNames(p, [])) out.add(n);
  }
  if (scope.type === "CatchClause" && scope.param) {
    for (const n of patternBoundNames(scope.param, [])) out.add(n);
  }
  if ((scope.type === "FunctionExpression" || scope.type === "ClassExpression") && scope.id) {
    const id = scope.id as AstNode;
    if (typeof id.name === "string") out.add(id.name);
  }
  if ((scope.type === "ForStatement" || scope.type === "ForInStatement" || scope.type === "ForOfStatement") && scope.init) {
    const init = scope.init as AstNode;
    if (init.type === "VariableDeclaration") {
      for (const d of (init.declarations as unknown[] | undefined) ?? []) {
        for (const n of patternBoundNames((d as AstNode | undefined)?.id, [])) out.add(n);
      }
    }
  }
  if ((scope.type === "ForInStatement" || scope.type === "ForOfStatement") && scope.left) {
    const left = scope.left as AstNode;
    if (left.type === "VariableDeclaration") {
      for (const d of (left.declarations as unknown[] | undefined) ?? []) {
        for (const n of patternBoundNames((d as AstNode | undefined)?.id, [])) out.add(n);
      }
    }
  }
  const stmts = (scope.body as unknown[] | undefined) ?? [];
  if (!Array.isArray(stmts)) return;
  for (const raw of stmts) {
    const stmt = raw as AstNode | undefined;
    if (!stmt) continue;
    if ((stmt.type === "FunctionDeclaration" || stmt.type === "ClassDeclaration") && stmt.id) {
      const id = stmt.id as AstNode;
      if (typeof id.name === "string") out.add(id.name);
    } else if (stmt.type === "VariableDeclaration") {
      for (const d of (stmt.declarations as unknown[] | undefined) ?? []) {
        for (const n of patternBoundNames((d as AstNode | undefined)?.id, [])) out.add(n);
      }
    }
  }
}

function boundNamesAt(program: AstNode, ancestors: readonly AstNode[], imported: ReadonlySet<string>): Set<string> {
  const out = new Set<string>(imported);
  collectScopeBindings(program, out);
  for (const anc of ancestors) {
    if (
      anc.type === "BlockStatement" ||
      anc.type === "FunctionDeclaration" ||
      anc.type === "FunctionExpression" ||
      anc.type === "ArrowFunctionExpression" ||
      anc.type === "CatchClause" ||
      anc.type === "ForStatement" ||
      anc.type === "ForInStatement" ||
      anc.type === "ForOfStatement" ||
      anc.type === "ClassExpression"
    ) {
      collectScopeBindings(anc, out);
    }
  }
  return out;
}

function isPatternBindingIdentifier(node: AstNode, ancestors: readonly AstNode[]): boolean {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (!anc) continue;
    if (anc.type === "AssignmentPattern") {
      if (inSpan(node, anc.right)) return false;
      return inSpan(node, anc.left);
    }
    if (anc.type === "Property" && ancestors[i - 1]?.type === "ObjectPattern") {
      if (anc.computed && inSpan(node, anc.key)) return false;
      return true;
    }
    if (anc.type === "VariableDeclarator" && inSpan(node, anc.id)) return true;
    if (
      (anc.type === "FunctionDeclaration" || anc.type === "FunctionExpression" || anc.type === "ArrowFunctionExpression") &&
      ((anc.id && inSpan(node, anc.id)) || ((anc.params as AstNode[] | undefined) ?? []).some((p) => inSpan(node, p)))
    ) {
      return true;
    }
    if ((anc.type === "ClassDeclaration" || anc.type === "ClassExpression") && anc.id && inSpan(node, anc.id)) return true;
    if (anc.type === "CatchClause" && anc.param && inSpan(node, anc.param)) return true;
    if (
      anc.type === "ImportSpecifier" ||
      anc.type === "ImportDefaultSpecifier" ||
      anc.type === "ImportNamespaceSpecifier" ||
      (anc.type === "ExportSpecifier" && Boolean(ancestors[i - 1]?.source))
    ) {
      return true;
    }
  }
  const parent = ancestors.at(-1);
  if (!parent) return false;
  if (parent.type === "MemberExpression" && parent.property === node && !parent.computed) return true;
  if (parent.type === "Property" && parent.key === node && !parent.computed && !parent.shorthand) return true;
  if ((parent.type === "MethodDefinition" || parent.type === "PropertyDefinition") && parent.key === node && !parent.computed) return true;
  if (
    (parent.type === "LabeledStatement" || parent.type === "BreakStatement" || parent.type === "ContinueStatement") &&
    parent.label === node
  ) {
    return true;
  }
  return false;
}

function isGlobalRootExpr(node: unknown, shadowed: ReadonlySet<string>): boolean {
  const inner = unwrapExpr(node);
  return Boolean(inner?.type === "Identifier" && GLOBAL_ROOTS.has(inner.name as string) && !shadowed.has(inner.name as string));
}

function isNavigatorExpr(node: unknown, shadowed: ReadonlySet<string>): boolean {
  const inner = unwrapExpr(node);
  if (!inner) return false;
  if (inner.type === "Identifier" && inner.name === "navigator" && !shadowed.has("navigator")) return true;
  if (inner.type === "MemberExpression" && memberPropName(inner) === "navigator" && isGlobalRootExpr(inner.object, shadowed)) {
    return true;
  }
  return false;
}

function objectPatternKeyName(prop: AstNode): string | undefined {
  if (prop.type !== "Property") return undefined;
  const key = prop.key as AstNode | undefined;
  if (!key) return undefined;
  if (!prop.computed && key.type === "Identifier" && typeof key.name === "string") return key.name;
  return staticStringValue(key);
}

export interface BareDateNowHit {
  readonly line: number;
  readonly col: number;
}

function isDateObjectExpr(node: unknown, shadowed: ReadonlySet<string>): boolean {
  const inner = unwrapExpr(node);
  if (!inner) return false;
  if (inner.type === "Identifier" && inner.name === "Date" && !shadowed.has("Date")) return true;
  return inner.type === "MemberExpression" && memberPropName(inner) === "Date" && isGlobalRootExpr(inner.object, shadowed);
}

export function findBareDateNow(text: string, path?: string): BareDateNowHit[] {
  const ast = safeParse(text, path);
  if (!ast) return [];
  const imported = new Set<string>();
  for (const [local, info] of collectImportedBindings(ast)) {
    if (!info.typeOnly) imported.add(local);
  }
  const hits: BareDateNowHit[] = [];
  const recorded = new Set<string>();
  const addHit = (offset: number): void => {
    const loc = lineColOf(text, offset);
    const key = `${loc.line}:${loc.col}`;
    if (recorded.has(key)) return;
    recorded.add(key);
    hits.push({ line: loc.line, col: loc.col });
  };

  walkAst(ast, (node, ancestors) => {
    if (isInTypePosition(node, ancestors)) return;
    if (node.type === "MemberExpression") {
      if (memberPropName(node) !== "now") return;
      const shadowed = boundNamesAt(ast, ancestors, imported);
      if (isDateObjectExpr(node.object, shadowed)) addHit(node.start);
      return;
    }
    if (node.type === "VariableDeclarator") {
      const id = node.id as AstNode | undefined;
      if (id?.type !== "ObjectPattern" || !node.init) return;
      const shadowed = boundNamesAt(ast, ancestors, imported);
      if (!isDateObjectExpr(node.init, shadowed)) return;
      for (const raw of (id.properties as unknown[] | undefined) ?? []) {
        const prop = raw as AstNode | undefined;
        if (prop && objectPatternKeyName(prop) === "now") addHit(prop.start);
      }
    }
  });
  return hits;
}

export function findMarketAmbientAccess(text: string, path?: string): MarketAmbientHit[] {
  const ast = safeParse(text, path);
  if (!ast) return [];
  const imported = new Set<string>();
  for (const [local, info] of collectImportedBindings(ast)) {
    if (!info.typeOnly) imported.add(local);
  }
  const hits: MarketAmbientHit[] = [];
  const recorded = new Set<string>();
  const addHit = (target: MarketAmbientHit["target"], offset: number): void => {
    const loc = lineColOf(text, offset);
    const key = `${loc.line}:${loc.col}:${target}`;
    if (recorded.has(key)) return;
    recorded.add(key);
    hits.push({ target, line: loc.line, col: loc.col });
  };

  walkAst(ast, (node, ancestors) => {
    if (isInTypePosition(node, ancestors)) return;
    if (node.type === "Identifier" && AMBIENT_GLOBALS.has(node.name as string)) {
      if (isPatternBindingIdentifier(node, ancestors)) return;
      const shadowed = boundNamesAt(ast, ancestors, imported);
      if (shadowed.has(node.name as string)) return;
      addHit(node.name as MarketAmbientHit["target"], node.start);
      return;
    }
    if (node.type === "MemberExpression") {
      const prop = memberPropName(node);
      if (!prop) return;
      const shadowed = boundNamesAt(ast, ancestors, imported);
      if (AMBIENT_GLOBALS.has(prop) && isGlobalRootExpr(node.object, shadowed)) {
        addHit(prop as MarketAmbientHit["target"], node.start);
        return;
      }
      if (prop === "storage" && isNavigatorExpr(node.object, shadowed)) {
        addHit("navigator.storage", node.start);
        return;
      }
      const obj = unwrapExpr(node.object);
      if (
        prop === "now" &&
        ((obj?.type === "Identifier" && obj.name === "Date" && !shadowed.has("Date")) ||
          (obj?.type === "MemberExpression" && memberPropName(obj) === "Date" && isGlobalRootExpr(obj.object, shadowed)))
      ) {
        addHit("Date.now", node.start);
        return;
      }
      if (
        prop === "random" &&
        ((obj?.type === "Identifier" && obj.name === "Math" && !shadowed.has("Math")) ||
          (obj?.type === "MemberExpression" && memberPropName(obj) === "Math" && isGlobalRootExpr(obj.object, shadowed)))
      ) {
        addHit("Math.random", node.start);
        return;
      }
    }
    if (node.type === "VariableDeclarator") {
      const id = node.id as AstNode | undefined;
      if (id?.type !== "ObjectPattern" || !node.init) return;
      const shadowed = boundNamesAt(ast, ancestors, imported);
      const fromGlobal = isGlobalRootExpr(node.init, shadowed);
      const fromNav = isNavigatorExpr(node.init, shadowed);
      if (!fromGlobal && !fromNav) return;
      for (const raw of (id.properties as unknown[] | undefined) ?? []) {
        const prop = raw as AstNode | undefined;
        if (!prop) continue;
        const name = objectPatternKeyName(prop);
        if (fromGlobal && name && AMBIENT_GLOBALS.has(name)) {
          addHit(name as MarketAmbientHit["target"], prop.start);
        } else if (fromNav && name === "storage") {
          addHit("navigator.storage", prop.start);
        }
      }
    }
  });
  return hits;
}

export function findRequiredSvcInject(
  text: string,
  path?: string,
): { readonly service: string; readonly line: number; readonly col: number }[] {
  const ast = safeParse(text, path);
  if (!ast) return [];
  const hits: { service: string; line: number; col: number }[] = [];
  const recordSvc = (node: AstNode): void => {
    const val = staticStringValue(node);
    if (!val?.startsWith("svc.")) return;
    const loc = lineColOf(text, node.start);
    hits.push({ service: val, line: loc.line, col: loc.col });
  };
  const scanArray = (arr: AstNode): void => {
    for (const raw of (arr.elements as unknown[] | undefined) ?? []) {
      const el = unwrapExpr(raw);
      if (el) recordSvc(el);
    }
  };
  const body = (ast.body as unknown[] | undefined) ?? [];
  for (const raw of body) {
    const stmt = raw as AstNode | undefined;
    if (stmt?.type !== "ExportNamedDeclaration" || stmt.exportKind === "type") continue;
    const decl = stmt.declaration as AstNode | undefined;
    if (decl?.type !== "VariableDeclaration") continue;
    for (const d of (decl.declarations as unknown[] | undefined) ?? []) {
      const declarator = d as AstNode | undefined;
      const id = declarator?.id as AstNode | undefined;
      if (id?.type !== "Identifier" || id.name !== "inject") continue;
      const init = unwrapExpr(declarator?.init);
      if (!init) continue;
      if (init.type === "ArrayExpression") {
        scanArray(init);
      } else if (init.type === "ObjectExpression") {
        for (const propRaw of (init.properties as unknown[] | undefined) ?? []) {
          const prop = propRaw as AstNode | undefined;
          if (prop?.type !== "Property") continue;
          const keyNode = prop.key as AstNode | undefined;
          const keyName = !prop.computed && keyNode?.type === "Identifier" ? (keyNode.name as string) : staticStringValue(keyNode);
          if (keyName === "required") {
            const val = unwrapExpr(prop.value);
            if (val?.type === "ArrayExpression") scanArray(val);
          } else if (keyName?.startsWith("svc.")) {
            const val = unwrapExpr(prop.value);
            const isOptional =
              val?.type === "ObjectExpression" &&
              ((val.properties as unknown[] | undefined) ?? []).some((p) => {
                const sub = p as AstNode | undefined;
                if (sub?.type !== "Property") return false;
                const sk = sub.key as AstNode | undefined;
                const sn = !sub.computed && sk?.type === "Identifier" ? (sk.name as string) : staticStringValue(sk);
                const sv = unwrapExpr(sub.value);
                return sn === "required" && sv?.type === "Literal" && sv.value === false;
              });
            if (!isOptional && keyNode) {
              const loc = lineColOf(text, keyNode.start);
              hits.push({ service: keyName, line: loc.line, col: loc.col });
            }
          }
        }
      }
    }
  }
  return hits;
}

export function mixesPluginExportShape(text: string, path?: string): boolean {
  const names = new Set(exportedValueNames(text, path));
  return names.has("default") && names.has("apply");
}

function isGlobalThisRoot(node: unknown): boolean {
  let cur = unwrapExpr(node);
  while (cur?.type === "MemberExpression") {
    const obj = unwrapExpr(cur.object);
    if (obj?.type === "Identifier" && obj.name === "globalThis") return true;
    cur = obj;
  }
  return false;
}

export function writesGlobalThis(text: string, path?: string): boolean {
  const ast = safeParse(text, path);
  if (!ast) return false;
  let hit = false;
  walkAst(ast, (node) => {
    if (hit) return;
    if (node.type === "AssignmentExpression" && isGlobalThisRoot(node.left)) hit = true;
    else if (node.type === "UpdateExpression" && isGlobalThisRoot(node.argument)) hit = true;
    else if (node.type === "UnaryExpression" && node.operator === "delete" && isGlobalThisRoot(node.argument)) hit = true;
    else if (node.type === "CallExpression") {
      const callee = unwrapExpr(node.callee);
      const first = unwrapExpr((node.arguments as unknown[] | undefined)?.[0]);
      if (first?.type !== "Identifier" || first.name !== "globalThis") return;
      if (callee?.type === "MemberExpression") {
        const obj = unwrapExpr(callee.object);
        const prop = memberPropName(callee);
        if (
          obj?.type === "Identifier" &&
          ((obj.name === "Object" && (prop === "assign" || prop === "defineProperty" || prop === "defineProperties")) ||
            (obj.name === "Reflect" && (prop === "set" || prop === "defineProperty" || prop === "deleteProperty")))
        ) {
          hit = true;
        }
      }
    }
  });
  return hit;
}

export function exportedValueNames(text: string, path?: string): string[] {
  const ast = safeParse(text, path);
  if (!ast) return [];
  const names: string[] = [];
  const body = (ast.body as unknown[] | undefined) ?? [];
  for (const raw of body) {
    const stmt = raw as AstNode | undefined;
    if (!stmt) continue;
    if (stmt.type === "ExportDefaultDeclaration") {
      const decl = stmt.declaration as AstNode | undefined;
      if (decl?.type !== "TSInterfaceDeclaration" && decl?.type !== "TSTypeAliasDeclaration") {
        names.push("default");
      }
      continue;
    }
    if (stmt.type === "ExportAllDeclaration") {
      if (stmt.exportKind === "type") continue;
      const exported = stmt.exported as AstNode | undefined;
      if (exported?.type === "Identifier" && typeof exported.name === "string") names.push(exported.name);
      else if (exported && typeof exported.value === "string") names.push(exported.value);
      else names.push("*");
      continue;
    }
    if (stmt.type !== "ExportNamedDeclaration" || stmt.exportKind === "type") continue;
    const decl = stmt.declaration as AstNode | undefined;
    if (decl) {
      if ((decl.type === "FunctionDeclaration" || decl.type === "ClassDeclaration" || decl.type === "TSEnumDeclaration") && decl.id) {
        const id = decl.id as AstNode;
        if (typeof id.name === "string") names.push(id.name);
      } else if (decl.type === "VariableDeclaration") {
        const decls = (decl.declarations as unknown[] | undefined) ?? [];
        for (const d of decls) {
          const declarator = d as AstNode | undefined;
          if (declarator) patternBoundNames(declarator.id, names);
        }
      }
    }
    const specs = (stmt.specifiers as unknown[] | undefined) ?? [];
    for (const s of specs) {
      const spec = s as AstNode | undefined;
      if (!spec || spec.exportKind === "type") continue;
      const exported = spec.exported as AstNode | undefined;
      if (exported?.type === "Identifier" && typeof exported.name === "string") names.push(exported.name);
      else if (exported && typeof exported.value === "string") names.push(exported.value);
    }
  }
  return [...new Set(names)];
}

function isUnitTypeAnnotation(annWrapper: unknown): boolean {
  const wrapper = annWrapper as AstNode | undefined;
  const ann = wrapper?.type === "TSTypeAnnotation" ? (wrapper.typeAnnotation as AstNode | undefined) : wrapper;
  if (ann?.type !== "TSTypeReference") return false;
  const typeName = ann.typeName as AstNode | undefined;
  if (typeName?.type === "Identifier" && typeName.name === "Unit") return true;
  if (typeName?.type === "TSQualifiedName") {
    const right = typeName.right as AstNode | undefined;
    if (right?.type === "Identifier" && right.name === "Unit") return true;
  }
  return false;
}

export function exportedUnitNames(text: string, path?: string): string[] {
  const ast = safeParse(text, path);
  if (!ast) return [];
  const out: string[] = [];
  const body = (ast.body as unknown[] | undefined) ?? [];
  for (const raw of body) {
    const stmt = raw as AstNode | undefined;
    if (stmt?.type !== "ExportNamedDeclaration" || stmt.exportKind === "type") continue;
    const decl = stmt.declaration as AstNode | undefined;
    if (!decl) continue;
    if (decl.type === "FunctionDeclaration") {
      const id = decl.id as AstNode | undefined;
      if (id && typeof id.name === "string" && isUnitTypeAnnotation(decl.returnType)) out.push(id.name);
    } else if (decl.type === "VariableDeclaration") {
      const decls = (decl.declarations as unknown[] | undefined) ?? [];
      for (const d of decls) {
        const declarator = d as AstNode | undefined;
        const id = declarator?.id as AstNode | undefined;
        if (id?.type === "Identifier" && typeof id.name === "string" && isUnitTypeAnnotation(id.typeAnnotation)) {
          out.push(id.name);
        }
      }
    }
  }
  return [...new Set(out)];
}

function isProjectionsRegisterCall(node: AstNode): boolean {
  if (node.type !== "CallExpression") return false;
  const callee = unwrapExpr(node.callee);
  if (callee?.type !== "MemberExpression" || memberPropName(callee) !== "register") return false;
  const obj = unwrapExpr(callee.object);
  if (obj?.type === "Identifier" && obj.name === "projections") return true;
  if (obj?.type === "MemberExpression" && memberPropName(obj) === "projections") return true;
  return false;
}

export function registeredUnitCalleeNames(text: string, path?: string): string[] {
  const ast = safeParse(text, path);
  if (!ast) return [];
  const out: string[] = [];
  walkAst(ast, (node) => {
    if (!isProjectionsRegisterCall(node)) return;
    const first = unwrapExpr((node.arguments as unknown[] | undefined)?.[0]);
    if (!first) return;
    const target = first.type === "CallExpression" ? unwrapExpr(first.callee) : first;
    if (target?.type === "Identifier" && typeof target.name === "string" && !GENERIC_UNIT_PARAMS.has(target.name)) {
      out.push(target.name);
    }
  });
  return [...new Set(out)];
}

export function hasInlineUntestedUnit(text: string, path?: string): boolean {
  const ast = safeParse(text, path);
  if (!ast) return false;
  let hit = false;
  walkAst(ast, (node, ancestors) => {
    if (hit) return;
    if (node.type === "VariableDeclarator") {
      const id = node.id as AstNode | undefined;
      if (id?.type === "Identifier" && isUnitTypeAnnotation(id.typeAnnotation)) {
        const varDecl = ancestors.at(-1);
        const parent = ancestors.at(-2);
        if (varDecl?.type === "VariableDeclaration" && parent?.type !== "ExportNamedDeclaration") {
          hit = true;
          return;
        }
      }
    }
    if (isProjectionsRegisterCall(node)) {
      const first = unwrapExpr((node.arguments as unknown[] | undefined)?.[0]);
      if (!first) return;
      if (first.type === "ObjectExpression") {
        hit = true;
        return;
      }
      if (first.type === "Identifier" && INLINE_UNIT_CALLEES.has(first.name as string)) {
        hit = true;
        return;
      }
      if (first.type === "CallExpression") {
        const callee = unwrapExpr(first.callee);
        if (callee?.type === "Identifier" && INLINE_UNIT_CALLEES.has(callee.name as string)) hit = true;
      }
    }
  });
  return hit;
}

function expressionReferencesUnit(node: unknown, targets: ReadonlySet<string>): boolean {
  const inner = unwrapExpr(node);
  if (!inner) return false;
  if (inner.type === "Identifier" && targets.has(inner.name as string)) return true;
  if (inner.type === "CallExpression") return expressionReferencesUnit(inner.callee, targets);
  return false;
}

export function isUnitCheckedInTests(tests: string | readonly { path?: string; text: string }[], unitName: string): boolean {
  const chunks = typeof tests === "string" ? [{ text: tests }] : tests;
  for (const chunk of chunks) {
    const ast = safeParse(chunk.text, chunk.path);
    if (!ast) continue;
    const imports = collectImportedBindings(ast);
    const checkUnitNames = new Set<string>(["checkUnit"]);
    const unitAliases = new Set<string>([unitName]);
    for (const [local, info] of imports) {
      if (!info.typeOnly && info.imported === "checkUnit") checkUnitNames.add(local);
      if (!info.typeOnly && info.imported === unitName) unitAliases.add(local);
    }
    const boundVars = new Set<string>(unitAliases);
    walkAst(ast, (node) => {
      if (node.type === "VariableDeclarator") {
        const id = node.id as AstNode | undefined;
        if (id?.type === "Identifier" && typeof id.name === "string" && expressionReferencesUnit(node.init, boundVars)) {
          boundVars.add(id.name);
        }
      }
    });
    let checked = false;
    walkAst(ast, (node) => {
      if (checked || node.type !== "CallExpression") return;
      const callee = unwrapExpr(node.callee);
      const isCheckCall =
        (callee?.type === "Identifier" && checkUnitNames.has(callee.name as string)) ||
        (callee?.type === "MemberExpression" && memberPropName(callee) === "checkUnit");
      if (!isCheckCall) return;
      const first = (node.arguments as unknown[] | undefined)?.[0];
      if (expressionReferencesUnit(first, boundVars)) checked = true;
    });
    if (checked) return true;
  }
  return false;
}

export function listAt(root: string, ref: string): ExplicitExempt[] | undefined {
  try {
    return JSON.parse(
      execFileSync("git", ["-C", root, "show", `${ref}:${EXEMPT_FILE}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
    ) as ExplicitExempt[];
  } catch {
    return undefined;
  }
}

export function scanBaseline(root: string): ExplicitExempt[] {
  const out: ExplicitExempt[] = [];
  for (const file of allSources(root)) {
    if (kindOf(file.pkgName) === "domain" && hasDomainWatch(file.text, file.path)) {
      out.push({
        file: file.path,
        rule: "domain-watch",
        why: "pre-projection store.watch; migrate to ctx.projections.register(unit)",
      });
    }
    const n = countAsUnknown(file.text, file.path);
    if (n > 0) {
      out.push({
        file: file.path,
        rule: "as-unknown",
        max: n,
        why: "pre-gate type cast; narrow or replace with typed contract",
      });
    }
  }
  return out.sort((a, b) => (a.rule !== b.rule ? (a.rule < b.rule ? -1 : 1) : a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

export function check(
  root: string,
  before: readonly ExplicitExempt[] | undefined,
  commandMetadataDebt: Readonly<Record<string, CommandMetadataDebtEntry>> = LEGACY_COMMAND_METADATA_DEBT,
): string[] {
  const problems: string[] = [];

  for (const budget of DOC_BUDGETS) {
    const docPath = join(root, budget.path);
    if (!statSync(docPath, { throwIfNoEntry: false })?.isFile()) continue;
    const raw = readFileSync(docPath);
    const lines = raw.toString("utf8").split("\n").length;
    if (raw.byteLength > budget.maxBytes) {
      problems.push(
        `${budget.path}: doc-budget: ${raw.byteLength} bytes exceeds ${budget.maxBytes} byte cap — Fix: trim prose or move detail into code checks`,
      );
    }
    if (lines > budget.maxLines) {
      problems.push(
        `${budget.path}: doc-budget: ${lines} lines exceeds ${budget.maxLines} line cap — Fix: condense sections to stay within ${budget.maxLines} lines`,
      );
    }
  }

  const exempt = JSON.parse(readFileSync(join(root, EXEMPT_FILE), "utf8")) as ExplicitExempt[];
  const byKey = new Map<string, ExplicitExempt>();
  for (const e of exempt) {
    const k = `${e.rule}:${e.file}`;
    if (byKey.has(k)) problems.push(`${EXEMPT_FILE}: duplicate entry ${k}`);
    if (e.why.trim() === "") problems.push(`${EXEMPT_FILE}: ${k} says no why`);
    byKey.set(k, e);
  }
  const used = new Set<string>();
  const testCache = new Map<string, { path: string; text: string }[]>();
  const testsOf = (pkgDir: string): { path: string; text: string }[] => {
    const cached = testCache.get(pkgDir);
    if (cached !== undefined) return cached;
    const loaded = readPackageTestFiles(root, pkgDir);
    testCache.set(pkgDir, loaded);
    return loaded;
  };
  const pkgExportedValues = new Map<string, Set<string>>();

  const sources = allSources(root);
  for (const file of sources) {
    let set = pkgExportedValues.get(file.pkgDir);
    if (!set) {
      set = new Set<string>();
      pkgExportedValues.set(file.pkgDir, set);
    }
    for (const name of exportedValueNames(file.text, file.path)) set.add(name);
  }

  const pkgFiles = new Map<string, Set<string>>();
  const pkgSources = new Map<string, SourceFile[]>();
  const sourceByPath = new Map<string, SourceFile>();
  for (const file of sources) {
    sourceByPath.set(file.path, file);
    let set = pkgFiles.get(file.pkgDir);
    if (!set) {
      set = new Set<string>();
      pkgFiles.set(file.pkgDir, set);
    }
    set.add(file.path);
    let list = pkgSources.get(file.pkgDir);
    if (!list) {
      list = [];
      pkgSources.set(file.pkgDir, list);
    }
    list.push(file);
  }
  for (const [pkgDir, fileSet] of pkgFiles) {
    if (CLI_FIRST_EXEMPT_PKGS.has(pkgDir)) continue;
    const isSystemApp = pkgDir.startsWith("packages/app-") || pkgDir === "packages/upgrade";
    let isMarketApp = false;
    if (pkgDir.startsWith("market/")) {
      try {
        const rawPkg = JSON.parse(readFileSync(join(root, pkgDir, "package.json"), "utf8")) as { pol?: unknown };
        isMarketApp = rawPkg.pol !== undefined;
      } catch {
        isMarketApp = false;
      }
    }
    if (!isSystemApp && !isMarketApp) continue;
    const commandsPath = `${pkgDir}/src/commands.ts`;
    if (!fileSet.has(commandsPath)) {
      problems.push(
        `[command-file-required] ${pkgDir}: non-health plugin must declare ${pkgDir}/src/commands.ts\n  Fix: create ${pkgDir}/src/commands.ts with defineCommands(...) from @pol/app-kit and expose commands on its model`,
      );
      continue;
    }
    const commandsFile = sourceByPath.get(commandsPath);
    if (!commandsFile) continue;
    const pkgFileList = pkgSources.get(pkgDir) ?? [];
    const pkgFileMap = new Map<string, string>(pkgFileList.map((f) => [f.path, f.text]));
    const commandNames = extractDefinedCommandNames(commandsFile.text, commandsFile.path, pkgFileMap);
    if (commandNames.size === 0) continue;
    const domainFiles = pkgFileList.filter((f) => f.path !== commandsPath && !/\/src\/client\//.test(f.path));
    const cordisModelTypes = new Set<string>();
    for (const f of domainFiles) {
      for (const name of collectCordisModelTypeNames(f.text, f.path)) cordisModelTypes.add(name);
    }
    for (const f of domainFiles) {
      for (const hit of findModelCommandShadows(f.text, commandNames, f.path, cordisModelTypes, pkgFileMap)) {
        problems.push(
          `[no-model-command-shadow] ${f.path}:${hit.line}:${hit.col} model exposes "${hit.name}" which shadows command "${hit.name}" in src/commands.ts. Fix: remove "${hit.name}" from the model surface and call model.commands.${hit.name}.run(...) instead.`,
        );
      }
    }
  }

  problems.push(...checkCliCatalogSync(root, pkgFiles));

  for (const file of sources) {
    for (const hit of findVolatileStartupCache(file.text, file.path)) {
      problems.push(
        `[no-volatile-startup-cache] ${file.path}:${hit.line}:${hit.col} — reads Volatile config field '${hit.field}' via .get() eagerly inside top-level apply()\n  Fix: retain the Volatile<T> handle and call .get() inside each command, listener, or operation so hot updates take effect`,
      );
    }
    if (mixesPluginExportShape(file.text, file.path)) {
      problems.push(
        `${file.path}: plugin-export-shape: mixes export default with named apply (Cordis drops inject) — Fix: export named { name, inject, Config, apply } only, or default-export a Service class alone`,
      );
    }
    const workshop = file.path.startsWith("packages/bundle-device/src/workshop/");
    const market = /^market\/[^/]+\/src\//.test(file.path);
    if ((workshop || market) && hasProjectionSettledCall(file.text, file.path)) {
      problems.push(
        `${file.path}: no-market-settled: projection .settled() waits on host initialSync; use derive(...) or localReady(unit) instead`,
      );
    }
    if (workshop || (market && !/^market\/[^/]+\/src\/client\//.test(file.path))) {
      for (const hit of findMarketAmbientAccess(file.text, file.path)) {
        problems.push(
          `[no-market-ambient] ${file.path}:${hit.line}:${hit.col} — workshop object layer references ambient '${hit.target}' outside capability facade\n  Fix: inject capabilities via ctx (ctx.store, ctx.pod, ctx.data, ctx.files, or ctx['svc.<name>'].call) instead of ambient browser globals, or move DOM code under src/client/`,
        );
      }
    }
    const isPluginDomainFile =
      !CLI_FIRST_EXEMPT_PKGS.has(file.pkgDir) &&
      !file.pkgDir.startsWith("market/health") &&
      !CLOCK_PROVIDER_FILES.has(file.path) &&
      (file.pkgDir.startsWith("packages/app-") || file.pkgDir === "packages/upgrade" || file.pkgDir.startsWith("market/")) &&
      !/\/src\/client\//.test(file.path);
    if (isPluginDomainFile) {
      for (const hit of findBareDateNow(file.text, file.path)) {
        problems.push(
          `[no-bare-date-now] ${file.path}:${hit.line}:${hit.col} — plugin domain code references bare 'Date.now' instead of injected clock\n  Fix: inject clock via ctx.clock.now() or clockNow(ctx.get("clock")) from @pol/app-kit for deterministic timestamps`,
        );
      }
    }
    if (/^market\/[^/]+\/src\/index\.ts$/.test(file.path)) {
      const extra = exportedValueNames(file.text, file.path).filter((name) => !MARKET_ENTRY_EXPORTS.has(name));
      if (extra.length > 0) {
        problems.push(
          `${file.path}: entry-exports: exports [${extra.join(", ")}]; workshop app entry may only export name, inject, grants, types, Config, apply — Fix: move schemas/helpers to src/records.ts or src/units.ts`,
        );
      }
      for (const hit of findRequiredSvcInject(file.text, file.path)) {
        problems.push(
          `[optional-svc-inject] ${file.path}:${hit.line}:${hit.col} — workshop app declares host service '${hit.service}' as required in inject\n  Fix: move '${hit.service}' under inject.optional and guard access via ctx.get('${hit.service}') so the app still opens offline or with the service disabled`,
        );
      }
    }
    if (file.path.endsWith("/src/client/index.ts")) {
      const extra = exportedValueNames(file.text, file.path).filter((name) => !CLIENT_ENTRY_EXPORTS.has(name));
      if (extra.length > 0) {
        problems.push(
          `${file.path}: entry-exports: exports [${extra.join(", ")}]; client entry may only export name, inject, Config, apply — Fix: move internal UI helpers to sibling modules under src/client/`,
        );
      }
    }
    if (file.path.endsWith("/src/commands.ts")) {
      for (const hit of findCommandBoundaryViolations(file.text, file.path)) {
        if (hit.kind === "dom-type") {
          problems.push(
            `[command-boundary-types] ${file.path}:${hit.line}:${hit.col} — command boundary uses browser DOM type '${hit.target}'\n  Fix: accept serializable scalars, @handle, short codes, or Uint8Array (s.bytes()) in src/commands.ts instead of '${hit.target}'`,
          );
        } else {
          problems.push(
            `[command-boundary-types] ${file.path}:${hit.line}:${hit.col} — command declares 'Promise<boolean>' return annotation instead of structured ActionOutcome\n  Fix: return Promise<ActionOutcome<T>> via defineCommands(...) so callers receive { ok: true, data } or { ok: false, error }`,
          );
        }
      }
      for (const hit of findCommandDocViolations(file.text, file.path)) {
        if (hit.kind === "missing-doc") {
          problems.push(
            `[command-doc-required] ${file.path}:${hit.line}:${hit.col} — command '${hit.command}' in defineCommands(...) is missing a 'doc' description\n  Fix: add a concise non-empty string doc: "..." on '${hit.command}' so CLI help and agent tool schemas describe it`,
          );
        } else if (hit.kind === "empty-doc") {
          problems.push(
            `[command-doc-required] ${file.path}:${hit.line}:${hit.col} — command '${hit.command}' in defineCommands(...) has an empty or non-literal 'doc' description\n  Fix: set doc to a concise non-empty string literal on '${hit.command}'`,
          );
        } else if (hit.kind === "stub-doc") {
          const trimmed = hit.doc ?? "";
          problems.push(
            `[command-doc-required] ${file.path}:${hit.line}:${hit.col} — command '${hit.command}' in defineCommands(...) has a 1-2 word stub 'doc' description ("${trimmed}")\n  Fix: command doc "${trimmed}" is a 1-2 word stub; write a concise action sentence (>= 3 words, >= 12 chars) so CLI --help and MCP tools are self-explanatory`,
          );
        } else if (hit.kind === "missing-effect") {
          problems.push(
            `[command-doc-required] ${file.path}:${hit.line}:${hit.col} — command '${hit.command}' in defineCommands(...) is missing an explicit 'effect'\n  Fix: add effect: "read", "draft" or "write" on '${hit.command}' so CLI and agents know whether it mutates state`,
          );
        } else {
          problems.push(
            `[command-doc-required] ${file.path}:${hit.line}:${hit.col} — command '${hit.command}' in defineCommands(...) has invalid 'effect' (expected "read", "draft" or "write")\n  Fix: set effect: "read", "draft" or "write" on '${hit.command}'`,
          );
        }
      }
      const debt = commandMetadataDebt[file.path];
      for (const hit of findCommandMetadataViolations(file.text, file.path)) {
        if (hit.kind === "missing-ret") {
          if (debt?.missingRet?.includes(hit.command)) continue;
          problems.push(
            `[command-ret-required] ${file.path}:${hit.line}:${hit.col} — command '${hit.command}' in defineCommands(...) is missing a 'ret' schema\n  Fix: declare ret: s.object({...}) on '${hit.command}' so CLI/MCP output is validated against its schema`,
          );
        } else {
          if (debt?.missingConfirm?.includes(hit.command)) continue;
          problems.push(
            `[command-confirm-required] ${file.path}:${hit.line}:${hit.col} — destructive write command '${hit.command}' in defineCommands(...) is missing confirm: true\n  Fix: add confirm: true on '${hit.command}' so destructive actions require explicit user confirmation`,
          );
        }
      }
    }
    if (
      file.pkgName !== "@pol/contract" &&
      file.pkgName !== "@pol/device" &&
      file.pkgName !== "@pol/app-kit" &&
      (file.path.startsWith("market/") || file.path.startsWith("packages/"))
    ) {
      if (hasInlineUntestedUnit(file.text, file.path)) {
        problems.push(
          `${file.path}: unit-tested: inline Unit must be exported and verified with checkUnit(...) in ${file.pkgDir}/test/ — Fix: extract an exported Unit factory in src/units.ts and call checkUnit(unit, records, unrelated) in ${file.pkgDir}/test/`,
        );
      }
      const units = new Set<string>([...exportedUnitNames(file.text, file.path), ...registeredUnitCalleeNames(file.text, file.path)]);
      if (units.size > 0) {
        const tests = testsOf(file.pkgDir);
        const exportedInPkg = pkgExportedValues.get(file.pkgDir) ?? new Set<string>();
        for (const unitName of units) {
          if (!exportedInPkg.has(unitName)) {
            problems.push(
              `${file.path}: unit-tested: registered Unit "${unitName}" must be exported for checkUnit(...) testing — Fix: add 'export' to ${unitName} and pass it to checkUnit(...) in ${file.pkgDir}/test/`,
            );
          } else if (!isUnitCheckedInTests(tests, unitName)) {
            problems.push(
              `${file.path}: unit-tested: Unit "${unitName}" is not passed to checkUnit(...) in ${file.pkgDir}/test/ — Fix: import ${unitName} in ${file.pkgDir}/test/ and assert checkUnit(${unitName}(...), records, unrelated)`,
            );
          }
        }
      }
    }
    if (!file.path.startsWith("packages/boot/") && !file.path.startsWith("apps/web/") && writesGlobalThis(file.text, file.path)) {
      problems.push(
        `${file.path}: no-implicit-global: writes shared state onto globalThis — Fix: attach state to a Cordis service instance or ctx.effect() lifecycle`,
      );
    }
    if (kindOf(file.pkgName) === "domain" && hasDomainWatch(file.text, file.path)) {
      const k = `domain-watch:${file.path}`;
      if (byKey.has(k)) used.add(k);
      else
        problems.push(
          `${file.path}: domain-watch: domain plugin subscribes directly to store; register a projection unit instead — Fix: replace store.watch / ctx.on('store/...') with ctx.projections.register(unit) + derive(...)`,
        );
    }
    const unsafe = countUnsafeCasts(file.text, file.path);
    if (unsafe.any > 0)
      problems.push(
        `${file.path}: as-any: ${unsafe.any} 'as any' cast(s) not allowed — Fix: narrow via typed RecordType/Config schemas or discriminated unions`,
      );
    if (unsafe.never > 0)
      problems.push(
        `${file.path}: as-never: ${unsafe.never} 'as never' cast(s) not allowed — Fix: satisfy the target union or function signature without 'as never'`,
      );
    const casts = countAsUnknown(file.text, file.path);
    if (casts > 0) {
      const k = `as-unknown:${file.path}`;
      const entry = byKey.get(k);
      if (!entry) {
        problems.push(
          `${file.path}: as-unknown: ${casts} 'as unknown' cast(s) not in ${EXEMPT_FILE} — Fix: replace double casts with a type guard or typed contract`,
        );
      } else {
        used.add(k);
        const max = entry.max ?? 0;
        if (casts > max)
          problems.push(`${file.path}: as-unknown: ${casts} casts exceed ratcheted max ${max} — Fix: remove the added 'as unknown' cast`);
        else if (casts < max)
          problems.push(
            `${EXEMPT_FILE}: ${k} has max ${max} but actual count is ${casts}: tighten max — Fix: update max to ${casts} (or remove entry when 0) in ${EXEMPT_FILE}`,
          );
      }
    }
  }

  for (const [k, entry] of byKey) {
    if (!used.has(k)) problems.push(`${EXEMPT_FILE}: ${entry.file} (${entry.rule}) breaks it no more: remove the entry`);
  }

  if (before) {
    const beforeMap = new Map(before.map((e) => [`${e.rule}:${e.file}`, e]));
    for (const [k, entry] of byKey) {
      const prev = beforeMap.get(k);
      if (!prev) {
        problems.push(`${EXEMPT_FILE}: ${k} is not in origin/main's list; the list only shrinks`);
      } else if (entry.rule === "as-unknown" && (entry.max ?? 0) > (prev.max ?? 0)) {
        problems.push(`${EXEMPT_FILE}: ${k} raised max from ${prev.max ?? 0} to ${entry.max ?? 0}; the ratchet only shrinks`);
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
  if (process.argv.includes("--baseline")) {
    const list = scanBaseline(root);
    writeFileSync(join(root, EXEMPT_FILE), `${JSON.stringify(list, null, 2)}\n`);
    const watches = list.filter((e) => e.rule === "domain-watch").length;
    const casts = list.filter((e) => e.rule === "as-unknown").reduce((s, e) => s + (e.max ?? 0), 0);
    console.log(`wrote ${EXEMPT_FILE}: ${watches} domain-watch, ${casts} as-unknown across ${list.length} entries`);
    process.exit(0);
  }
  const problems = check(root, listAt(root, "origin/main"));
  for (const p of problems) console.error(`BAD ${p}`);
  if (problems.length > 0) process.exit(1);
  console.log(`ok  explicitness rules hold (${EXEMPT_FILE} ratchets legacy debt)`);
}
