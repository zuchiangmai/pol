import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AstNode, parseModule, staticStringValue, unwrapExpr, walkAst } from "./ast.ts";
import { localeHashId } from "./i18n-audit.ts";

const L10N = "packages/locale/src/locale/l10n";
const CODE = ["apps", "packages", "market"];
const SKIP = new Set(["node_modules", "dist", "test", "l10n", "vendor", "fixtures", ".git"]);
const MANIFEST = new Set(["manifest.name", "manifest.about"]);

/** One catalogue line: a source sentence and how it is said. */
export interface Entry {
  readonly s: string;
  readonly ctx?: string;
  readonly prev?: readonly string[];
  readonly [more: string]: unknown;
}

/** One line of added.json: a sentence pol added after V0.2, with its English. */
export interface Added {
  readonly s: string;
  readonly ctx?: string;
  readonly [more: string]: unknown;
}

/** Per domain: the critical ids, and each id's earlier ids whose translations still serve while it has none. */
export interface MetaDomain {
  readonly key?: readonly string[];
  readonly prev?: Readonly<Record<string, readonly string[]>>;
}

type Pack = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** The language files under l10n: catalogue, added sentences, meta and every built-in pack by locale. */
export interface Book {
  readonly catalog: Readonly<Record<string, Readonly<Record<string, Entry>>>>;
  readonly added: Readonly<Record<string, readonly Added[]>>;
  readonly meta: Readonly<Record<string, MetaDomain>>;
  readonly packs: Readonly<Record<string, Pack>>;
}

/** What the code says: every string it writes, and each sentence said with a context as `ctx\u0004sentence`. */
export interface Live {
  readonly said: ReadonlySet<string>;
  readonly pairs: ReadonlySet<string>;
}

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;

/** Reads the language files of the repository at `root`. */
export function readBook(root: string): Book {
  const dir = join(root, L10N);
  const packs: Record<string, Pack> = {};
  for (const name of readdirSync(join(dir, "packs")).sort()) {
    if (name.endsWith(".json")) packs[name.slice(0, -".json".length)] = readJson<Pack>(join(dir, "packs", name));
  }
  return {
    catalog: readJson(join(dir, "catalog.json")),
    added: readJson(join(dir, "added.json")),
    meta: readJson(join(dir, "meta.json")),
    packs,
  };
}

const json = (o: unknown, indent: number): string => `${JSON.stringify(o, null, indent)}\n`;

/** Writes `book` over the language files of the repository at `root`, each in the layout it already has. */
export function writeBook(root: string, book: Book): void {
  const dir = join(root, L10N);
  writeFileSync(join(dir, "catalog.json"), json(book.catalog, 1));
  writeFileSync(join(dir, "added.json"), json(book.added, 2));
  writeFileSync(join(dir, "meta.json"), json(book.meta, 1));
  for (const [loc, pack] of Object.entries(book.packs)) writeFileSync(join(dir, "packs", `${loc}.json`), json(pack, 1));
}

function files(dir: string, out: string[] = []): string[] {
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return out;
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, out);
    else if (/\.(ts|tsx|html)$/.test(name) && !/\.(test|d)\.tsx?$/.test(name)) out.push(path);
    else if (name.endsWith(".json") && name !== "package-lock.json") out.push(path);
  }
  return out;
}

function jsonStrings(value: unknown, out: Set<string>): void {
  if (typeof value === "string") out.add(value);
  else if (Array.isArray(value)) for (const v of value) jsonStrings(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) jsonStrings(v, out);
}

const keyName = (prop: AstNode): string | undefined => {
  const key = prop.key as AstNode | undefined;
  return key?.type === "Identifier" ? String(key.name) : staticStringValue(key);
};

function ctxOf(node: unknown, objects: ReadonlyMap<string, string>): string | undefined {
  const n = unwrapExpr(node);
  if (n?.type === "Identifier") return objects.get(String(n.name));
  if (n?.type !== "ObjectExpression") return staticStringValue(n);
  for (const p of (n.properties as AstNode[]) ?? []) {
    if (p.type === "SpreadElement") {
      const spread = ctxOf(p.argument, objects);
      if (spread !== undefined) return spread;
    } else if (keyName(p) === "$ctx") return staticStringValue(p.value);
  }
  return undefined;
}

function saidIn(ast: AstNode, said: Set<string>, pairs: Set<string>): void {
  const strings = new Map<string, string>();
  const objects = new Map<string, string>();
  walkAst(ast, (node) => {
    if (node.type === "Literal" || (node.type === "TemplateLiteral" && ((node.expressions as unknown[]) ?? []).length === 0)) {
      const v = staticStringValue(node);
      if (v !== undefined) said.add(v);
    } else if (node.type === "VariableDeclarator" && (node.id as AstNode)?.type === "Identifier") {
      const name = String((node.id as AstNode).name);
      const init = unwrapExpr(node.init);
      const v = staticStringValue(init);
      if (v !== undefined) strings.set(name, v);
      else if (init?.type === "ObjectExpression") {
        const ctx = ctxOf(init, objects);
        if (ctx !== undefined) objects.set(name, ctx);
      }
    }
  });
  walkAst(ast, (node) => {
    if (node.type !== "CallExpression") return;
    const [first, second] = (node.arguments as unknown[]) ?? [];
    if (second === undefined) return;
    const a = unwrapExpr(first);
    const s = a?.type === "Identifier" ? strings.get(String(a.name)) : staticStringValue(a);
    const ctx = ctxOf(second, objects);
    if (s !== undefined && ctx) pairs.add(`${ctx}\u0004${s}`);
  });
}

/** Every string literal and JSON string value under apps, packages and market (tests and l10n left out), and each sentence a call says with a context. */
export function liveOf(root: string): Live {
  const said = new Set<string>();
  const pairs = new Set<string>();
  for (const path of CODE.flatMap((d) => files(join(root, d)))) {
    const text = readFileSync(path, "utf8");
    if (path.endsWith(".html")) {
      for (const m of text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
        if (m[1]?.trim()) saidIn(parseModule(m[1], `${path}.js`), said, pairs);
      }
    } else if (!path.endsWith(".json")) saidIn(parseModule(text, path), said, pairs);
    else {
      try {
        jsonStrings(JSON.parse(text), said);
      } catch {}
    }
  }
  return { said, pairs };
}

const entries = (o: Readonly<Record<string, unknown>>): number => Object.keys(o).length;

/**
 * The book without the sentences the code no longer says, or no longer says in their context: their catalogue and
 * added.json lines, their meta, and every pack entry no live sentence (nor a live sentence's earlier wording) owns.
 * An app's name and summary stay (`manifest.*` contexts): records written before keep naming apps by them.
 */
export function pruned(book: Book, live: Live, hash: (s: string, ctx?: string) => string = localeHashId) {
  const keep = (s: string, ctx = ""): boolean => MANIFEST.has(ctx) || (live.said.has(s) && (ctx === "" || live.said.has(ctx)));
  const ids = new Set<string>();
  for (const s of live.said) {
    ids.add(hash(s));
    for (const ctx of MANIFEST) ids.add(hash(s, ctx));
  }
  for (const pair of live.pairs) {
    const at = pair.indexOf("\u0004");
    ids.add(hash(pair.slice(at + 1), pair.slice(0, at)));
  }
  let sentences = 0;
  const catalog: Record<string, Record<string, Entry>> = {};
  for (const [d, lines] of Object.entries(book.catalog)) {
    const kept: Record<string, Entry> = {};
    for (const [id, e] of Object.entries(lines)) {
      if (!keep(e.s, e.ctx)) {
        sentences++;
        continue;
      }
      kept[id] = e;
      ids.add(id);
      for (const old of e.prev ?? []) ids.add(old);
    }
    if (entries(kept) > 0 || entries(lines) === 0) catalog[d] = kept;
  }
  const added: Record<string, Added[]> = {};
  for (const [d, list] of Object.entries(book.added)) {
    const kept = list.filter((x) => keep(x.s, x.ctx));
    sentences += list.length - kept.length;
    for (const x of kept) ids.add(hash(x.s, x.ctx ?? ""));
    if (kept.length > 0 || list.length === 0) added[d] = kept;
  }
  const meta: Record<string, MetaDomain> = {};
  for (const [d, m] of Object.entries(book.meta)) {
    const prev = Object.fromEntries(Object.entries(m.prev ?? {}).filter(([id]) => ids.has(id)));
    for (const olds of Object.values(prev)) for (const old of olds) ids.add(old);
    const key = (m.key ?? []).filter((id) => ids.has(id));
    const out: { key?: string[]; prev?: Record<string, readonly string[]> } = {};
    if (key.length > 0) out.key = key;
    if (entries(prev) > 0) out.prev = prev;
    if (entries(out) > 0) meta[d] = out;
  }
  let dropped = 0;
  const packs: Record<string, Record<string, Record<string, string>>> = {};
  for (const [loc, pack] of Object.entries(book.packs)) {
    const out: Record<string, Record<string, string>> = {};
    for (const [d, lines] of Object.entries(pack)) {
      const kept = Object.fromEntries(Object.entries(lines).filter(([id]) => ids.has(id)));
      dropped += entries(lines) - entries(kept);
      if (entries(kept) > 0 || entries(lines) === 0) out[d] = kept;
    }
    packs[loc] = out;
  }
  return { book: { catalog, added, meta, packs } satisfies Book, dropped: { sentences, entries: dropped } };
}

if (import.meta.main) {
  const root = new URL("..", import.meta.url).pathname;
  const out = pruned(readBook(root), liveOf(root));
  if (process.argv.includes("--write")) writeBook(root, out.book);
  console.info(`${out.dropped.sentences} sentence(s) and ${out.dropped.entries} pack entries the code no longer says`);
}
