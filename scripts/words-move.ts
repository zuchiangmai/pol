import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { type AstNode, lineColOf, memberPropName, parseModule, staticStringValue, unwrapExpr, walkAst } from "./ast.ts";
import { localeHashId } from "./i18n-audit.ts";
import { appOf, appWordsOf, type Binding, codeFiles, localesOf, propKey, type Said, saidIn } from "./words-calls.ts";
import { type Added, type Book, type Entry, liveOf, pruned, readBook, writeBook } from "./words-live.ts";

const CJK = /[　-〿㐀-鿿豈-﫿＀-￯]/;
const DATA = "scripts/words-move.json";
const MANIFEST = ["manifest.name", "manifest.about"];

/** One ruling on a sentence whose English another sentence of its domain shares: new English, a context, or as it is. */
export interface Fix {
  readonly domain: string;
  readonly zh: string;
  readonly ctxZh: string;
  readonly do: "en" | "ctx" | "keep";
  readonly value: string;
}

/** What the move needs besides the language files: English for each context and note, the rulings, and files left as they are. */
export interface MoveData {
  readonly ctx: Readonly<Record<string, string>>;
  readonly note: Readonly<Record<string, string>>;
  readonly fix: readonly Fix[];
  readonly keep: readonly string[];
}

/** The language files after a move, each changed code file's new text by path, what stopped the move, and what it left for a hand. */
export interface Moved {
  readonly book: Book;
  readonly texts: ReadonlyMap<string, string>;
  readonly problems: readonly string[];
  readonly left: readonly string[];
}

interface Work {
  catalog: Record<string, Record<string, Entry>>;
  added: Record<string, Added[]>;
  meta: Record<string, { key?: string[]; prev?: Record<string, string[]> }>;
  packs: Record<string, Record<string, Record<string, string>>>;
}

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

type Hash = (s: string, ctx?: string) => string;

const COMPARE = new Set(["===", "!==", "==", "!="]);

const BRANCHED = new Set(["plural", "select", "selectordinal"]);

function messageArgs(s: string, from: number, nested: boolean, out: Set<string>): number {
  let i = from;
  while (i < s.length) {
    if (s[i] === "}" && nested) return i;
    i = s[i] === "{" ? argumentArgs(s, i, out) : i + 1;
  }
  return i;
}

function argumentArgs(s: string, from: number, out: Set<string>): number {
  const head = /\{\s*(\w+)\s*(?:,\s*(\w+)\s*)?/y;
  head.lastIndex = from;
  const m = head.exec(s);
  if (!m) return from + 1;
  out.add(m[1] as string);
  let i = head.lastIndex;
  if (s[i] === "}") return i + 1;
  if (s[i] !== "," || !BRANCHED.has(m[2] ?? "")) {
    let depth = 1;
    while (i < s.length && depth > 0) {
      if (s[i] === "{") depth++;
      else if (s[i] === "}") depth--;
      i++;
    }
    return i;
  }
  i++;
  while (i < s.length) {
    while (/\s/.test(s[i] ?? "")) i++;
    if (s[i] === "}") return i + 1;
    while (i < s.length && !/[\s{]/.test(s[i] ?? "")) i++;
    while (/\s/.test(s[i] ?? "")) i++;
    if (s[i] !== "{") return i;
    i = messageArgs(s, i + 1, true, out) + 1;
  }
  return i;
}

const placeholders = (s: string): string[] => {
  const out = new Set<string>();
  messageArgs(s, 0, false, out);
  return [...out].sort();
};

const isCompared = (node: AstNode, parent: AstNode | undefined): boolean =>
  (parent?.type === "BinaryExpression" && COMPARE.has(String(parent.operator))) || (parent?.type === "SwitchCase" && parent.test === node);

function tokensOf(ast: AstNode, more: ReadonlySet<string> = new Set()): Set<string> {
  const tokens = new Set<string>(more);
  const lists: string[][] = [];
  const compared = new Set<string>();
  const consts = new Map<string, string>();
  const named = new Map<string, string[]>();
  const asked = new Set<string>();
  walkAst(ast, (node, ancestors) => {
    const up = ancestors[ancestors.length - 1];
    if (node.type === "VariableDeclarator" && (node.id as AstNode | undefined)?.type === "Identifier") {
      const name = String((node.id as AstNode).name);
      const value = staticStringValue(node.init);
      if (value !== undefined) consts.set(name, value);
      const list = listOf(node.init);
      if (list) named.set(name, list);
    }
    if (node.type === "ArrayExpression") {
      lists.push(((node.elements as unknown[] | undefined) ?? []).map((e) => staticStringValue(e)).filter((v) => v !== undefined));
    }
    if (node.type === "CallExpression") {
      const callee = unwrapExpr(node.callee);
      const method = callee?.type === "MemberExpression" ? memberPropName(callee) : undefined;
      const on = callee?.type === "MemberExpression" ? unwrapExpr(callee.object) : undefined;
      if ((method === "has" || method === "includes") && on) {
        if (on.type === "Identifier") asked.add(String(on.name));
        for (const v of listOf(on) ?? []) tokens.add(v);
      }
    }
    if (!isCompared(node, up)) return;
    if (node.type === "Identifier") compared.add(String(node.name));
    const value = staticStringValue(node);
    if (value !== undefined && CJK.test(value)) tokens.add(value);
  });
  for (const name of compared) {
    const value = consts.get(name);
    if (value !== undefined) tokens.add(value);
  }
  for (const name of asked) for (const v of named.get(name) ?? []) tokens.add(v);
  for (const list of lists) if (list.some((v) => tokens.has(v))) for (const v of list) tokens.add(v);
  return tokens;
}

function listOf(node: unknown): string[] | undefined {
  let at = unwrapExpr(node);
  if (at?.type === "NewExpression" && unwrapExpr(at.callee)?.type === "Identifier" && unwrapExpr(at.callee)?.name === "Set") {
    at = unwrapExpr(((at.arguments as unknown[] | undefined) ?? [])[0]);
  }
  if (at?.type !== "ArrayExpression") return undefined;
  return ((at.elements as unknown[] | undefined) ?? [])
    .map((e) => staticStringValue(e))
    .filter((v): v is string => v !== undefined && CJK.test(v));
}

function appTokensOf(root: string): (rel: string) => ReadonlySet<string> {
  const byApp = new Map<string, Set<string>>();
  for (const file of codeFiles(root)) {
    const rel = relative(root, file).replace(/\\/g, "/");
    const app = appOf(rel);
    if (!app) continue;
    const text = readFileSync(file, "utf8");
    if (!CJK.test(text)) continue;
    const into = byApp.get(app) ?? new Set<string>();
    byApp.set(app, into);
    for (const v of tokensOf(parseModule(text, rel))) into.add(v);
  }
  const none = new Set<string>();
  return (rel) => byApp.get(appOf(rel) ?? "") ?? none;
}

function eachPassed(o: Occurrence, want: readonly string[], got: readonly string[]): boolean {
  const call = o.said?.call ?? (o.parent?.type === "CallExpression" ? o.parent : undefined);
  const args = (call?.arguments as unknown[] | undefined) ?? [];
  if (unwrapExpr(args[0]) !== o.node) return false;
  const values = unwrapExpr(args[1]);
  if (values?.type !== "ObjectExpression") return false;
  const passed = new Set((values.properties as AstNode[]).map(propKey));
  return got.some((p) => !want.includes(p)) && [...want, ...got].every((p) => passed.has(p));
}

const quoted = (parent: AstNode | undefined, text: string): string => {
  if (parent?.type !== "JSXAttribute") return JSON.stringify(text);
  return /["\\{}<>\n]/.test(text) ? `{${JSON.stringify(text)}}` : `"${text}"`;
};

function edited(text: string, edits: readonly Edit[]): string {
  let out = text;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

function relined<T extends { readonly s: string; readonly ctx?: string }>(
  line: T,
  s: string,
  ctx: string,
  drop: readonly string[] = [],
): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(line)) {
    if (k === "ctx" || drop.includes(k)) continue;
    out[k] = k === "s" ? s : v;
    if (k === "s" && ctx) out.ctx = ctx;
  }
  return out as T;
}

function within<V>(map: Map<string, V>, key: string, make: () => V): V {
  const found = map.get(key);
  if (found !== undefined) return found;
  const made = make();
  map.set(key, made);
  return made;
}

function under<V>(rec: Record<string, V>, key: string, make: () => V): V {
  const found = rec[key];
  if (found !== undefined) return found;
  const made = make();
  rec[key] = made;
  return made;
}

interface Carried {
  readonly zh: string;
  readonly enSource: string;
  readonly enHere: string | undefined;
}

class Ledger {
  readonly work: Work;
  readonly hash: Hash;
  readonly clashes = new Map<string, Set<string>>();
  readonly where = new Map<string, Set<string>>();

  constructor(book: Book, hash: Hash) {
    this.hash = hash;
    this.work = JSON.parse(JSON.stringify(book)) as Work;
    for (const pack of Object.values(this.work.packs)) {
      for (const [d, ids] of Object.entries(pack)) for (const id of Object.keys(ids)) this.seen(d, id);
    }
    for (const [d, ids] of Object.entries(this.work.catalog)) for (const id of Object.keys(ids)) this.seen(d, id);
    for (const [d, list] of Object.entries(this.work.added)) for (const x of list) this.seen(d, hash(x.s, x.ctx ?? ""));
  }

  seen(d: string, id: string): void {
    within(this.where, id, () => new Set<string>()).add(d);
  }

  domainsOf(id: string): string[] {
    return [...(this.where.get(id) ?? [])].sort();
  }

  text(loc: string, d: string, id: string): string | undefined {
    return this.work.packs[loc]?.[d]?.[id];
  }

  put(loc: string, d: string, id: string, value: string, label: string): void {
    const pack = under<Record<string, Record<string, string>>>(this.work.packs, loc, () => ({}));
    const lines = under<Record<string, string>>(pack, d, () => ({}));
    const was = lines[id];
    if (was !== undefined && was !== value) {
      within(this.clashes, `${d} ${label} [${loc}]`, () => new Set([was])).add(value);
      return;
    }
    lines[id] = value;
  }

  carry(d: string, oldId: string, newId: string, s: string, ctx: string, label: string, sentence?: Carried): void {
    if (oldId === newId) return;
    for (const loc of Object.keys(this.work.packs)) {
      if (sentence && (loc === "en" || loc === "zh-Hans")) continue;
      const value = this.text(loc, d, oldId);
      if (value !== undefined) this.put(loc, d, newId, value, label);
    }
    if (sentence) {
      this.put("zh-Hans", d, newId, this.text("zh-Hans", d, oldId) ?? sentence.zh, label);
      const english = sentence.enHere ?? this.text("en", d, oldId);
      if (english !== undefined && english !== sentence.enSource) this.put("en", d, newId, english, label);
    }
    const line = this.work.catalog[d]?.[oldId];
    if (line) under<Record<string, Entry>>(this.work.catalog, d, () => ({}))[newId] = relined(line, s, ctx);
    const added = under(this.work.added, d, () => []);
    const old = added.find((x) => this.hash(x.s, x.ctx ?? "") === oldId);
    if (old && !added.some((x) => this.hash(x.s, x.ctx ?? "") === newId)) {
      const english = sentence ? this.text("en", d, newId) : typeof old.en === "string" ? old.en : undefined;
      added.push({ ...relined(old, s, ctx, ["en"]), ...(english !== undefined ? { en: english } : {}) });
    } else if (sentence && !line && !old && !added.some((x) => this.hash(x.s, x.ctx ?? "") === newId)) {
      const english = this.text("en", d, newId);
      added.push({ s, ...(ctx ? { ctx } : {}), ...(english !== undefined ? { en: english } : {}) });
    }
    const meta = this.work.meta[d];
    if (meta?.key?.includes(oldId) && !meta.key.includes(newId)) meta.key.push(newId);
    const prev = meta?.prev?.[oldId];
    if (meta?.prev && prev) meta.prev[newId] = [...new Set([...(meta.prev[newId] ?? []), ...prev])];
    this.seen(d, newId);
  }

  problems(): string[] {
    return [...this.clashes].map(([key, values]) => `collision: ${key} ← ${[...values].map((v) => JSON.stringify(v)).join(", ")}`);
  }

  book(): Book {
    return this.work;
  }
}

interface Source {
  readonly root: string;
  readonly rel: string;
  readonly text: string;
  readonly ast: AstNode;
  readonly loc: string;
  readonly shared: ReadonlyMap<string, Binding>;
  readonly keys: ReadonlyMap<string, Binding>;
  readonly own: readonly string[];
}

function sources(root: string, book: Book, only: (rel: string) => boolean, keep: readonly string[], calls = false): Source[] {
  const files = codeFiles(root);
  const known = new Set(Object.values(book.packs).flatMap((p) => Object.keys(p)));
  const localeOf = localesOf(root, files, (d) => known.has(d));
  const none = new Map<string, Binding>();
  const wordsOf = calls ? appWordsOf(root, files) : { names: () => none, keys: () => none };
  const out: Source[] = [];
  for (const file of files) {
    const rel = relative(root, file).replace(/\\/g, "/");
    if (!only(rel) || keep.includes(rel)) continue;
    const text = readFileSync(file, "utf8");
    if (!CJK.test(text)) continue;
    const app = appOf(rel);
    const own = app ? [app, `pol-${app}`].filter((d) => known.has(d)) : [];
    out.push({
      root,
      rel,
      text,
      ast: parseModule(text, rel),
      loc: localeOf(rel, text),
      shared: wordsOf.names(rel),
      keys: wordsOf.keys(rel),
      own,
    });
  }
  return out;
}

function testFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, inTest: boolean): void => {
    if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return;
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "dist" || name === "vendor" || name === ".git") continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path, inTest || name === "test");
      else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts") && (inTest || /\.test\.tsx?$/.test(name))) {
        if (CJK.test(readFileSync(path, "utf8"))) out.push(path);
      }
    }
  };
  for (const top of ["apps", "packages", "market"]) walk(join(root, top), false);
  return out;
}

function contextsSaid(root: string): Set<string> {
  const out = new Set<string>();
  for (const file of codeFiles(root)) {
    const text = readFileSync(file, "utf8");
    if (!text.includes("$ctx")) continue;
    walkAst(parseModule(text, file), (node) => {
      if (propKey(node) !== "$ctx") return;
      const v = staticStringValue(node.value);
      if (v !== undefined) out.add(v);
    });
  }
  return out;
}

const at = (src: Source, node: AstNode): string => `${src.rel}:${lineColOf(src.text, node.start).line}`;

/** Every `$ctx` and `$note` the code and its tests write in Chinese said in English, in kept files too; each sentence's id follows its new context. */
export function moveContexts(root: string, book: Book, data: MoveData, hash: Hash = localeHashId): Moved {
  const ledger = new Ledger(book, hash);
  const problems: string[] = [];
  const texts = new Map<string, string>();
  const ctxIds = new Map<string, string>();
  const tests = testFiles(root).map((file): Source => {
    const rel = relative(root, file).replace(/\\/g, "/");
    const text = readFileSync(file, "utf8");
    return { root, rel, text, ast: parseModule(text, rel), loc: "", shared: new Map(), keys: new Map(), own: [] };
  });
  for (const src of [...sources(root, book, () => true, []), ...tests]) {
    const edits: Edit[] = [];
    walkAst(src.ast, (node) => {
      const key = propKey(node);
      if (key !== "$ctx" && key !== "$note") return;
      const value = staticStringValue(node.value);
      if (value === undefined || !CJK.test(value)) return;
      const english = (key === "$ctx" ? data.ctx : data.note)[value];
      if (english === undefined) {
        problems.push(`${at(src, node)}: ${JSON.stringify(value)} has no English in ${DATA} ${key.slice(1)}`);
        return;
      }
      if (key === "$ctx") ctxIds.set(value, english);
      const v = node.value as AstNode;
      edits.push({ start: v.start, end: v.end, text: JSON.stringify(english) });
    });
    if (edits.length > 0) texts.set(src.rel, edited(src.text, edits));
  }
  for (const [zhCtx, enCtx] of Object.entries(data.ctx)) ctxIds.set(zhCtx, enCtx);
  for (const s of liveOf(root).said) {
    for (const [zhCtx, enCtx] of ctxIds) {
      const oldId = hash(s, zhCtx);
      for (const d of ledger.domainsOf(oldId)) ledger.carry(d, oldId, hash(s, enCtx), s, enCtx, `${JSON.stringify(s)} (${enCtx})`);
    }
  }
  problems.push(...ledger.problems());
  return { book: ledger.book(), texts: problems.length > 0 ? new Map() : texts, problems, left: [] };
}

interface Occurrence {
  readonly node: AstNode;
  readonly parent: AstNode | undefined;
  readonly zh: string;
  readonly said: Said | undefined;
  readonly also: readonly string[];
}

const TYPE_WORD_DOMAINS = ["pol-vault", "pol-perm"];

function isTypeWord(parent: AstNode | undefined, ancestors: readonly AstNode[]): boolean {
  if (parent?.type !== "Property" || propKey(parent) !== "word") return false;
  return ancestors.some((a) => {
    const callee = a.type === "CallExpression" ? (a.callee as AstNode | undefined) : undefined;
    return callee?.type === "Identifier" && callee.name === "declareTypes";
  });
}

function callArgs(said: Said): AstNode[] {
  return ((said.call.arguments as AstNode[] | undefined) ?? []).map((a) => unwrapExpr(a) ?? a);
}

function ctxEdit(src: Source, said: Said, ctx: string): Edit | string {
  const [, second] = callArgs(said);
  const pair = `$ctx: ${JSON.stringify(ctx)}`;
  if (!second) return { start: said.arg.end, end: said.arg.end, text: `, { ${pair} }` };
  if (second.type !== "ObjectExpression")
    return `${at(src, said.call)}: the call's second argument is no object literal; write its $ctx ${JSON.stringify(ctx)} by hand`;
  for (const p of (second.properties as AstNode[]) ?? []) {
    if (propKey(p) === "$ctx") return { start: (p.value as AstNode).start, end: (p.value as AstNode).end, text: JSON.stringify(ctx) };
  }
  return { start: second.start + 1, end: second.start + 1, text: ` ${pair},` };
}

/**
 * The Chinese sentences the files under `only` (paths or folders) say, in English: each literal becomes the English
 * the domain its call reads shows (the file's domain for a literal held apart from its call, or os where the call
 * falls back to it), the Chinese goes to zh-Hans under the new id there, and every other pack follows. Another domain
 * that says the same Chinese keeps its id until its own file moves. Run after `moveContexts`.
 */
export function moveSentences(root: string, book: Book, data: MoveData, only: readonly string[], hash: Hash = localeHashId): Moved {
  const ledger = new Ledger(book, hash);
  const problems: string[] = [];
  const texts = new Map<string, string>();
  const en = book.packs.en ?? {};
  const contexts = new Set<string>(["", ...MANIFEST, ...contextsSaid(root)]);
  for (const ids of Object.values(book.catalog)) for (const e of Object.values(ids)) if (e.ctx) contexts.add(e.ctx);
  for (const list of Object.values(book.added)) for (const x of list) if (x.ctx) contexts.add(x.ctx);
  const inside = (rel: string): boolean => only.some((p) => rel === p || rel.startsWith(p.endsWith("/") ? p : `${p}/`));
  const left: string[] = [];
  const fixes = new Map(data.fix.map((f) => [`${f.domain}\u0004${data.ctx[f.ctxZh] ?? f.ctxZh}\u0004${f.zh}`, f]));
  const fallbacks: { at: string; zh: string; en: string; domain: string; home: string; id: string }[] = [];
  const appTokens = appTokensOf(root);
  for (const src of sources(root, book, inside, data.keep, true)) {
    const calls = new Map<AstNode, Said>();
    const read = new Set<string>([src.loc, ...src.own]);
    for (const said of saidIn(src.ast, src.text, src.loc, src.shared, src.keys)) {
      if (said.arg.type === "Literal" || said.arg.type === "TemplateLiteral") calls.set(said.arg, said);
      read.add(said.domain);
    }
    read.add("os");
    const found: Occurrence[] = [];
    const tokens = tokensOf(src.ast, appTokens(src.rel));
    walkAst(src.ast, (node, ancestors) => {
      if (node.type !== "Literal" && !(node.type === "TemplateLiteral" && ((node.expressions as unknown[]) ?? []).length === 0)) return;
      const zh = staticStringValue(node);
      if (zh === undefined || !CJK.test(zh)) return;
      const parent = ancestors[ancestors.length - 1];
      if (parent?.type === "Property" && parent.key === node) return;
      if (parent?.type === "Property" && (propKey(parent) === "$ctx" || propKey(parent) === "$note")) return;
      if (parent && /^(Import|Export)/.test(parent.type)) return;
      if (parent?.type?.startsWith("TS")) return;
      if (isCompared(node, parent)) return;
      const said = calls.get(node);
      if (!said && !/\p{L}/u.test(zh)) return;
      found.push({ node, parent, zh, said, also: !said && isTypeWord(parent, ancestors) ? TYPE_WORD_DOMAINS : [] });
    });
    const edits: Edit[] = [];
    for (const o of found.filter((f) => f.said !== undefined || !tokens.has(f.zh))) {
      const reach = o.said ? [...new Set([o.said.domain, ...(o.said.allowOs ? ["os"] : [])])] : [...new Set([...read, ...o.also])];
      const homeOf = (id: string): string | undefined => reach.find((d) => en[d]?.[id] !== undefined);
      const ctxs = o.said ? [o.said.ctx] : [...contexts].filter((c) => homeOf(hash(o.zh, c)) !== undefined);
      const first = ctxs[0];
      const home = first === undefined ? undefined : homeOf(hash(o.zh, first));
      if (first === undefined || home === undefined) {
        if (o.said) problems.push(`${at(src, o.node)}: ${JSON.stringify(o.zh)} has no English in ${reach.join(" or ")}`);
        else {
          const elsewhere = [...new Set([...contexts].flatMap((c) => ledger.domainsOf(hash(o.zh, c))))];
          if (elsewhere.length > 0) {
            left.push(
              `${at(src, o.node)}: ${JSON.stringify(o.zh)} is known in ${elsewhere.join(", ")}, not in ${reach.join(" or ")}; move it by hand`,
            );
          }
        }
        continue;
      }
      const firstId = hash(o.zh, first);
      const fix = fixes.get(`${home}\u0004${first}\u0004${o.zh}`);
      const enSource = fix?.do === "en" ? fix.value : (en[home]?.[firstId] as string);
      const want = placeholders(o.zh);
      const got = placeholders(enSource);
      if (want.join() !== got.join() && !eachPassed(o, want, got)) {
        problems.push(
          `${at(src, o.node)}: placeholders: ${JSON.stringify(o.zh)} says ${want.map((p) => `{${p}}`).join(" ") || "none"}, its English ${JSON.stringify(enSource)} says ${got.map((p) => `{${p}}`).join(" ") || "none"}`,
        );
        continue;
      }
      let newFirst = first;
      if (fix?.do === "ctx") {
        if (!o.said) {
          problems.push(
            `${at(src, o.node)}: ${JSON.stringify(o.zh)} needs $ctx ${JSON.stringify(fix.value)} but is said away from its call; give it English instead`,
          );
          continue;
        }
        const edit = ctxEdit(src, o.said, fix.value);
        if (typeof edit === "string") {
          problems.push(edit);
          continue;
        }
        edits.push(edit);
        newFirst = fix.value;
      }
      edits.push({ start: o.node.start, end: o.node.end, text: quoted(o.parent, enSource) });
      if (o.said && home !== o.said.domain) {
        fallbacks.push({ at: at(src, o.node), zh: o.zh, en: enSource, domain: o.said.domain, home, id: hash(enSource, newFirst) });
      }
      for (const c of ctxs) {
        const oldId = hash(o.zh, c);
        const ctx = c === first ? newFirst : c;
        const label = `${JSON.stringify(enSource)}${ctx ? ` (${ctx})` : ""}`;
        const into = o.said ? [homeOf(oldId)] : reach.filter((d) => en[d]?.[oldId] !== undefined);
        for (const d of into) {
          if (d === undefined) continue;
          ledger.carry(d, oldId, hash(enSource, ctx), enSource, ctx, label, {
            zh: o.zh,
            enSource,
            enHere: c === first && d === home ? enSource : undefined,
          });
        }
      }
    }
    if (edits.length > 0) texts.set(src.rel, edited(src.text, edits));
  }
  for (const f of fallbacks) {
    const own = ledger.text("zh-Hans", f.domain, f.id);
    if (own !== undefined && own !== f.zh) {
      problems.push(
        `${f.at}: shadow: ${JSON.stringify(f.zh)} is ${f.home}'s ${JSON.stringify(f.en)}, which ${f.domain} says as ${JSON.stringify(own)}; give the call a $ctx in words-move.json so it keeps ${f.home}'s words`,
      );
    }
  }
  problems.push(...ledger.problems());
  return { book: ledger.book(), texts: problems.length > 0 ? new Map() : texts, problems, left };
}

if (import.meta.main) {
  const root = new URL("..", import.meta.url).pathname;
  const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const data = JSON.parse(readFileSync(join(root, DATA), "utf8")) as MoveData;
  const out = process.argv.includes("--contexts")
    ? moveContexts(root, readBook(root), data)
    : moveSentences(root, readBook(root), data, args);
  for (const p of out.problems) console.error(p);
  for (const l of out.left) console.info(`left: ${l}`);
  if (out.problems.length > 0) process.exit(1);
  if (process.argv.includes("--write")) {
    for (const [rel, text] of out.texts) writeFileSync(join(root, rel), text);
    writeBook(root, out.book);
    writeBook(root, pruned(readBook(root), liveOf(root)).book);
    execFileSync("node", [join(root, "scripts/hant-words.ts")], { stdio: "inherit" });
  }
  console.info(`${out.texts.size} file(s) ${process.argv.includes("--write") ? "moved" : "would move"} to English`);
}
