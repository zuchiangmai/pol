import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { type AstNode, lineColOf, parseModule, staticStringValue, unwrapExpr, walkAst } from "./ast.ts";
import { appWordsOf, codeFiles, isCheckedClientOrShellFile, localesOf, propKey, saidIn } from "./words-calls.ts";

const HAN = /[㐀-鿿豈-﫿]/;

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

type Pack = Readonly<Record<string, Readonly<Record<string, string>>>>;

function hasEntry(enPack: Pack, domain: string, src: string, ctx: string, allowOs: boolean): boolean {
  const id = localeHashId(src, ctx);
  if (enPack[domain]?.[id]) return true;
  if (allowOs && enPack.os?.[id]) return true;
  return false;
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

  const allFiles = codeFiles(root);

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

  const localeOf = localesOf(root, allFiles, (d) => enPack[d] !== undefined);
  const wordsOf = appWordsOf(root, allFiles);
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
    const reported = new Set<string>();
    for (const said of saidIn(ast, text, localeOf(rel, text), wordsOf.names(rel), wordsOf.keys(rel))) {
      const { src, ctx } = said;
      if (!src || !HAN.test(src)) continue;
      if (hasEntry(enPack, said.domain, src, ctx, said.allowOs)) continue;
      const { line } = lineColOf(text, said.call.start);
      const key = `${line}|${said.domain}|${ctx}|${src}`;
      if (reported.has(key)) continue;
      reported.add(key);
      const ctxNote = ctx ? `, "ctx": ${JSON.stringify(ctx)}` : "";
      problems.push(
        `${rel}:${line}: untranslated-en (standard 10): ${JSON.stringify(src)} has no English entry in domain ${JSON.stringify(said.domain)}${said.allowOs ? ' (or "os")' : ""} — Fix: add { "s": ${JSON.stringify(src)}${ctxNote}, "en": "..." } under ${JSON.stringify(said.domain)} in packages/locale/src/locale/l10n/added.json and run node scripts/hant-words.ts`,
      );
    }
  }

  return problems;
}
