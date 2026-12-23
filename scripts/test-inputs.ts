import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, posix } from "node:path";
import { normalizeLockfileForDeps } from "./lockfile-digest.ts";
import { type PathScan, scanPaths, type Token, tokenize } from "./test-paths.ts";
import { Sentences, type Words } from "./test-words.ts";

const GROUPS = ["apps", "packages", "packages/client", "market", "vendor"] as const;
const TEST_ROOTS: ReadonlySet<string> = new Set(["apps", "packages", "market", "scripts"]);
const SKIP_DIRS = new Set([".git", "node_modules", "dist", ".worktrees", ".delta", ".claude", ".cache"]);
const RUNNER_FILES = [
  ".node-version",
  "package.json",
  "tsconfig.json",
  "scripts/lockfile-digest.ts",
  "scripts/test-cache.ts",
  "scripts/test-digests.ts",
  "scripts/test-inputs.ts",
  "scripts/test-paths.ts",
  "scripts/test-shard.ts",
  "scripts/test-words.ts",
] as const;
const RUNNER_ENTRIES = ["vitest.config.ts", "packages/locale/test/hans-setup.ts"] as const;
const LOCKFILE = "package-lock.json";
const VECTORS = "vectors/";
const LOCALE = "packages/locale";
const L10N = `${LOCALE}/src/locale/l10n`;
const WORD_TABLE = new RegExp(`^${L10N}/(?:hans/|packs/[^/]+\\.json$|(?:catalog|meta|packs)\\.json$)`);
const SENTENCES = new RegExp(`^${L10N}/(?:hans/([^/]+)|packs/[^/]+|catalog)\\.json$`);
const WORDS = "words:";
const WORD_COUNTER = `${L10N}/coverage.ts`;
const WORD_LOOKUP = `${LOCALE}/src/locale/i18n.ts`;
const WORD_LOADER = `${L10N}/load.ts`;
const WORD_PACKER = "scripts/hant-words.ts";
const MARKET_BUILDER = "scripts/build-market.ts";
const CODE_RE = /\.[cm]?[jt]sx?$/;
const TEST_RE = /\.test\.[cm]?[jt]sx?$/;
const NOTE_RE = /(?:\.md|\/LICENSE[^/]*)$/;
const TOP_PATH = /^(?:\.\/)?(?:apps|packages|market|vendor|scripts|deploy|docs|vectors|\.github|\.agents)\//;
const PLAIN_PATH = /^[\w@.\-/*[\]{},+]+$/;
const ANCHOR = /import\.meta\.(?:dirname|filename|url|glob)|__dirname|__filename/;
const TOOL_ANCHOR =
  /process\.(?:cwd\s*\(|env\.(?:PWD|INIT_CWD))|\b(?:readdir|opendir)(?:Sync)?\s*\(\s*["'`]|["'`](?:\.\/)?(?:apps|packages|market|vendor|scripts|deploy|docs|vectors|\.github|\.agents)\//;
const META_VALUE = /=\s*import\.meta\s*[;,\n)]/;
const TOOL_CONFIG = /^(?:[\w-]+\.config\.[cm]?[jt]s|\.\w+rc(?:\.\w+)?|\.env(?:\.[\w.]+)?|tsconfig[\w.-]*\.json)$/;
const CONFIG_RE = /\.(?:ya?ml|json)$/;
const CONFIG_NAME = /(?<![\w@/-])(?:@[a-z0-9-]+\/)?[a-z0-9-]+/g;
const WORKSPACE_NAME = /["'`](@pol(?:-market)?\/[a-z0-9-]+(?:\/[a-z0-9-]+)*)["'`]/g;
const DYNAMIC = /(?<![.\w$])import\s*\(\s*(?!["'\s])/;
const SPECIFIER =
  /(?:\bfrom|\bimport|\bimport\s*\(|\bimportActual\s*(?:<[^;]*?>)?\(|\bURL\s*\((?=\s*(["'`])[^"'`\n]*\1\s*,\s*import\.meta\.url)|(?:\brequire|\.resolve)\s*\((?=\s*(["'`])[^"'`\n]*\2\s*\)))\s*(?:\/\*[^*]*\*\/\s*)?(["'`])([^"'`\n]+)\3/g;
const BUILTIN = new Set(builtinModules);

export function packageNameOfSpecifier(specifier: string): string | undefined {
  const bare = specifier.split("?")[0] ?? "";
  if (bare === "" || bare.startsWith(".") || bare.startsWith("/") || bare.startsWith("node:") || bare.includes(":")) return undefined;
  const parts = bare.split("/");
  const name = bare.startsWith("@") ? `${parts[0]}/${parts[1] ?? ""}` : (parts[0] ?? "");
  if (name === "" || name.endsWith("/") || BUILTIN.has(name)) return undefined;
  return name;
}

export interface ModuleScan {
  readonly specifiers: readonly string[];
  readonly computed: boolean;
  readonly prefixes: readonly string[];
  readonly globs: readonly string[];
}

function closing(tokens: readonly Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    const t = tokens[i];
    if (t?.kind !== "mark") continue;
    if (t.value === "(") depth++;
    else if (t.value === ")" && --depth === 0) return i;
  }
  return tokens.length;
}

function computedImports(tokens: readonly Token[]): readonly string[] {
  const mark = (i: number): string => (tokens[i]?.kind === "mark" ? (tokens[i]?.value ?? "") : "");
  return tokens.flatMap((t, i) => {
    if (t.kind === "template") return (t.holes ?? []).flatMap(computedImports);
    if (t.kind !== "word" || t.value !== "import" || mark(i + 1) !== "(" || mark(i - 1) === "." || tokens[i + 2]?.kind === "text")
      return [];
    const after = closing(tokens, i + 1) + 1;
    if (mark(after) === "{" || (mark(after) === ":" && (mark(i + 3) === ":" || mark(i + 3) === "?"))) return [];
    return [tokens[i + 2]?.kind === "template" ? (tokens[i + 2]?.pieces?.[0] ?? "") : ""];
  });
}

function globsIn(tokens: readonly Token[]): readonly string[] {
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i]?.value !== "glob" || tokens[i - 2]?.value !== "meta") continue;
    let open = i + 1;
    while (open < tokens.length && tokens[open]?.value !== "(") open++;
    i = closing(tokens, open);
    for (const t of tokens.slice(open, i)) if (t.kind === "text" && /^\.{0,2}\//.test(t.value)) out.push(t.value);
  }
  return out;
}

export function scanModule(text: string, tokens: () => readonly Token[] = () => tokenize(text).tokens): ModuleScan {
  const specifiers = new Set<string>();
  for (const m of text.matchAll(SPECIFIER)) {
    const spec = m[4] ?? "";
    if (!spec.includes("${")) specifiers.add(spec);
  }
  const prefixes = DYNAMIC.test(text) ? computedImports(tokens()) : [];
  return {
    specifiers: [...specifiers],
    computed: prefixes.length > 0,
    prefixes: prefixes.filter((prefix) => prefix !== ""),
    globs: text.includes("import.meta.glob") ? globsIn(tokens()) : [],
  };
}

export interface Repo {
  readonly files: ReadonlyMap<string, string>;
  readonly sorted: readonly string[];
  readonly text: (path: string) => string;
}

function sha256(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function readRepo(root: string): Repo {
  const files = new Map<string, string>();
  const kept = new Map<string, Buffer>();
  const walk = (rel: string): void => {
    for (const entry of readdirSync(rel === "" ? root : join(root, rel), { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
      const kind = entry.isSymbolicLink() ? statSync(join(root, path), { throwIfNoEntry: false }) : entry;
      if (kind?.isDirectory()) walk(path);
      else if (kind?.isFile()) {
        const bytes = readFileSync(join(root, path));
        files.set(path, sha256(bytes));
        if (CODE_RE.test(path) || path.endsWith(".json")) kept.set(path, bytes);
      }
    }
  };
  walk("");
  return {
    files,
    sorted: [...files.keys()].sort(),
    text: (path) => (kept.get(path) ?? readFileSync(join(root, path))).toString("utf8"),
  };
}

interface Pkg {
  readonly name: string;
  readonly dir: string;
  readonly manifest: Readonly<Record<string, unknown>>;
}

function exportTarget(entry: unknown): string | undefined {
  if (typeof entry === "string") return entry;
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return undefined;
  const rec = entry as Record<string, unknown>;
  if (Object.hasOwn(rec, "import")) return exportTarget(rec.import);
  if (Object.hasOwn(rec, "default")) return exportTarget(rec.default);
  return undefined;
}

function withoutVersion(manifest: Readonly<Record<string, unknown>>): string {
  const { version: _version, ...rest } = manifest;
  return JSON.stringify(rest);
}

function namesOf(manifest: Readonly<Record<string, unknown>>): readonly unknown[] {
  const pol = (manifest.pol ?? {}) as Readonly<Record<string, unknown>>;
  return [pol.name, pol.title, pol.summary];
}

export class TestInputs {
  readonly tests: readonly string[];
  private readonly repo: Repo;
  private readonly pkgs: readonly Pkg[];
  private readonly pkgByName = new Map<string, Pkg>();
  private readonly pkgByDir = new Map<string, Pkg>();
  private readonly dirs = new Set<string>([""]);
  private readonly topFiles: ReadonlySet<string>;
  private readonly ids = new Map<string, number>();
  private readonly keys: string[] = [];
  private readonly hashes: (string | undefined)[] = [];
  private readonly edges: (readonly number[] | undefined)[] = [];
  private readonly tokens = new Map<string, readonly Token[]>();
  private readonly modules = new Map<string, ModuleScan>();
  private readonly paths = new Map<string, PathScan>();
  private readonly said = new Map<string, ReadonlySet<string>>();
  private readonly saidBy: (number | undefined)[] = [];
  private table: Sentences | undefined;
  private marks = new Int32Array(1 << 16);
  private epoch = 0;

  constructor(repo: Repo) {
    this.repo = repo;
    for (const path of repo.sorted) {
      for (let dir = posix.dirname(path); dir !== "." && !this.dirs.has(dir); dir = posix.dirname(dir)) this.dirs.add(dir);
    }
    this.topFiles = new Set(
      repo.sorted.filter((path) => !path.includes("/") && path !== LOCKFILE && !(RUNNER_FILES as readonly string[]).includes(path)),
    );
    const pkgs: Pkg[] = [];
    for (const path of repo.sorted) {
      if (!path.endsWith("/package.json")) continue;
      const dir = posix.dirname(path);
      if (!(GROUPS as readonly string[]).includes(posix.dirname(dir))) continue;
      const manifest = JSON.parse(repo.text(path)) as Record<string, unknown>;
      if (typeof manifest.name === "string") pkgs.push({ name: manifest.name, dir, manifest });
    }
    this.pkgs = pkgs;
    for (const pkg of pkgs) {
      this.pkgByName.set(pkg.name, pkg);
      this.pkgByDir.set(pkg.dir, pkg);
    }
    this.tests = repo.sorted.filter((path) => TEST_ROOTS.has(path.split("/")[0] ?? "") && TEST_RE.test(path));
  }

  private ownerOf(path: string): Pkg | undefined {
    const parts = path.split("/");
    return this.pkgByDir.get(`${parts[0]}/${parts[1]}/${parts[2]}`) ?? this.pkgByDir.get(`${parts[0]}/${parts[1]}`);
  }

  private under(dir: string): readonly string[] {
    if (dir === "") return this.repo.sorted;
    const { sorted } = this.repo;
    const bound = (key: string): number => {
      let lo = 0;
      let hi = sorted.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if ((sorted[mid] ?? "") < key) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    return sorted.slice(bound(`${dir}/`), bound(`${dir}0`));
  }

  private id(key: string): number {
    const hit = this.ids.get(key);
    if (hit !== undefined) return hit;
    const id = this.keys.length;
    this.ids.set(key, id);
    this.keys.push(key);
    return id;
  }

  private hashList(paths: readonly string[]): string {
    const h = createHash("sha256");
    for (const path of paths) h.update(`${path}\0${this.repo.files.get(path) ?? ""}\n`);
    return h.digest("hex");
  }

  filesOf(key: string): readonly string[] {
    const kind = key.slice(0, key.indexOf(":"));
    const at = key.slice(kind.length + 1);
    if (kind === "file" || kind === "text") return [at];
    if (kind === "tree") return this.under(at);
    if (kind === "assets") return this.assets(at);
    if (kind === "fixtures") return this.under(`${at}/test`).filter((path) => !CODE_RE.test(path));
    if (kind === "manifest" || kind === "names") return [`${at}/package.json`];
    return [];
  }

  private assets(dir: string): readonly string[] {
    return this.under(dir).filter(
      (path) =>
        !path.startsWith(`${dir}/test/`) &&
        path !== `${dir}/package.json` &&
        (!CODE_RE.test(path) || path.endsWith(".d.ts")) &&
        !NOTE_RE.test(path) &&
        !WORD_TABLE.test(path) &&
        this.ownerOf(path)?.dir === dir,
    );
  }

  private get sentences(): Sentences {
    if (this.table) return this.table;
    const tables = new Map<string, Words>();
    for (const path of this.under(L10N)) {
      const m = SENTENCES.exec(path);
      if (!m) continue;
      const words = JSON.parse(this.repo.text(path)) as Words;
      if (m[1] === undefined) tables.set(path, words);
      else tables.set(`${L10N}/hans`, { ...tables.get(`${L10N}/hans`), [m[1]]: words as unknown as Words[string] });
    }
    const texts = this.repo.sorted.filter((path) => this.says(path)).map((path) => this.repo.text(path));
    this.table = new Sentences(tables, texts);
    return this.table;
  }

  private says(path: string): boolean {
    return (CODE_RE.test(path) || path.endsWith(".json")) && !WORD_TABLE.test(path) && path !== LOCKFILE;
  }

  private saidIn(path: string): ReadonlySet<string> {
    let said = this.said.get(path);
    if (!said) {
      said = this.says(path) ? this.sentences.saidIn(this.repo.text(path)) : new Set();
      this.said.set(path, said);
    }
    return said;
  }

  private unsaid(): string {
    const said = new Set(this.repo.sorted.flatMap((path) => [...this.saidIn(path)]));
    const names = this.under(L10N).filter((path) => !path.startsWith(`${L10N}/hans/`));
    const rest = [...this.sentences.ids].filter((id) => !said.has(id));
    const whole = names.filter((path) => path.endsWith(".json") && !SENTENCES.test(path));
    return `${names.join("\n")}\0${this.hashList(whole)}\0${this.sentences.wordsOf(rest)}`;
  }

  private saidNode(id: number): number {
    let node = this.saidBy[id];
    if (node === undefined) {
      const key = this.keys[id] ?? "";
      const files = key.startsWith("names:") ? [] : this.filesOf(key);
      const ids = new Set(files.flatMap((path) => [...this.saidIn(path)]));
      node = -1;
      if (ids.size > 0) {
        node = this.id(`said:${key}`);
        this.hashes[node] = sha256(this.sentences.wordsOf(ids));
      }
      this.saidBy[id] = node;
    }
    return node;
  }

  private hashOf(id: number): string {
    const hit = this.hashes[id];
    if (hit !== undefined) return hit;
    const key = this.keys[id] ?? "";
    const kind = key.slice(0, key.indexOf(":"));
    const at = key.slice(kind.length + 1);
    let hash = "";
    if (key === `file:${LOCALE}/package.json`) hash = sha256(withoutVersion(this.pkgByDir.get(LOCALE)?.manifest ?? {}));
    else if (kind === "file" || kind === "text") hash = this.repo.files.get(at) ?? "missing";
    else if (key === WORDS) hash = sha256(this.unsaid());
    else if (kind === "names") hash = sha256(JSON.stringify(namesOf(this.pkgByDir.get(at)?.manifest ?? {})));
    else if (kind === "manifest") hash = sha256(withoutVersion(this.pkgByDir.get(at)?.manifest ?? {}));
    else if (kind !== "run" && kind !== "code") hash = this.hashList(this.filesOf(key));
    this.hashes[id] = hash;
    return hash;
  }

  private edgesOf(id: number): readonly number[] {
    const hit = this.edges[id];
    if (hit) return hit;
    const key = this.keys[id] ?? "";
    const kind = key.slice(0, key.indexOf(":"));
    const at = key.slice(kind.length + 1);
    const out = new Set<string>();
    if (kind === "file" && CODE_RE.test(at) && this.repo.files.has(at)) this.moduleEdges(at, out);
    else if (kind === "text") this.configEdges([at], out);
    else if (kind === "assets") this.configEdges(this.filesOf(key), out);
    else if (kind === "run") {
      out.add(`file:${at}`);
      this.pathEdges(at, true, out);
    } else if (kind === "code") {
      for (const path of this.under(at)) {
        if (CODE_RE.test(path) && !path.endsWith(".d.ts") && !path.includes("/test/") && !TEST_RE.test(path)) out.add(`file:${path}`);
      }
    }
    const made = [...out].map((k) => this.id(k));
    this.edges[id] = made;
    return made;
  }

  resolveFile(from: string, specifier: string): string | undefined {
    const clean = (specifier.split("?")[0] ?? "").split("#")[0] ?? "";
    if (!clean.startsWith(".")) return undefined;
    const base = posix.normalize(posix.join(posix.dirname(from), clean));
    if (base.startsWith("..")) return undefined;
    const { files } = this.repo;
    if (files.has(base)) return base;
    const swapped = base.replace(/\.(mjs|cjs|jsx|js)$/, (ext) =>
      ext === ".mjs" ? ".mts" : ext === ".cjs" ? ".cts" : ext === ".jsx" ? ".tsx" : ".ts",
    );
    if (swapped !== base && files.has(swapped)) return swapped;
    if (base.endsWith(".js") && files.has(`${base.slice(0, -3)}.tsx`)) return `${base.slice(0, -3)}.tsx`;
    for (const ext of [".ts", ".tsx", ".mts", ".js", ".mjs", ".json", "/index.ts", "/index.tsx", "/index.js"]) {
      if (files.has(`${base}${ext}`)) return `${base}${ext}`;
    }
    return undefined;
  }

  private entryOf(pkg: Pkg, specifier: string): { readonly file?: string | undefined; readonly listed: boolean } {
    const bare = (specifier.split("?")[0] ?? "").split("#")[0] ?? "";
    const subpath = bare === pkg.name ? "." : `./${bare.slice(pkg.name.length + 1)}`;
    const field = pkg.manifest.exports;
    if (typeof field !== "string" && (!field || typeof field !== "object" || Array.isArray(field))) return { listed: true };
    const rec: Readonly<Record<string, unknown>> = typeof field === "string" ? { ".": field } : (field as Record<string, unknown>);
    if (subpath === "." && !Object.keys(rec).some((key) => key.startsWith("."))) return this.exported(pkg, exportTarget(rec), "");
    if (Object.hasOwn(rec, subpath)) return this.exported(pkg, exportTarget(rec[subpath]), "");
    for (const [key, entry] of Object.entries(rec)) {
      const [before = "", after] = key.split("*");
      if (after === undefined || !subpath.startsWith(before) || !subpath.endsWith(after) || subpath.length < key.length) continue;
      return this.exported(pkg, exportTarget(entry), subpath.slice(before.length, subpath.length - after.length));
    }
    return { listed: false };
  }

  private exported(pkg: Pkg, target: string | undefined, star: string): { readonly file?: string | undefined; readonly listed: boolean } {
    const path = target?.replaceAll("*", star);
    return { file: path?.startsWith("./") ? this.resolveFile(`${pkg.dir}/package.json`, path) : undefined, listed: true };
  }

  private built(pkg: Pkg, out: Set<string>): void {
    out.add(`code:${pkg.dir}`);
    out.add(`assets:${pkg.dir}`);
    out.add(`text:${pkg.dir}/package.json`);
  }

  private addFile(from: string, target: string, out: Set<string>): void {
    if (!WORD_TABLE.test(target)) out.add(`file:${target}`);
    if (!WORD_TABLE.test(target) && target !== WORD_LOOKUP && target !== WORD_LOADER) return;
    if (!from.startsWith(`${LOCALE}/src/`) || from === WORD_COUNTER) out.add(`tree:${L10N}`);
  }

  private moduleEdges(path: string, out: Set<string>): void {
    const { computed, prefixes, globs } = this.moduleOf(path);
    const owner = this.ownerOf(path);
    if (owner) {
      out.add(`assets:${owner.dir}`);
      if (path.startsWith(`${owner.dir}/test/`)) out.add(`fixtures:${owner.dir}`);
      if (TEST_RE.test(path)) out.add(`manifest:${owner.dir}`);
    }
    this.importEdges(path, out);
    if (computed && owner) out.add(`code:${owner.dir}`);
    for (const prefix of prefixes) {
      if (!prefix.startsWith(".")) this.allNamed(prefix, out);
      if (prefix.startsWith(".")) out.add(`code:${posix.dirname(posix.join(posix.dirname(path), `${prefix}x`))}`);
    }
    for (const pattern of globs) {
      const wild = pattern.search(/[*{[]/);
      const base = posix.join(posix.dirname(path), wild < 0 ? pattern : pattern.slice(0, pattern.lastIndexOf("/", wild) + 1));
      const dir = base.replace(/\/$/, "");
      if (this.repo.files.has(dir)) this.addFile(path, dir, out);
      else if (!`${dir}/`.startsWith(`${L10N}/`)) {
        out.add(`tree:${dir}`);
        out.add(`code:${dir}`);
      } else {
        for (const file of this.under(dir)) if (CODE_RE.test(file)) out.add(`file:${file}`);
      }
    }
    if (path === WORD_LOOKUP) out.add(WORDS);
    if (path === WORD_LOADER) this.appNames(out);
    this.pathEdges(path, false, out);
  }

  private allNamed(prefix: string, out: Set<string>): void {
    for (const pkg of this.pkgs) if (`${pkg.name}/`.startsWith(prefix)) this.built(pkg, out);
  }

  private configEdges(paths: readonly string[], out: Set<string>): void {
    for (const path of paths) {
      if (!CONFIG_RE.test(path) || path.endsWith("package.json") || path === LOCKFILE || !this.repo.files.has(path)) continue;
      for (const m of this.repo.text(path).matchAll(CONFIG_NAME)) {
        const pkg = this.pkgByName.get(m[0]);
        if (pkg) this.built(pkg, out);
      }
    }
  }

  private importEdges(path: string, out: Set<string>): void {
    const named = [...this.repo.text(path).matchAll(WORKSPACE_NAME)]
      .map((m) => m[1] ?? "")
      .filter((spec) => this.pkgByName.has(packageNameOfSpecifier(spec) ?? ""));
    for (const spec of new Set([...this.moduleOf(path).specifiers, ...named])) {
      const name = packageNameOfSpecifier(spec);
      const pkg = name ? this.pkgByName.get(name) : undefined;
      if (pkg) {
        const entry = this.entryOf(pkg, spec);
        if (entry.file) this.addFile(path, entry.file, out);
        else if (entry.listed) this.built(pkg, out);
        else out.add(`manifest:${pkg.dir}`);
        continue;
      }
      const file = this.resolveFile(path, spec);
      if (file) this.addFile(path, file, out);
    }
  }

  private appNames(out: Set<string>): void {
    for (const pkg of this.pkgs) if (pkg.dir.startsWith("market/")) out.add(`names:${pkg.dir}`);
  }

  private isTool(path: string, owner: Pkg | undefined): boolean {
    return !owner || !path.startsWith(`${owner.dir}/src/`);
  }

  private tokensOf(path: string): readonly Token[] {
    let tokens = this.tokens.get(path);
    if (!tokens) {
      tokens = tokenize(this.repo.text(path)).tokens;
      this.tokens.set(path, tokens);
    }
    return tokens;
  }

  private moduleOf(path: string): ModuleScan {
    let scan = this.modules.get(path);
    if (!scan) {
      scan = scanModule(this.repo.text(path), () => this.tokensOf(path));
      this.modules.set(path, scan);
    }
    return scan;
  }

  private pathsOf(path: string, tool: boolean): PathScan {
    let scan = this.paths.get(path);
    if (!scan) {
      scan = scanPaths(this.tokensOf(path), path, { cwd: tool });
      this.paths.set(path, scan);
    }
    return scan;
  }

  private pathEdges(path: string, main: boolean, out: Set<string>): void {
    if (path === WORD_PACKER && !main) {
      out.add(`tree:${L10N}`);
      this.appNames(out);
      return;
    }
    const owner = this.ownerOf(path);
    const tool = this.isTool(path, owner);
    const text = this.repo.text(path);
    if (META_VALUE.test(text)) out.add("tree:");
    const { computed } = this.moduleOf(path);
    if (!ANCHOR.test(text) && !(tool && (computed || TOOL_ANCHOR.test(text) || this.namesTopFile(text)))) return;
    const scan = this.pathsOf(path, tool);
    const runs = scan.runs || computed;
    const groups = path === MARKET_BUILDER;
    for (const use of scan.uses) {
      if (use.main !== main || (groups && use.path === "market" && !main)) continue;
      if (use.cwd && use.path === "") continue;
      this.target(use.path, runs, out);
    }
    if (!tool || main) return;
    if (scan.loads && !owner) {
      for (const text of scan.texts) if (text.startsWith("@") && text.endsWith("*")) this.allNamed(text.slice(0, -1), out);
      if (!scan.uses.some((use) => this.dirs.has(use.path))) this.target("", true, out);
    }
    for (const raw of scan.texts) {
      if (this.topFiles.has(raw)) out.add(`text:${raw}`);
      if (!TOP_PATH.test(raw) || !PLAIN_PATH.test(raw)) continue;
      const clean = posix.normalize(raw);
      const wild = clean.search(/[*{[]/);
      if (wild < 0) this.target(clean.replace(/\/$/, ""), runs, out);
      else this.target(clean.slice(0, Math.max(0, clean.lastIndexOf("/", wild))), runs, out);
    }
  }

  private namesTopFile(text: string): boolean {
    for (const m of text.matchAll(/["'`]([\w.-]+\.[\w]+)["'`]/g)) if (this.topFiles.has(m[1] ?? "")) return true;
    return false;
  }

  private target(path: string, runs: boolean, out: Set<string>): void {
    if (path.split("/").includes("node_modules")) return;
    if (this.repo.files.has(path)) {
      if (WORD_TABLE.test(path)) out.add(`tree:${L10N}`);
      else out.add(CODE_RE.test(path) ? `run:${path}` : `text:${path}`);
    } else if (this.dirs.has(path)) {
      out.add(`tree:${path}`);
      if (runs) out.add(`code:${path}`);
    } else {
      const pkg = this.pkgByDir.get(/^(.*?)\/dist(?:\/|$)/.exec(path)?.[1] ?? "");
      if (pkg) this.built(pkg, out);
    }
  }

  private runnerKeys(): readonly string[] {
    const out = new Set<string>(RUNNER_FILES.map((path) => `text:${path}`));
    const queue: string[] = [...RUNNER_ENTRIES];
    for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
      const key = `file:${path}`;
      if (out.has(key)) continue;
      out.add(key);
      if (!CODE_RE.test(path) || !this.repo.files.has(path)) continue;
      const next = new Set<string>();
      this.importEdges(path, next);
      for (const k of next) if (k.startsWith("file:")) queue.push(k.slice(5));
    }
    for (const path of this.under(VECTORS.slice(0, -1))) out.add(`text:${path}`);
    for (const path of this.topFiles) if (TOOL_CONFIG.test(path)) out.add(`text:${path}`);
    return [...out].sort();
  }

  runner(): string {
    const h = createHash("sha256");
    h.update(`${LOCKFILE}\0${this.repo.files.has(LOCKFILE) ? sha256(normalizeLockfileForDeps(this.repo.text(LOCKFILE))) : "missing"}\n`);
    for (const key of this.runnerKeys()) h.update(`${key}\0${this.hashOf(this.id(key))}\n`);
    return h.digest("hex");
  }

  private reach(test: string): readonly number[] {
    this.epoch++;
    const seen: number[] = [];
    const visit = (id: number): void => {
      if (id >= this.marks.length) {
        const wider = new Int32Array(Math.max(this.marks.length * 2, id + 1));
        wider.set(this.marks);
        this.marks = wider;
      }
      if (this.marks[id] === this.epoch) return;
      this.marks[id] = this.epoch;
      seen.push(id);
    };
    visit(this.id(`file:${test}`));
    for (let i = 0; i < seen.length; i++) for (const next of this.edgesOf(seen[i] ?? 0)) visit(next);
    const reached = (key: string): boolean => this.marks[this.id(key)] === this.epoch;
    if (!reached(WORDS) || reached(`tree:${L10N}`) || reached("tree:")) return seen;
    for (const id of seen.slice()) {
      const said = this.saidNode(id);
      if (said >= 0) visit(said);
    }
    return seen;
  }

  inputsOf(test: string): readonly string[] {
    return this.reach(test)
      .map((id) => this.keys[id] ?? "")
      .sort();
  }

  digests(seed: string): Map<string, string> {
    const reached = this.tests.map((test) => Int32Array.from(this.reach(test)));
    const order = this.keys.map((key, id) => [key, id] as const).sort(([a], [b]) => (a < b ? -1 : 1));
    const rank = new Int32Array(order.length);
    const nodes = Buffer.alloc(order.length * 32);
    for (const [at, [key, id]] of order.entries()) {
      rank[id] = at;
      createHash("sha256")
        .update(`${key}\0${this.hashOf(id)}`)
        .digest()
        .copy(nodes, at * 32);
    }
    return new Map(
      this.tests.map((test, i) => {
        const inputs = (reached[i] ?? new Int32Array(0)).map((id) => rank[id] ?? 0).sort();
        const bytes = Buffer.allocUnsafe(inputs.length * 32);
        for (const [k, at] of inputs.entries()) nodes.copy(bytes, k * 32, at * 32, at * 32 + 32);
        return [test, createHash("sha256").update(`${seed}\0${test}\n`).update(bytes).digest("hex")];
      }),
    );
  }
}
