import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AstNode, parseModule, staticStringValue, unwrapExpr, walkAst } from "./ast.ts";
import { localeHashId } from "./i18n-audit.ts";

const L10N = "packages/locale/src/locale/l10n";
const CODE = ["apps", "packages", "market"];
const SKIP = new Set(["node_modules", "dist", "test", "vendor", "fixtures", ".git"]);
const MANIFEST = new Set(["manifest.name", "manifest.about"]);

export interface Entry {
  readonly s: string;
  readonly ctx?: string;
  readonly prev?: readonly string[];
  readonly [more: string]: unknown;
}

export interface MetaDomain {
  readonly key?: readonly string[];
  readonly prev?: Readonly<Record<string, readonly string[]>>;
}

type Pack = Readonly<Record<string, Readonly<Record<string, string>>>>;

export interface Book {
  readonly catalog: Readonly<Record<string, Readonly<Record<string, Entry>>>>;
  readonly meta: Readonly<Record<string, MetaDomain>>;
  readonly packs: Readonly<Record<string, Pack>>;
}

export interface Live {
  readonly said: ReadonlySet<string>;
  readonly pairs: ReadonlySet<string>;
}

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;

export function readBook(root: string): Book {
  const dir = join(root, L10N);
  const packs: Record<string, Pack> = {};
  for (const name of readdirSync(join(dir, "packs")).sort()) {
    if (name.endsWith(".json")) packs[name.slice(0, -".json".length)] = readJson<Pack>(join(dir, "packs", name));
  }
  const hansDir = join(dir, "hans");
  if (statSync(hansDir, { throwIfNoEntry: false })?.isDirectory()) {
    const hans: Record<string, Record<string, string>> = {};
    for (const name of readdirSync(hansDir).sort()) {
      if (name.endsWith(".json")) {
        hans[name.slice(0, -".json".length)] = readJson<Record<string, string>>(join(hansDir, name));
      }
    }
    packs["zh-Hans"] = hans;
  }
  return {
    catalog: readJson(join(dir, "catalog.json")),
    meta: readJson(join(dir, "meta.json")),
    packs,
  };
}

const json = (o: unknown, indent: number): string => `${JSON.stringify(o, null, indent)}\n`;

const sortRecord = (entries: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(
    Object.keys(entries)
      .sort()
      .map((k) => [k, entries[k] as string]),
  );

function writeBook(root: string, book: Book): void {
  const dir = join(root, L10N);
  writeFileSync(join(dir, "catalog.json"), json(book.catalog, 1));
  writeFileSync(join(dir, "meta.json"), json(book.meta, 1));
  for (const [loc, pack] of Object.entries(book.packs)) {
    if (loc === "zh-Hans") {
      const hansDir = join(dir, "hans");
      mkdirSync(hansDir, { recursive: true });
      const wanted = new Set<string>();
      for (const domain of Object.keys(pack).sort()) {
        const file = `${domain}.json`;
        wanted.add(file);
        writeFileSync(join(hansDir, file), json(sortRecord(pack[domain] ?? {}), 2));
      }
      for (const existing of readdirSync(hansDir)) {
        if (existing.endsWith(".json") && !wanted.has(existing)) rmSync(join(hansDir, existing), { force: true });
      }
      continue;
    }
    const sortedPack = Object.fromEntries(
      Object.keys(pack)
        .sort()
        .map((domain) => [domain, sortRecord(pack[domain] ?? {})]),
    );
    writeFileSync(join(dir, "packs", `${loc}.json`), json(sortedPack, 1));
  }
}

function files(dir: string, out: string[] = [], inL10n = false): string[] {
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return out;
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const isL10n = inL10n || name === "l10n";
    if (isL10n && (name === "packs" || name === "hans")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, out, isL10n);
    else if (/\.(ts|tsx|html)$/.test(name) && !/\.(test|d)\.tsx?$/.test(name)) out.push(path);
    else if (!isL10n && name.endsWith(".json") && name !== "package-lock.json") out.push(path);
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

function ctxOf(node: unknown, objects: ReadonlyMap<string, string>, strings: ReadonlyMap<string, string>): string | undefined {
  const n = unwrapExpr(node);
  if (n?.type === "Identifier") return objects.get(String(n.name));
  if (n?.type !== "ObjectExpression") return staticStringValue(n);
  for (const p of (n.properties as AstNode[]) ?? []) {
    if (p.type === "SpreadElement") {
      const spread = ctxOf(p.argument, objects, strings);
      if (spread !== undefined) return spread;
    } else if (keyName(p) === "$ctx") {
      const val = unwrapExpr(p.value);
      return val?.type === "Identifier" ? strings.get(String(val.name)) : staticStringValue(val);
    }
  }
  return undefined;
}

function saidIn(ast: AstNode, said: Set<string>, pairs: Set<string>): void {
  const fileSaid = new Set<string>();
  const fileCtxs = new Set<string>();
  const strings = new Map<string, string>();
  const objects = new Map<string, string>();
  walkAst(ast, (node) => {
    if (node.type === "Literal" || (node.type === "TemplateLiteral" && ((node.expressions as unknown[]) ?? []).length === 0)) {
      const v = staticStringValue(node);
      if (v !== undefined) {
        said.add(v);
        fileSaid.add(v);
      }
    } else if (node.type === "VariableDeclarator" && (node.id as AstNode)?.type === "Identifier") {
      const name = String((node.id as AstNode).name);
      const init = unwrapExpr(node.init);
      const v = staticStringValue(init);
      if (v !== undefined) strings.set(name, v);
      else if (init?.type === "ObjectExpression") {
        const ctx = ctxOf(init, objects, strings);
        if (ctx !== undefined) {
          objects.set(name, ctx);
          fileCtxs.add(ctx);
        }
      }
    }
  });
  walkAst(ast, (node) => {
    if (node.type === "Property" && keyName(node) === "$ctx") {
      const val = unwrapExpr(node.value);
      const ctx = val?.type === "Identifier" ? strings.get(String(val.name)) : staticStringValue(val);
      if (ctx) fileCtxs.add(ctx);
      return;
    }
    if (node.type !== "CallExpression") return;
    const [first, second] = (node.arguments as unknown[]) ?? [];
    if (second === undefined) return;
    const a = unwrapExpr(first);
    const s = a?.type === "Identifier" ? strings.get(String(a.name)) : staticStringValue(a);
    const ctx = ctxOf(second, objects, strings);
    if (s !== undefined && ctx) pairs.add(`${ctx}\u0004${s}`);
  });
  for (const ctx of fileCtxs) {
    for (const s of fileSaid) pairs.add(`${ctx}\u0004${s}`);
  }
}

export function wordIdsIn(files: readonly string[]): Set<string> {
  const said = new Set<string>();
  const pairs = new Set<string>();
  for (const path of files) saidIn(parseModule(readFileSync(path, "utf8"), path), said, pairs);
  return idsOf({ said, pairs }, localeHashId);
}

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

function idsOf(live: Live, hash: (s: string, ctx?: string) => string): Set<string> {
  const ids = new Set<string>();
  for (const s of live.said) {
    ids.add(hash(s));
    for (const ctx of MANIFEST) ids.add(hash(s, ctx));
  }
  for (const pair of live.pairs) {
    const at = pair.indexOf("\u0004");
    ids.add(hash(pair.slice(at + 1), pair.slice(0, at)));
  }
  return ids;
}

export function pruned(book: Book, live: Live, hash: (s: string, ctx?: string) => string = localeHashId) {
  const keep = (s: string, ctx = ""): boolean => MANIFEST.has(ctx) || (live.said.has(s) && (ctx === "" || live.said.has(ctx)));
  const ids = idsOf(live, hash);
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
  return { book: { catalog, meta, packs } satisfies Book, dropped: { sentences, entries: dropped } };
}

export interface Lost {
  readonly domain: string;
  readonly id: string;
  readonly text: string;
}

function gitOut(root: string, args: readonly string[]): string | undefined {
  try {
    return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return undefined;
  }
}

export function lostSince(root: string, ref: string): Lost[] {
  const dir = `${L10N}/hans`;
  const base = gitOut(root, ["merge-base", ref, "HEAD"])?.trim();
  const before = base ? gitOut(root, ["ls-tree", "--name-only", `${base}:${dir}`]) : undefined;
  if (!before) return [];
  const listed = (names: readonly string[]): string[] => names.filter((name) => name.endsWith(".json"));
  const was = new Set(listed(before.split("\n")));
  const now = statSync(join(root, dir), { throwIfNoEntry: false }) ? listed(readdirSync(join(root, dir))) : [];
  const touched = new Set(
    listed((gitOut(root, ["diff", "--name-only", "--no-renames", base ?? "", "--", dir]) ?? "").split("\n")).map((file) =>
      file.slice(dir.length + 1),
    ),
  );
  const added = new Set<string>();
  const removed: Lost[] = [];
  for (const name of new Set([...touched, ...now.filter((n) => !was.has(n))])) {
    const old = was.has(name) ? (JSON.parse(gitOut(root, ["show", `${base}:${dir}/${name}`]) ?? "{}") as Record<string, string>) : {};
    const kept = now.includes(name) ? readJson<Record<string, string>>(join(root, dir, name)) : {};
    for (const id of Object.keys(kept)) if (old[id] === undefined) added.add(id);
    const domain = name.slice(0, -".json".length);
    for (const [id, text] of Object.entries(old)) if (kept[id] === undefined) removed.push({ domain, id, text });
  }
  const gone = removed.filter((x) => !added.has(x.id));
  if (gone.length === 0) return [];
  const said = idsOf(liveOf(root), localeHashId);
  return gone.filter((x) => said.has(x.id));
}

export const lostProblem = (x: Lost): string =>
  `${L10N}/hans/${x.domain}.json: lost-zh-Hans: "${x.id}" (${JSON.stringify(x.text)}) was taken out, and the code still says its sentence — Fix: put the entry back; node scripts/words-live.ts --write takes out what the code no longer says`;

if (import.meta.main) {
  const root = new URL("..", import.meta.url).pathname;
  const out = pruned(readBook(root), liveOf(root));
  if (process.argv.includes("--write")) writeBook(root, out.book);
  console.info(`${out.dropped.sentences} sentence(s) and ${out.dropped.entries} pack entries the code no longer says`);
}
