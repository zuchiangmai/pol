import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { type AstNode, lineColOf, memberPropName, parseModule, staticStringValue, unwrapExpr, walkAst } from "./ast.ts";
import { localeHashId } from "./i18n-audit.ts";
import { shellWords } from "./shell-words.ts";
import { appWordsOf, codeFiles, localesOf, propKey, saidIn } from "./words-calls.ts";

const CJK = /[　-〿㐀-鿿豈-﫿＀-￯]/;
const LETTER = /\p{L}/u;
const SENTENCE = /^\p{Lu}[^\n]*\s[^\n]*[.?!]$/u;
const PLACEHOLDER = /\{\w+\}/g;
const HANS_DIR = "packages/locale/src/locale/l10n/hans";
const EN = "packages/locale/src/locale/l10n/packs/en.json";

type Pack = Readonly<Record<string, Readonly<Record<string, string>>>>;

const isFile = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isFile() === true;

const readPack = (path: string): Pack => (isFile(path) ? (JSON.parse(readFileSync(path, "utf8")) as Pack) : {});

const hansFileOf = (domain: string): string => `${HANS_DIR}/${domain}.json`;

function topLevelJsonKeys(raw: string, rel: string): string[] {
  const ast = parseModule(`(${raw})`, `${rel}.js`);
  const stmt = (ast.body as AstNode[] | undefined)?.[0];
  const expr = unwrapExpr(stmt?.expression);
  if (expr?.type !== "ObjectExpression") return [];
  const out: string[] = [];
  for (const p of (expr.properties as AstNode[] | undefined) ?? []) {
    const k = propKey(p);
    if (k !== undefined) out.push(k);
  }
  return out;
}

function readAndCheckHansDomains(root: string, problems: string[]): Pack {
  const dir = join(root, HANS_DIR);
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return {};
  const out: Record<string, Record<string, string>> = {};
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".json")) continue;
    const rel = `${HANS_DIR}/${name}`;
    const raw = readFileSync(join(root, rel), "utf8");
    const entries = JSON.parse(raw) as Record<string, string>;
    out[name.slice(0, -".json".length)] = entries;
    const keys = topLevelJsonKeys(raw, rel);
    for (let i = 1; i < keys.length; i++) {
      const prev = keys[i - 1] ?? "";
      const cur = keys[i] ?? "";
      if (cur < prev) {
        problems.push(
          `${rel}: unsorted-keys: key ${JSON.stringify(cur)} appears after ${JSON.stringify(prev)} — Fix: sort keys in ${rel} lexicographically with Object.keys(entries).sort()`,
        );
        break;
      }
    }
  }
  return out;
}

const named = (node: unknown): string | undefined => {
  const n = node as AstNode | undefined;
  return n?.type === "Identifier" && typeof n.name === "string" ? n.name : undefined;
};

function exportedStrings(path: string): Map<string, string> {
  const out = new Map<string, string>();
  let ast: AstNode;
  try {
    ast = parseModule(readFileSync(path, "utf8"), path);
  } catch {
    return out;
  }
  for (const node of (ast.body as AstNode[] | undefined) ?? []) {
    const decl = node.type === "ExportNamedDeclaration" ? (node.declaration as AstNode | undefined) : undefined;
    if (decl?.type !== "VariableDeclaration") continue;
    for (const d of (decl.declarations as AstNode[] | undefined) ?? []) {
      const name = named(d.id);
      const value = staticStringValue(d.init);
      if (name !== undefined && value !== undefined) out.set(name, value);
    }
  }
  return out;
}

const MESSAGE_KEYS = new Set(["why", "reason", "refused", "message", "error"]);

const calleeName = (node: AstNode | undefined): string =>
  node?.type === "Identifier" ? String(node.name) : node?.type === "MemberExpression" ? calleeName(node.property as AstNode) : "";

const fileStrings = (ast: AstNode): Map<string, string> => {
  const out = new Map<string, string>();
  for (const node of (ast.body as AstNode[] | undefined) ?? []) {
    const decl = node.type === "ExportNamedDeclaration" ? (node.declaration as AstNode | undefined) : node;
    if (decl?.type !== "VariableDeclaration") continue;
    for (const d of (decl.declarations as AstNode[] | undefined) ?? []) {
      const name = named(d.id);
      const value = staticStringValue(d.init);
      if (name !== undefined && value !== undefined) out.set(name, value);
    }
  }
  return out;
};

const saysChinese = (node: AstNode, consts: ReadonlyMap<string, string>): boolean => {
  let hit = false;
  walkAst(node, (n) => {
    if (n.type === "Literal" && typeof n.value === "string" && CJK.test(n.value)) hit = true;
    if (n.type === "TemplateElement" && CJK.test(String((n.value as { raw?: unknown }).raw))) hit = true;
    if (n.type === "Identifier" && CJK.test(consts.get(String(n.name)) ?? "")) hit = true;
  });
  return hit;
};

const isValue = (node: AstNode): boolean =>
  ["Literal", "TemplateLiteral", "ConditionalExpression", "LogicalExpression", "BinaryExpression", "Identifier"].includes(node.type);

function messagesIn(ast: AstNode): AstNode[] {
  const out: AstNode[] = [];
  const consts = fileStrings(ast);
  const saysIt = (node: AstNode): boolean => saysChinese(node, consts);
  walkAst(ast, (node) => {
    if ((node.type === "NewExpression" || node.type === "CallExpression") && /Error$|^refusal$/.test(calleeName(node.callee as AstNode))) {
      if (((node.arguments as AstNode[] | undefined) ?? []).some(saysIt)) out.push(node);
    } else if (node.type === "ThrowStatement" && isValue(node.argument as AstNode) && saysIt(node.argument as AstNode)) {
      out.push(node);
    } else if (
      node.type === "Property" &&
      MESSAGE_KEYS.has(propKey(node) ?? "") &&
      isValue(node.value as AstNode) &&
      saysIt(node.value as AstNode)
    ) {
      out.push(node);
    }
  });
  return out;
}

function fileObjectStrings(ast: AstNode): Map<string, string> {
  const out = new Map<string, string>();
  for (const node of (ast.body as AstNode[] | undefined) ?? []) {
    const decl = node.type === "ExportNamedDeclaration" ? (node.declaration as AstNode | undefined) : node;
    if (decl?.type !== "VariableDeclaration") continue;
    for (const d of (decl.declarations as AstNode[] | undefined) ?? []) {
      const name = named(d.id);
      const init = unwrapExpr(d.init);
      if (name === undefined || init?.type !== "ObjectExpression") continue;
      for (const raw of (init.properties as AstNode[] | undefined) ?? []) {
        if (raw.type !== "Property") continue;
        const k = propKey(raw);
        const v = staticStringValue(raw.value);
        if (k !== undefined && v !== undefined) out.set(`${name}.${k}`, v);
      }
    }
  }
  return out;
}

function refusalWrappers(ast: AstNode): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  const inspectFn = (fnName: string, fn: AstNode | undefined): void => {
    if (!fn) return;
    const params = ((fn.params as AstNode[] | undefined) ?? []).map((p) => {
      if (p.type === "Identifier") return String(p.name);
      if (p.type === "AssignmentPattern" && (p.left as AstNode | undefined)?.type === "Identifier") {
        return String((p.left as AstNode).name);
      }
      return undefined;
    });
    const paramIndex = new Map<string, number>();
    params.forEach((p, idx) => {
      if (p !== undefined) paramIndex.set(p, idx);
    });
    if (paramIndex.size === 0) return;
    const indices = new Set<number>();
    if (!fn.body || typeof fn.body !== "object") return;
    walkAst(fn.body as AstNode, (inner) => {
      if (
        (inner.type === "CallExpression" && calleeName(inner.callee as AstNode) === "refusal") ||
        (inner.type === "NewExpression" && calleeName(inner.callee as AstNode) === "Error")
      ) {
        const firstArg = unwrapExpr((inner.arguments as AstNode[] | undefined)?.[0]);
        if (firstArg?.type === "Identifier") {
          const idx = paramIndex.get(String(firstArg.name));
          if (idx !== undefined) indices.add(idx);
        }
      }
    });
    if (indices.size > 0) out.set(fnName, indices);
  };
  walkAst(ast, (node) => {
    if (node.type === "FunctionDeclaration") {
      const id = named(node.id);
      if (id !== undefined) inspectFn(id, node);
    } else if (node.type === "VariableDeclarator") {
      const id = named(node.id);
      const init = unwrapExpr(node.init);
      if (id !== undefined && (init?.type === "ArrowFunctionExpression" || init?.type === "FunctionExpression")) {
        inspectFn(id, init);
      }
    }
  });
  return out;
}

function collectSentenceValues(
  expr: unknown,
  consts: ReadonlyMap<string, string>,
  objs: ReadonlyMap<string, string>,
  imported: ReadonlyMap<string, string>,
  out: string[],
): void {
  const node = unwrapExpr(expr);
  if (!node) return;
  const lit = staticStringValue(node);
  if (lit !== undefined) {
    if (!CJK.test(lit) && SENTENCE.test(lit)) out.push(lit);
    return;
  }
  if (node.type === "Identifier") {
    const val = consts.get(String(node.name)) ?? imported.get(String(node.name));
    if (val !== undefined && !CJK.test(val) && SENTENCE.test(val)) out.push(val);
    return;
  }
  if (node.type === "MemberExpression") {
    const obj = unwrapExpr(node.object);
    const prop = memberPropName(node);
    if (obj?.type === "Identifier" && prop !== undefined) {
      const val = objs.get(`${String(obj.name)}.${prop}`);
      if (val !== undefined && !CJK.test(val) && SENTENCE.test(val)) out.push(val);
    }
    return;
  }
  if (node.type === "ConditionalExpression") {
    collectSentenceValues(node.consequent, consts, objs, imported, out);
    collectSentenceValues(node.alternate, consts, objs, imported, out);
  }
}

function englishRefusalsIn(ast: AstNode, imported: ReadonlyMap<string, string>): { readonly node: AstNode; readonly src: string }[] {
  const out: { readonly node: AstNode; readonly src: string }[] = [];
  const consts = fileStrings(ast);
  const objs = fileObjectStrings(ast);
  const wrappers = refusalWrappers(ast);
  walkAst(ast, (node) => {
    const isDirect =
      (node.type === "CallExpression" && calleeName(node.callee as AstNode) === "refusal") ||
      (node.type === "NewExpression" && calleeName(node.callee as AstNode) === "Error");
    const wrapperIndices = node.type === "CallExpression" ? wrappers.get(calleeName(node.callee as AstNode)) : undefined;
    if (!isDirect && !wrapperIndices) return;
    const args = (node.arguments as AstNode[] | undefined) ?? [];
    const targetArgs = isDirect ? args.slice(0, 1) : [...(wrapperIndices ?? [])].map((i) => args[i]).filter(Boolean);
    const found: string[] = [];
    for (const arg of targetArgs) collectSentenceValues(arg, consts, objs, imported, found);
    for (const src of found) out.push({ node, src });
  });
  return out;
}

const resolveRelative = (file: string, spec: string): string | undefined =>
  [spec, `${spec}.ts`, `${spec}.tsx`, `${spec}/index.ts`].map((s) => join(dirname(file), s)).find(isFile);

export function checkWords(root: string): string[] {
  const problems: string[] = [];
  const hans = readAndCheckHansDomains(root, problems);
  const english = readPack(join(root, EN));
  const known = new Set([...Object.keys(hans), ...Object.keys(english)]);
  const saidDir = join(root, "packages/locale/src/said");
  const saidOurs = statSync(saidDir, { throwIfNoEntry: false })?.isDirectory()
    ? new Set(shellWords(root, ["packages/locale/src/said"]).map((s) => s.src))
    : new Set<string>();
  const files = codeFiles(root);
  const localeOf = localesOf(root, files, (d) => known.has(d));
  const wordsOf = appWordsOf(root, files);
  const exports = new Map<string, Map<string, string>>();
  const importedStrings = (file: string, ast: AstNode): Map<string, string> => {
    const out = new Map<string, string>();
    for (const node of (ast.body as AstNode[] | undefined) ?? []) {
      const spec = node.type === "ImportDeclaration" ? staticStringValue(node.source) : undefined;
      if (spec === undefined || !spec.startsWith(".")) continue;
      const target = resolveRelative(file, spec);
      if (target === undefined) continue;
      const values = exports.get(target) ?? exportedStrings(target);
      exports.set(target, values);
      for (const sp of (node.specifiers as AstNode[] | undefined) ?? []) {
        const local = named(sp.local);
        const value = sp.type === "ImportSpecifier" ? values.get(named(sp.imported) ?? "") : undefined;
        if (local !== undefined && value !== undefined) out.set(local, value);
      }
    }
    return out;
  };
  for (const file of files) {
    const rel = relative(root, file).replace(/\\/g, "/");
    const text = readFileSync(file, "utf8");
    let ast: AstNode;
    try {
      ast = parseModule(text, rel);
    } catch {
      continue;
    }
    const at = (node: AstNode): string => `${rel}:${lineColOf(text, node.start).line}`;
    const imported = importedStrings(file, ast);
    for (const said of saidIn(ast, text, localeOf(rel, text), wordsOf.names(rel), wordsOf.keys(rel))) {
      const { ctx } = said;
      const viaImport = said.src === undefined ? imported.get(named(said.arg) ?? "") : undefined;
      const src = said.src ?? viaImport;
      if (src === undefined) continue;
      if (CJK.test(src) && viaImport !== undefined) continue;
      if (CJK.test(src)) {
        problems.push(
          `${at(said.call)}: han-source: ${JSON.stringify(src)} is a translation source in Chinese — Fix: say it in English, then add this Chinese to ${hansFileOf(said.domain)}, at the id the gate gives the English`,
        );
        continue;
      }
      if (!LETTER.test(src.replace(PLACEHOLDER, "")) || CJK.test(ctx) || !known.has(said.domain)) continue;
      const id = localeHashId(src, ctx);
      const read = english[said.domain]?.[id] ?? (said.allowOs ? english.os?.[id] : undefined);
      if (read !== undefined && read !== src) {
        problems.push(
          `${at(said.call)}: en-differs: ${JSON.stringify(src)} reads ${JSON.stringify(read)} in English — Fix: say ${JSON.stringify(read)} in the code, and move every pack's entry for it to the new id`,
        );
      }
      if (hans[said.domain]?.[id] !== undefined || (said.allowOs && hans.os?.[id] !== undefined)) continue;
      problems.push(
        `${at(said.call)}: no-zh-Hans: ${JSON.stringify(src)} has no Simplified Chinese in domain ${JSON.stringify(said.domain)}${said.allowOs ? ' (or "os")' : ""} — Fix: add "${id}": "<Chinese>" to ${hansFileOf(said.domain)}`,
      );
    }
    for (const node of messagesIn(ast)) {
      problems.push(
        `${at(node)}: han-message: ${JSON.stringify(text.slice(node.start, Math.min(node.end, node.start + 80)))} makes a message for the person in Chinese — Fix: say it in English (refusal(s, values) from @pol/contract/refusal when it has values), then move each pack's entry for it from the Chinese id to the English one`,
      );
    }
    const marketApp = /^market\/([^/]+)\/src\//.exec(rel)?.[1];
    if (marketApp !== undefined && known.has(marketApp)) {
      for (const { node, src } of englishRefusalsIn(ast, imported)) {
        const id = localeHashId(src, "");
        if (hans[marketApp]?.[id] !== undefined || hans.os?.[id] !== undefined || saidOurs.has(src)) continue;
        problems.push(
          `${at(node)}: no-zh-Hans-refusal: ${JSON.stringify(src)} thrown in market/${marketApp} has no Simplified Chinese in domain ${JSON.stringify(marketApp)} (or "os") — Fix: add "${id}": "<Chinese>" to ${hansFileOf(marketApp)}`,
        );
      }
    }
    walkAst(ast, (node) => {
      const key = propKey(node);
      if (key !== "$ctx" && key !== "$note") return;
      const value = staticStringValue(node.value);
      if (value === undefined || !CJK.test(value)) return;
      problems.push(
        `${at(node)}: han-${key.slice(1)}: ${JSON.stringify(value)} is a translation ${key === "$ctx" ? "context" : "note"} in Chinese — Fix: write it in English`,
      );
    });
  }
  return problems;
}

if (import.meta.main) {
  const root = new URL("..", import.meta.url).pathname;
  const problems = checkWords(root);
  for (const p of problems) console.error(p);
  if (problems.length > 0) process.exit(1);
  console.info("ok  the code says its sentences in English and all hans/*.json domains are sorted");
}
