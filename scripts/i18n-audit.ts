import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { type AstNode, lineColOf, memberPropName, parseModule, staticStringValue, unwrapExpr, walkAst } from "./ast.ts";

const HAN = /[㐀-鿿豈-﫿]/;
const SKIP_DIRS = new Set(["node_modules", "dist", "test", "l10n", "vendor", ".git", "public"]);

/** Deterministic dual-32-bit hash matching `@pol/locale`'s `hashId(src, ctx)`. */
export function localeHashId(src: string, ctx = ""): string {
  const s = ctx ? `${ctx}\u0004${src}` : src;
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36).padStart(11, "0");
}

function propKey(prop: AstNode): string | undefined {
  if (prop.type !== "Property") return undefined;
  const key = prop.key as AstNode | undefined;
  if (!prop.computed && key?.type === "Identifier" && typeof key.name === "string") return key.name;
  return staticStringValue(key);
}

/** Check whether a component AST renders bare Chinese JSX text or bare Chinese JSX attribute literals. */
export function hasBareHanInComponent(ast: AstNode): boolean {
  let hit = false;
  walkAst(ast, (node, ancestors) => {
    if (hit || ancestors.some((a) => a.type.startsWith("TS"))) return;
    if (node.type === "JSXText") {
      if (HAN.test(String(node.value ?? "").trim())) hit = true;
      return;
    }
    if (node.type === "JSXAttribute") {
      const val = node.value as AstNode | undefined;
      if (!val) return;
      const direct = staticStringValue(val);
      if (direct !== undefined && HAN.test(direct)) {
        hit = true;
        return;
      }
      if (val.type === "JSXExpressionContainer") {
        const expr = unwrapExpr(val.expression);
        const inner = staticStringValue(expr);
        if (inner !== undefined && HAN.test(inner)) {
          hit = true;
          return;
        }
        if (expr?.type === "TemplateLiteral") {
          const quasis = (expr.quasis as AstNode[] | undefined) ?? [];
          if (quasis.some((q) => HAN.test(String((q.value as { cooked?: string } | undefined)?.cooked ?? "")))) {
            hit = true;
          }
        }
      }
    }
  });
  return hit;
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

function clientGroupOf(rel: string): string | undefined {
  const m1 = /^((?:market|packages)\/[^/]+\/src\/client)\//.exec(rel);
  if (m1) return m1[1];
  const m2 = /^(packages\/client\/[^/]+\/src)\//.exec(rel);
  if (m2) return m2[1];
  return undefined;
}

function isCheckedClientOrShellFile(rel: string): boolean {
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

type Pack = Readonly<Record<string, Readonly<Record<string, string>>>>;

function hasEntry(enPack: Pack, domain: string, src: string, ctx: string, allowOs: boolean): boolean {
  const id = localeHashId(src, ctx);
  if (enPack[domain]?.[id]) return true;
  if (allowOs && enPack.os?.[id]) return true;
  return false;
}

function extractDeclaredLocaleDomain(text: string): string | undefined {
  const docMatch = /^\/\*\*\s*Locale domain:\s*([\w-]+)\s*\*\/$/m.exec(text);
  if (docMatch?.[1]) return docMatch[1];
  const legacyMatch = /^\s*\/\/ The words of `t`: ([\w-]+)\.$/m.exec(text);
  return legacyMatch?.[1];
}

/** Audit `en.json` coverage for webmanifests, `market` manifests, `packages` `Service.about` metadata, and client/shell `t(...)` calls under `root`. */
export function auditEnglishPack(root: string): string[] {
  const enPath = join(root, "packages/locale/src/locale/l10n/packs/en.json");
  if (!statSync(enPath, { throwIfNoEntry: false })?.isFile()) return [];
  const enPack = JSON.parse(readFileSync(enPath, "utf8")) as Pack;
  const problems: string[] = [];

  const publicDir = join(root, "apps/web/public");
  if (statSync(publicDir, { throwIfNoEntry: false })?.isDirectory()) {
    for (const name of readdirSync(publicDir).sort()) {
      if (!name.endsWith(".webmanifest")) continue;
      const rel = `apps/web/public/${name}`;
      const raw = readFileSync(join(publicDir, name), "utf8");
      const manifest = JSON.parse(raw) as { lang?: unknown };
      if (manifest.lang !== "en") {
        problems.push(
          `${rel}: untranslated-en (standard 10): "lang" must be "en" (found ${JSON.stringify(manifest.lang)}) — Fix: set "lang": "en" in ${rel}`,
        );
      }
      if (HAN.test(raw)) {
        problems.push(
          `${rel}: untranslated-en (standard 10): webmanifest contains Han characters — Fix: replace Chinese strings in ${rel} with English text`,
        );
      }
    }
  }

  const marketDir = join(root, "market");
  if (statSync(marketDir, { throwIfNoEntry: false })?.isDirectory()) {
    for (const name of readdirSync(marketDir).sort()) {
      const pkgPath = join(marketDir, name, "package.json");
      if (!statSync(pkgPath, { throwIfNoEntry: false })?.isFile()) continue;
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { pol?: Record<string, unknown> };
      if (!pkg.pol) continue;
      const appName = String(pkg.pol.name ?? name);
      const title = String(pkg.pol.title ?? "");
      const summary = String(pkg.pol.summary ?? "");
      if (HAN.test(title) && !hasEntry(enPack, appName, title, "manifest.name", false)) {
        problems.push(
          `market/${name}/package.json: untranslated-en (standard 10): pol.title ${JSON.stringify(title)} is missing from en.json[${JSON.stringify(appName)}] (ctx "manifest.name") — Fix: add { "s": ${JSON.stringify(title)}, "ctx": "manifest.name", "en": "..." } under ${JSON.stringify(appName)} in packages/locale/src/locale/l10n/added.json and run node scripts/hant-words.ts`,
        );
      }
      if (HAN.test(summary) && !hasEntry(enPack, appName, summary, "manifest.about", false)) {
        problems.push(
          `market/${name}/package.json: untranslated-en (standard 10): pol.summary ${JSON.stringify(summary)} is missing from en.json[${JSON.stringify(appName)}] (ctx "manifest.about") — Fix: add { "s": ${JSON.stringify(summary)}, "ctx": "manifest.about", "en": "..." } under ${JSON.stringify(appName)} in packages/locale/src/locale/l10n/added.json and run node scripts/hant-words.ts`,
        );
      }
    }
  }

  const allFiles = [...walkTsFiles(join(root, "apps")), ...walkTsFiles(join(root, "packages")), ...walkTsFiles(join(root, "market"))];

  for (const file of allFiles) {
    const rel = relative(root, file).replace(/\\/g, "/");
    if (!/^packages\/.+\/src\/[^/]+\.ts$/.test(rel)) continue;
    const text = readFileSync(file, "utf8");
    if (!HAN.test(text)) continue;
    let ast: AstNode;
    try {
      ast = parseModule(text, rel);
    } catch {
      continue;
    }
    const pkgSlug =
      /^packages\/app-([^/]+)\//.exec(rel)?.[1] ??
      /^packages\/client\/ui-([^/]+)\//.exec(rel)?.[1] ??
      /^packages\/([^/]+)\//.exec(rel)?.[1] ??
      "os";
    const pkgDomain = enPack[`pol-${pkgSlug}`] ? `pol-${pkgSlug}` : pkgSlug;

    walkAst(ast, (node, ancestors) => {
      let obj: AstNode | undefined;
      if (
        node.type === "VariableDeclarator" &&
        (node.id as AstNode | undefined)?.type === "Identifier" &&
        (node.id as AstNode | undefined)?.name === "about" &&
        ancestors.some((a) => a.type === "ExportNamedDeclaration")
      ) {
        const init = unwrapExpr(node.init);
        if (init?.type === "ObjectExpression") obj = init;
      } else if (
        node.type === "PropertyDefinition" &&
        !node.computed &&
        (node.key as AstNode | undefined)?.type === "Identifier" &&
        (node.key as AstNode | undefined)?.name === "about"
      ) {
        const val = unwrapExpr(node.value);
        if (val?.type === "ObjectExpression") obj = val;
      }
      if (!obj) return;
      for (const prop of (obj.properties as AstNode[] | undefined) ?? []) {
        const k = propKey(prop);
        if (k !== "title" && k !== "summary") continue;
        const val = staticStringValue(prop.value);
        if (!val || !HAN.test(val)) continue;
        if (!hasEntry(enPack, pkgDomain, val, "", true)) {
          const { line } = lineColOf(text, prop.start);
          problems.push(
            `${rel}:${line}: untranslated-en (standard 10): about.${k} ${JSON.stringify(val)} has no English entry in "os" (or ${JSON.stringify(pkgDomain)}) — Fix: add { "s": ${JSON.stringify(val)}, "en": "..." } under "os" in packages/locale/src/locale/l10n/added.json and run node scripts/hant-words.ts`,
          );
        }
      }
    });
  }

  const folderPrimaryLocale = new Map<string, string>();
  const componentLocale = new Map<string, string>();

  for (const file of allFiles) {
    const rel = relative(root, file).replace(/\\/g, "/");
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
      const resolved = join(file, "..", spec).replace(/\\/g, "/");
      const relTarget = relative(root, resolved).replace(/\\/g, "/");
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
      if (slotName === "main" || !folderPrimaryLocale.has(grp)) {
        folderPrimaryLocale.set(grp, locVal);
      }
      if (arg1?.type === "Identifier" && typeof arg1.name === "string") {
        const target = localImports.get(arg1.name);
        if (target) componentLocale.set(target, locVal);
      }
    });
  }

  for (const file of allFiles) {
    const rel = relative(root, file).replace(/\\/g, "/");
    if (!isCheckedClientOrShellFile(rel)) continue;
    const text = readFileSync(file, "utf8");
    if (!HAN.test(text)) continue;

    let ast: AstNode;
    try {
      ast = parseModule(text, rel);
    } catch {
      continue;
    }

    const grp = clientGroupOf(rel);
    const declaredLoc = extractDeclaredLocaleDomain(text);
    const compLoc = componentLocale.get(rel);
    const grpLoc = grp ? folderPrimaryLocale.get(grp) : undefined;
    const pkgApp = /^market\/([^/]+)\//.exec(rel)?.[1] ?? /^packages\/app-([^/]+)\//.exec(rel)?.[1];
    const inferredLoc = declaredLoc ?? compLoc ?? grpLoc ?? (pkgApp ? (enPack[`pol-${pkgApp}`] ? `pol-${pkgApp}` : pkgApp) : "os");

    const strConsts = new Map<string, string>();
    const ctxConsts = new Map<string, string>();
    const transBindings = new Map<string, { domain: string; allowOs: boolean }>();
    transBindings.set("t", { domain: inferredLoc, allowOs: true });

    const importsRawDomainAsSay = /import\s*\{[^}]*\bdomain\s+as\s+say\b/.test(text);

    walkAst(ast, (node) => {
      if (node.type !== "VariableDeclarator") return;
      const id = node.id as AstNode | undefined;
      const init = unwrapExpr(node.init);
      if (id?.type !== "Identifier" || typeof id.name !== "string" || !init) return;
      const sVal = staticStringValue(init);
      if (sVal !== undefined) strConsts.set(id.name, sVal);
      if (init.type === "ObjectExpression") {
        for (const p of (init.properties as AstNode[] | undefined) ?? []) {
          if (propKey(p) === "$ctx") {
            const cVal = staticStringValue(p.value);
            if (cVal !== undefined) ctxConsts.set(id.name, cVal);
          }
        }
      }
      if (init.type === "CallExpression") {
        const callee = unwrapExpr(init.callee);
        const args = (init.arguments as unknown[] | undefined) ?? [];
        const arg0 = staticStringValue(args[0]);
        if (arg0 !== undefined) {
          if (callee?.type === "Identifier" && (callee.name === "domain" || callee.name === "v02Domain")) {
            transBindings.set(id.name, { domain: arg0, allowOs: false });
          } else if (callee?.type === "Identifier" && callee.name === "say") {
            transBindings.set(id.name, { domain: arg0, allowOs: !importsRawDomainAsSay });
          } else if (callee?.type === "MemberExpression" && memberPropName(callee) === "bind") {
            transBindings.set(id.name, { domain: arg0, allowOs: true });
          }
        }
      } else if (init.type === "MemberExpression") {
        const obj = unwrapExpr(init.object);
        const prop = memberPropName(init);
        if (
          prop &&
          ((obj?.type === "Identifier" && obj.name === "words") || (obj?.type === "MemberExpression" && memberPropName(obj) === "words"))
        ) {
          transBindings.set(id.name, { domain: prop, allowOs: false });
        }
      }
    });

    const extractCtx = (argNode: unknown): string => {
      const inner = unwrapExpr(argNode);
      if (!inner) return "";
      if (inner.type === "Identifier" && typeof inner.name === "string") return ctxConsts.get(inner.name) ?? "";
      if (inner.type === "ObjectExpression") {
        for (const p of (inner.properties as AstNode[] | undefined) ?? []) {
          if (propKey(p) === "$ctx") return staticStringValue(p.value) ?? "";
        }
      }
      return "";
    };

    const reported = new Set<string>();
    walkAst(ast, (node) => {
      if (node.type !== "CallExpression") return;
      const callee = unwrapExpr(node.callee);
      const args = (node.arguments as unknown[] | undefined) ?? [];
      if (!callee || args.length === 0) return;

      let info: { domain: string; allowOs: boolean } | undefined;
      if (callee.type === "Identifier" && typeof callee.name === "string") {
        info = transBindings.get(callee.name);
        if (!info && (callee.name === "os" || callee.name === "tOs")) {
          info = { domain: "os", allowOs: true };
        }
      } else if (callee.type === "CallExpression") {
        const ic = unwrapExpr(callee.callee);
        const ia = (callee.arguments as unknown[] | undefined) ?? [];
        const d = staticStringValue(ia[0]);
        if (d && ic?.type === "Identifier" && (ic.name === "domain" || ic.name === "say")) {
          info = { domain: d, allowOs: ic.name === "say" && !importsRawDomainAsSay };
        }
      } else if (callee.type === "MemberExpression") {
        const prop = memberPropName(callee);
        const obj = unwrapExpr(callee.object);
        if (prop === "t") {
          info = { domain: inferredLoc, allowOs: true };
        } else if (
          prop &&
          ((obj?.type === "Identifier" && obj.name === "words") || (obj?.type === "MemberExpression" && memberPropName(obj) === "words"))
        ) {
          info = { domain: prop, allowOs: false };
        }
      }
      if (!info) return;

      const a0 = unwrapExpr(args[0]);
      if (!a0) return;
      let src = staticStringValue(a0);
      if (src === undefined && a0.type === "Identifier" && typeof a0.name === "string") {
        src = strConsts.get(a0.name);
      }
      if (!src || !HAN.test(src)) return;

      const ctx = extractCtx(args[1]);
      if (!hasEntry(enPack, info.domain, src, ctx, info.allowOs)) {
        const { line } = lineColOf(text, node.start);
        const key = `${line}|${info.domain}|${ctx}|${src}`;
        if (reported.has(key)) return;
        reported.add(key);
        const ctxNote = ctx ? `, "ctx": ${JSON.stringify(ctx)}` : "";
        problems.push(
          `${rel}:${line}: untranslated-en (standard 10): ${JSON.stringify(src)} has no English entry in domain ${JSON.stringify(info.domain)}${info.allowOs ? ' (or "os")' : ""} — Fix: add { "s": ${JSON.stringify(src)}${ctxNote}, "en": "..." } under ${JSON.stringify(info.domain)} in packages/locale/src/locale/l10n/added.json and run node scripts/hant-words.ts`,
        );
      }
    });
  }

  return problems;
}
