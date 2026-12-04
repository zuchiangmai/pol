import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { type AstNode, memberPropName, parseModule, staticStringValue, unwrapExpr, walkAst } from "./ast.ts";

const SKIP_DIRS = new Set(["node_modules", "dist", "test", "l10n", "vendor", ".git", "public"]);

/** One call that translates a sentence: the call, its first argument, the sentence and context when they are static, and the domain it reads. */
export interface Said {
  readonly call: AstNode;
  readonly arg: AstNode;
  readonly src: string | undefined;
  readonly ctx: string;
  readonly domain: string;
  readonly allowOs: boolean;
}

/** Reads a property's name when it is written as an identifier or a string. */
export function propKey(prop: AstNode): string | undefined {
  if (prop.type !== "Property") return undefined;
  const key = prop.key as AstNode | undefined;
  if (!prop.computed && key?.type === "Identifier" && typeof key.name === "string") return key.name;
  return staticStringValue(key);
}

function walkTsFiles(dir: string, out: string[] = []): string[] {
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return out;
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walkTsFiles(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

/** Every `.ts`/`.tsx` file under apps, packages and market, tests, l10n, vendor and public left out. */
export const codeFiles = (root: string): string[] => [
  ...walkTsFiles(join(root, "apps")),
  ...walkTsFiles(join(root, "packages")),
  ...walkTsFiles(join(root, "market")),
];

const toRel = (root: string, file: string): string => relative(root, file).replace(/\\/g, "/");

function clientGroupOf(rel: string): string | undefined {
  const m1 = /^((?:market|packages)\/[^/]+\/src\/client)\//.exec(rel);
  if (m1) return m1[1];
  const m2 = /^(packages\/client\/[^/]+\/src)\//.exec(rel);
  if (m2) return m2[1];
  return undefined;
}

/** Whether `rel` is a client, shell or said file whose `t(...)` calls the English audit checks. */
export function isCheckedClientOrShellFile(rel: string): boolean {
  if (rel.startsWith("packages/locale/src/said/server.ts")) return false;
  if (rel.startsWith("packages/locale/src/locale/")) return false;
  return (
    rel.includes("/client/") ||
    rel.startsWith("packages/client/") ||
    rel.startsWith("packages/ui/src/") ||
    rel.startsWith("apps/web/src/") ||
    rel.startsWith("packages/locale/src/said/") ||
    rel === "packages/locale/src/perm.ts" ||
    rel === "packages/device/src/confirm.ts" ||
    rel === "packages/app-vault/src/vault.ts"
  );
}

function extractDeclaredLocaleDomain(text: string): string | undefined {
  const docMatch = /^\/\*\*\s*Locale domain:\s*([\w-]+)\s*\*\/$/m.exec(text);
  if (docMatch?.[1]) return docMatch[1];
  const legacyMatch = /^\s*\/\/ The words of `t`: ([\w-]+)\.$/m.exec(text);
  return legacyMatch?.[1];
}

/**
 * Reads, from the slots each client folder registers, the locale domain a file's `t` speaks in: its declared
 * domain, the locale of the slot that renders it, its folder's main slot, its app, else `os`.
 */
export function localesOf(
  root: string,
  files: readonly string[],
  hasDomain: (domain: string) => boolean,
): (rel: string, text: string) => string {
  const folderPrimaryLocale = new Map<string, string>();
  const componentLocale = new Map<string, string>();
  for (const file of files) {
    const rel = toRel(root, file);
    const grp = clientGroupOf(rel);
    if (!grp) continue;
    const text = readFileSync(file, "utf8");
    let ast: AstNode;
    try {
      ast = parseModule(text, rel);
    } catch {
      continue;
    }
    const localImports = new Map<string, string>();
    for (const stmt of (ast.body as AstNode[] | undefined) ?? []) {
      if (stmt.type !== "ImportDeclaration") continue;
      const spec = staticStringValue(stmt.source);
      if (!spec?.startsWith(".")) continue;
      const relTarget = toRel(root, join(file, "..", spec));
      for (const s of (stmt.specifiers as AstNode[] | undefined) ?? []) {
        const local = (s.local as AstNode | undefined)?.name;
        if (typeof local === "string") localImports.set(local, relTarget);
      }
    }
    walkAst(ast, (node) => {
      if (node.type !== "CallExpression") return;
      const callee = unwrapExpr(node.callee);
      const method =
        callee?.type === "MemberExpression" ? memberPropName(callee) : callee?.type === "Identifier" ? String(callee.name) : undefined;
      if (method !== "register" && method !== "registerFactory") return;
      const args = (node.arguments as unknown[] | undefined) ?? [];
      if (args.length < 2) return;
      const arg0 = unwrapExpr(args[0]);
      const arg1 = unwrapExpr(args[1]);
      if (arg0?.type !== "ObjectExpression") return;
      let slotName: string | undefined;
      let locVal: string | undefined;
      for (const p of (arg0.properties as AstNode[] | undefined) ?? []) {
        const k = propKey(p);
        if (k === "name") slotName = staticStringValue(p.value);
        if (k === "locale") locVal = staticStringValue(p.value);
      }
      if (!locVal) return;
      if (slotName === "main" || !folderPrimaryLocale.has(grp)) folderPrimaryLocale.set(grp, locVal);
      if (arg1?.type === "Identifier" && typeof arg1.name === "string") {
        const target = localImports.get(arg1.name);
        if (target) componentLocale.set(target, locVal);
      }
    });
  }
  return (rel, text) => {
    const grp = clientGroupOf(rel);
    const pkgApp = /^market\/([^/]+)\//.exec(rel)?.[1] ?? /^packages\/app-([^/]+)\//.exec(rel)?.[1];
    return (
      extractDeclaredLocaleDomain(text) ??
      componentLocale.get(rel) ??
      (grp ? folderPrimaryLocale.get(grp) : undefined) ??
      (pkgApp ? (hasDomain(`pol-${pkgApp}`) ? `pol-${pkgApp}` : pkgApp) : "os")
    );
  };
}

/** The app a file belongs to: `market/<name>`, `packages/app-<name>`, `packages/client/<name>` or `packages/<name>`. */
export const appOf = (rel: string): string | undefined =>
  /^market\/([^/]+)\//.exec(rel)?.[1] ??
  /^packages\/app-([^/]+)\//.exec(rel)?.[1] ??
  /^packages\/client\/([^/]+)\//.exec(rel)?.[1] ??
  /^packages\/([^/]+)\//.exec(rel)?.[1];

/** A translator's domain, and whether it falls back to `os`. */
export interface Binding {
  readonly domain: string;
  readonly allowOs: boolean;
}

const DECLARES_TRANSLATOR = /\b(?:domain|say|v02Domain)\(\s*["'`]/;

/**
 * An app's translators by name, which one file makes with `domain("d")` or `say("d")` and others receive by that name
 * (`props.tSocial`, `({ tSocial })`), and the keys of the bundles of translators it makes (`{ id: domain("pol-identity") }`).
 */
export interface AppWords {
  readonly names: (rel: string) => ReadonlyMap<string, Binding>;
  readonly keys: (rel: string) => ReadonlyMap<string, Binding>;
}

/** Reads {@link AppWords} for every app; a name or key two files bind to different domains is left out. */
export function appWordsOf(root: string, files: readonly string[]): AppWords {
  const byApp = new Map<string, Map<string, Binding | null>>();
  const keysByApp = new Map<string, Map<string, Binding | null>>();
  const join = (into: Map<string, Binding | null>, name: string, b: Binding): void => {
    const was = into.get(name);
    into.set(name, was === undefined || (was && was.domain === b.domain && was.allowOs === b.allowOs) ? b : null);
  };
  for (const file of files) {
    const rel = toRel(root, file);
    const app = appOf(rel);
    if (!app) continue;
    const text = readFileSync(file, "utf8");
    if (!DECLARES_TRANSLATOR.test(text)) continue;
    let ast: AstNode;
    try {
      ast = parseModule(text, rel);
    } catch {
      continue;
    }
    const names = byApp.get(app) ?? new Map<string, Binding | null>();
    byApp.set(app, names);
    const declared = declaredTranslators(ast, text);
    for (const [name, b] of declared) if (name !== "t") join(names, name, b);
    const keys = keysByApp.get(app) ?? new Map<string, Binding | null>();
    keysByApp.set(app, keys);
    for (const [key, b] of bundleKeys(ast, text, declared)) join(keys, key, b);
  }
  const empty = new Map<string, Binding>();
  const kept = (all: Map<string, Map<string, Binding | null>>): Map<string, Map<string, Binding>> => {
    const out = new Map<string, Map<string, Binding>>();
    for (const [app, names] of all) {
      const sure = new Map<string, Binding>();
      for (const [name, b] of names) if (b) sure.set(name, b);
      out.set(app, sure);
    }
    return out;
  };
  const names = kept(byApp);
  const keys = kept(keysByApp);
  return {
    names: (rel) => names.get(appOf(rel) ?? "") ?? empty,
    keys: (rel) => keys.get(appOf(rel) ?? "") ?? empty,
  };
}

function bundleKeys(ast: AstNode, text: string, declared: ReadonlyMap<string, Binding>): Map<string, Binding> {
  const out = new Map<string, Binding>();
  const importsRawDomainAsSay = /import\s*\{[^}]*\bdomain\s+as\s+say\b/.test(text);
  walkAst(ast, (node) => {
    if (node.type !== "ObjectExpression") return;
    const found = new Map<string, Binding>();
    for (const p of (node.properties as AstNode[] | undefined) ?? []) {
      const key = propKey(p);
      const value = unwrapExpr(p.value);
      if (key === undefined || !value) continue;
      let b: Binding | undefined;
      if (value.type === "Identifier") b = declared.get(String(value.name));
      else if (value.type === "CallExpression" && unwrapExpr(value.callee)?.type === "Identifier") {
        const callee = String(unwrapExpr(value.callee)?.name);
        const d = staticStringValue(((value.arguments as unknown[] | undefined) ?? [])[0]);
        if (d !== undefined && (callee === "domain" || callee === "v02Domain")) b = { domain: d, allowOs: false };
        else if (d !== undefined && callee === "say") b = { domain: d, allowOs: !importsRawDomainAsSay };
      }
      if (b) found.set(key, b);
    }
    if (found.size >= 2) for (const [k, b] of found) out.set(k, b);
  });
  return out;
}

function declaredTranslators(ast: AstNode, text: string): Map<string, Binding> {
  const out = new Map<string, Binding>();
  const importsRawDomainAsSay = /import\s*\{[^}]*\bdomain\s+as\s+say\b/.test(text);
  walkAst(ast, (node) => {
    if (node.type !== "VariableDeclarator") return;
    const id = node.id as AstNode | undefined;
    const init = unwrapExpr(node.init);
    if (id?.type !== "Identifier" || typeof id.name !== "string" || init?.type !== "CallExpression") return;
    const callee = unwrapExpr(init.callee);
    const arg0 = staticStringValue(((init.arguments as unknown[] | undefined) ?? [])[0]);
    if (arg0 === undefined || callee?.type !== "Identifier") return;
    if (callee.name === "domain" || callee.name === "v02Domain") out.set(id.name, { domain: arg0, allowOs: false });
    else if (callee.name === "say") out.set(id.name, { domain: arg0, allowOs: !importsRawDomainAsSay });
  });
  return out;
}

const isWords = (obj: AstNode | undefined): boolean =>
  (obj?.type === "Identifier" && obj.name === "words") || (obj?.type === "MemberExpression" && memberPropName(obj) === "words");

/** Every call in `ast` that translates its first argument, with the domain `loc` (the file's) or its own binding reads. */
export function saidIn(
  ast: AstNode,
  text: string,
  loc: string,
  shared: ReadonlyMap<string, Binding> = new Map(),
  keys: ReadonlyMap<string, Binding> = new Map(),
): Said[] {
  const strConsts = new Map<string, string>();
  const ctxConsts = new Map<string, string>();
  const transBindings = new Map<string, Binding>(shared);
  transBindings.set("t", { domain: loc, allowOs: true });
  const importsRawDomainAsSay = /import\s*\{[^}]*\bdomain\s+as\s+say\b/.test(text);

  walkAst(ast, (node) => {
    if (node.type !== "VariableDeclarator") return;
    const id = node.id as AstNode | undefined;
    const init = unwrapExpr(node.init);
    if (id?.type === "ObjectPattern" && isWords(init)) {
      for (const p of (id.properties as AstNode[] | undefined) ?? []) {
        const key = propKey(p);
        const local = unwrapExpr(p.value);
        if (key !== undefined && local?.type === "Identifier" && typeof local.name === "string") {
          transBindings.set(local.name, keys.get(key) ?? { domain: key, allowOs: false });
        }
      }
      return;
    }
    if (id?.type !== "Identifier" || typeof id.name !== "string" || !init) return;
    const sVal = staticStringValue(init);
    if (sVal !== undefined) strConsts.set(id.name, sVal);
    if (init.type === "ObjectExpression") {
      for (const p of (init.properties as AstNode[] | undefined) ?? []) {
        if (propKey(p) !== "$ctx") continue;
        const cVal = staticStringValue(p.value);
        if (cVal !== undefined) ctxConsts.set(id.name, cVal);
      }
    }
    if (init.type === "CallExpression") {
      const callee = unwrapExpr(init.callee);
      const arg0 = staticStringValue(((init.arguments as unknown[] | undefined) ?? [])[0]);
      if (arg0 === undefined) return;
      if (callee?.type === "Identifier" && (callee.name === "domain" || callee.name === "v02Domain")) {
        transBindings.set(id.name, { domain: arg0, allowOs: false });
      } else if (callee?.type === "Identifier" && callee.name === "say") {
        transBindings.set(id.name, { domain: arg0, allowOs: !importsRawDomainAsSay });
      } else if (callee?.type === "MemberExpression" && memberPropName(callee) === "bind") {
        transBindings.set(id.name, { domain: arg0, allowOs: true });
      }
    } else if (init.type === "MemberExpression") {
      const prop = memberPropName(init);
      if (prop && isWords(unwrapExpr(init.object))) transBindings.set(id.name, keys.get(prop) ?? { domain: prop, allowOs: false });
    }
  });

  const extractCtx = (argNode: unknown): string => {
    const inner = unwrapExpr(argNode);
    if (!inner) return "";
    if (inner.type === "Identifier" && typeof inner.name === "string") return ctxConsts.get(inner.name) ?? "";
    if (inner.type === "ObjectExpression") {
      for (const p of (inner.properties as AstNode[] | undefined) ?? []) {
        if (propKey(p) !== "$ctx") continue;
        const value = unwrapExpr(p.value);
        if (value?.type === "Identifier" && typeof value.name === "string") return strConsts.get(value.name) ?? "";
        return staticStringValue(p.value) ?? "";
      }
    }
    return "";
  };

  const out: Said[] = [];
  walkAst(ast, (node) => {
    if (node.type !== "CallExpression") return;
    const callee = unwrapExpr(node.callee);
    const args = (node.arguments as unknown[] | undefined) ?? [];
    if (!callee || args.length === 0) return;
    let info: Binding | undefined;
    if (callee.type === "Identifier" && typeof callee.name === "string") {
      info = transBindings.get(callee.name);
      if (!info && (callee.name === "os" || callee.name === "tOs")) info = { domain: "os", allowOs: true };
    } else if (callee.type === "CallExpression") {
      const ic = unwrapExpr(callee.callee);
      const d = staticStringValue(((callee.arguments as unknown[] | undefined) ?? [])[0]);
      if (d && ic?.type === "Identifier" && (ic.name === "domain" || ic.name === "say")) {
        info = { domain: d, allowOs: ic.name === "say" && !importsRawDomainAsSay };
      }
    } else if (callee.type === "MemberExpression") {
      const prop = memberPropName(callee);
      if (prop === "t") info = { domain: loc, allowOs: true };
      else if (prop && isWords(unwrapExpr(callee.object))) info = keys.get(prop) ?? { domain: prop, allowOs: false };
      else if (prop && shared.has(prop)) info = shared.get(prop);
    }
    if (!info) return;
    const arg = unwrapExpr(args[0]);
    if (!arg) return;
    let src = staticStringValue(arg);
    if (src === undefined && arg.type === "Identifier" && typeof arg.name === "string") src = strConsts.get(arg.name);
    out.push({ call: node, arg, src, ctx: extractCtx(args[1]), ...info });
  });
  return out;
}
