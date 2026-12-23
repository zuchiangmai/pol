import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { threadId } from "node:worker_threads";
import { type CommandDescriptorMap, commandDescriptorsOf, isCommandMap, isModel } from "@pol/app-kit";
import { MARKET_SHARED, manifestOf, optionalOf, PLATFORM_SPECIFIERS } from "@pol/app-kit/platform";
import { type AppModule, start } from "@pol/app-kit/testing";
import { evaluateBundle } from "@pol/boot/sandbox";
import { codeCid, SHORT_NAME } from "@pol/contract/market";
import { build } from "vite";
import { type AstNode, lineColOf, memberPropName, parseModule, staticStringValue, unwrapExpr, walkAst } from "./ast.ts";

export interface Built {
  readonly name: string;
  readonly title: string;
  readonly summary: string;
  readonly version: string;
  readonly category: string;
  readonly icon: string;
  readonly color: string;
  readonly default: boolean;
  readonly for: readonly string[];
  readonly desk: boolean;
  readonly code: string;
}

const ROOT = join(import.meta.dirname, "..", "market");
const CONTRACT_SOURCE = resolve(import.meta.dirname, "..", "packages", "contract", "src", "source.ts");
const ZU_SRC = resolve(import.meta.dirname, "..", "packages", "zu", "src");
const ZU_BLIND = resolve(ZU_SRC, "blind.ts");
const APP_KIT_SRC = resolve(import.meta.dirname, "..", "packages", "app-kit", "src");
const PLATFORM_SET: ReadonlySet<string> = new Set(PLATFORM_SPECIFIERS);
const DEFAULT_BUILD_CACHE_DIR = join(tmpdir(), "pol-market-build-cache-v1");

function marketBuildCacheDir(): string {
  const override = process.env.POL_MARKET_BUILD_CACHE_DIR?.trim();
  return override ? resolve(override) : DEFAULT_BUILD_CACHE_DIR;
}
const BUILD_TOOL_DIGEST = createHash("sha256")
  .update(readFileSync(new URL(import.meta.url)))
  .update("\0")
  .update(PLATFORM_SPECIFIERS.join("\n"))
  .update("\0")
  .update(readFileSync(CONTRACT_SOURCE))
  .update("\0")
  .update(readFileSync(ZU_BLIND))
  .digest("hex");

async function appInputDigest(dir: string): Promise<string> {
  const srcRoot = join(dir, "src");
  const entries = await readdir(srcRoot, { recursive: true, withFileTypes: true });
  const files = [
    join(dir, "package.json"),
    ...entries
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name))
      .sort(),
  ];
  const parts = await Promise.all(
    files.map(async (file) => {
      const rel = relative(dir, file).split(sep).join("/");
      const body = await readFile(file);
      return createHash("sha256").update(rel).update("\0").update(body).digest("hex");
    }),
  );
  return createHash("sha256").update(BUILD_TOOL_DIGEST).update("\n").update(parts.join("\n")).digest("hex");
}

function resolvePlatformExternal(id: string, importer: string | undefined): string | null {
  if (PLATFORM_SET.has(id)) return id;
  const raw = id.split("?")[0] ?? "";
  const clean = raw.endsWith(".js") ? `${raw.slice(0, -3)}.ts` : raw;
  if (clean === CONTRACT_SOURCE) return "@pol/contract/source";
  if (importer && clean.startsWith(".")) {
    const base = importer.split("?")[0] ?? "";
    if (resolve(dirname(base), clean) === CONTRACT_SOURCE) return "@pol/contract/source";
  }
  return null;
}

export async function buildApp(dir: string): Promise<Built> {
  const cacheDir = marketBuildCacheDir();
  const digest = await appInputDigest(dir).catch(() => null);
  const cacheFile = digest ? join(cacheDir, `${digest}.json`) : null;
  if (cacheFile) {
    try {
      return JSON.parse(await readFile(cacheFile, "utf8")) as Built;
    } catch {}
  }
  const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as {
    version: string;
    pol: Record<string, string> & { default?: boolean; for?: string[]; desk?: boolean };
  };
  const result = await build({
    configFile: false,
    logLevel: "silent",
    plugins: [
      {
        name: "pol-external-platform-modules",
        enforce: "pre",
        resolveId(id, importer) {
          const ext = resolvePlatformExternal(id, importer);
          return ext ? { id: ext, external: true } : null;
        },
      },
    ],
    build: {
      write: false,
      minify: true,
      target: "es2023",
      lib: { entry: join(dir, "src", "index.ts"), formats: ["cjs"], fileName: "app" },
      rollupOptions: {
        external: [...PLATFORM_SPECIFIERS],
      },
    },
  });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((r) => ("output" in r ? r.output : []));
  const chunk = outputs.find((o) => o.type === "chunk");
  if (!chunk || outputs.length !== 1) throw new Error(`${dir}: expected one chunk`);
  if (chunk.moduleIds.includes(CONTRACT_SOURCE)) {
    throw new Error(`${dir}: bundled ${CONTRACT_SOURCE} instead of externalizing @pol/contract/source`);
  }
  const leakedPlatform = chunk.moduleIds.find((id) => (id.startsWith(ZU_SRC) && id !== ZU_BLIND) || id.startsWith(APP_KIT_SRC));
  if (leakedPlatform) {
    throw new Error(`${dir}: bundled ${leakedPlatform} instead of externalizing platform module`);
  }
  const client = chunk.moduleIds.find((id) => id.startsWith(join(dir, "src", "client")));
  if (client) throw new Error(`${dir}: its object layer imports ${client}, which is its interface's`);
  const code = `(require) => {\nconst module = { exports: {} };\nlet exports = module.exports;\n${chunk.code.trimEnd()}\nreturn module.exports;\n}`;
  const { name = "", title = "", summary = "", category = "工具", icon = "a-sheet", color = "blue" } = pkg.pol;
  const built: Built = {
    name,
    title,
    summary,
    version: pkg.version,
    category,
    icon,
    color,
    default: pkg.pol.default === true,
    for: pkg.pol.for ?? [],
    desk: pkg.pol.desk !== false,
    code,
  };
  if (cacheFile) {
    const tmp = `${cacheFile}.${process.pid}.${threadId}.tmp`;
    await mkdir(cacheDir, { recursive: true })
      .then(() => writeFile(tmp, JSON.stringify(built)))
      .then(() => rename(tmp, cacheFile))
      .catch(() => rm(tmp, { force: true }).catch(() => {}));
  }
  return built;
}

export async function buildAll(only: readonly string[] = []): Promise<Built[]> {
  const entries = await readdir(ROOT, { withFileTypes: true });
  const dirs = entries
    .filter((e) => e.isDirectory() && e.name !== "dist" && e.name !== "node_modules" && (only.length === 0 || only.includes(e.name)))
    .map((e) => join(ROOT, e.name))
    .sort();
  return Promise.all(dirs.map((dir) => buildApp(dir)));
}

function nodes(value: unknown): AstNode[] {
  return Array.isArray(value) ? value.flatMap((item) => unwrapExpr(item) ?? []) : [];
}

const WRAPPERS: ReadonlySet<string> = new Set([
  "ChainExpression",
  "ParenthesizedExpression",
  "TSNonNullExpression",
  "TSAsExpression",
  "TSTypeAssertion",
  "TSSatisfiesExpression",
  "TSInstantiationExpression",
]);
const FUNCTIONS: ReadonlySet<string> = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const BLOCKS: ReadonlySet<string> = new Set([
  "Program",
  "BlockStatement",
  "StaticBlock",
  "SwitchStatement",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
]);

const isSlots = (node: AstNode | undefined): boolean =>
  node !== undefined && (memberPropName(node) === "slots" || (node.type === "Identifier" && node.name === "slots"));

function isSlotsRegister(node: AstNode): boolean {
  if (node.type !== "CallExpression") return false;
  const callee = unwrapExpr(node.callee);
  return callee !== undefined && memberPropName(callee) === "register" && isSlots(unwrapExpr(callee.object));
}

function useOf(ancestors: readonly AstNode[]): AstNode | undefined {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const up = ancestors[i];
    if (up && !WRAPPERS.has(up.type)) return up;
  }
  return undefined;
}

function takesRegister(pattern: AstNode | undefined, fromSlots: boolean): boolean {
  if (pattern?.type !== "ObjectPattern") return false;
  return nodes(pattern.properties).some((prop) => {
    if (prop.type !== "Property") return false;
    const key = prop.computed === true ? undefined : unwrapExpr(prop.key);
    const name = key?.type === "Identifier" ? key.name : staticStringValue(key);
    const value = unwrapExpr(prop.value);
    const inner = value?.type === "AssignmentPattern" ? unwrapExpr(value.left) : value;
    return (fromSlots && name === "register") || (name === "slots" && takesRegister(inner, true));
  });
}

function nameValue(arg: AstNode | undefined): AstNode | undefined {
  if (arg?.type !== "ObjectExpression") return undefined;
  for (const prop of nodes(arg.properties)) {
    if (prop.type !== "Property" || prop.computed === true) continue;
    const key = unwrapExpr(prop.key);
    if ((key?.type === "Identifier" && key.name === "name") || staticStringValue(key) === "name") return unwrapExpr(prop.value);
  }
  return undefined;
}

interface Binding {
  readonly id: AstNode;
  readonly at: readonly AstNode[];
  readonly init?: AstNode;
  readonly loop?: AstNode;
}

interface Scopes {
  readonly bound: ReadonlyMap<AstNode, ReadonlyMap<string, readonly Binding[]>>;
  readonly uses: ReadonlyMap<Binding, readonly (readonly AstNode[])[]>;
}

function patternIds(pattern: unknown, out: AstNode[] = []): AstNode[] {
  const node = unwrapExpr(pattern);
  if (!node) return out;
  if (node.type === "Identifier") out.push(node);
  else if (node.type === "AssignmentPattern") patternIds(node.left, out);
  else if (node.type === "RestElement") patternIds(node.argument, out);
  else if (node.type === "TSParameterProperty") patternIds(node.parameter, out);
  else if (node.type === "ArrayPattern") for (const el of nodes(node.elements)) patternIds(el, out);
  else if (node.type === "ObjectPattern")
    for (const prop of nodes(node.properties)) patternIds(prop.type === "RestElement" ? prop.argument : prop.value, out);
  return out;
}

function nearest(ancestors: readonly AstNode[], kinds: ReadonlySet<string>, also?: ReadonlySet<string>): AstNode | undefined {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const up = ancestors[i];
    if (up && (kinds.has(up.type) || also?.has(up.type))) return up;
  }
  return undefined;
}

function bindingOf(scopes: Scopes, name: unknown, ancestors: readonly AstNode[]): Binding | undefined {
  if (typeof name !== "string") return undefined;
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const up = ancestors[i];
    const found = up ? scopes.bound.get(up)?.get(name) : undefined;
    if (found) return found.length === 1 ? found[0] : undefined;
  }
  return undefined;
}

function isTypePosition(ancestors: readonly AstNode[]): boolean {
  return ancestors.some((up) => up.type.startsWith("TS") && !WRAPPERS.has(up.type) && up.type !== "TSParameterProperty");
}

function isReference(node: AstNode, ancestors: readonly AstNode[], ids: ReadonlySet<AstNode>): boolean {
  if (node.type !== "Identifier" || ids.has(node) || isTypePosition(ancestors)) return false;
  const parent = ancestors[ancestors.length - 1];
  if (!parent) return false;
  if (parent.type === "MemberExpression" && parent.property === node && parent.computed !== true) return false;
  if ((parent.type === "Property" || parent.type === "MethodDefinition" || parent.type === "PropertyDefinition") && parent.key === node)
    return parent.computed === true || (parent.type === "Property" && parent.shorthand === true && parent.value === node);
  return !["LabeledStatement", "BreakStatement", "ContinueStatement", "ImportSpecifier", "ExportSpecifier"].includes(parent.type);
}

function scopesOf(program: AstNode): Scopes {
  const bound = new Map<AstNode, Map<string, Binding[]>>();
  const ids = new Set<AstNode>();
  const bind = (scope: AstNode | undefined, pattern: unknown, at: readonly AstNode[], extra: Omit<Binding, "id" | "at"> = {}): void => {
    if (!scope) return;
    for (const id of patternIds(pattern)) {
      if (typeof id.name !== "string") continue;
      ids.add(id);
      const names = bound.get(scope) ?? new Map<string, Binding[]>();
      bound.set(scope, names);
      names.set(id.name, [...(names.get(id.name) ?? []), { id, at, ...extra }]);
    }
  };
  walkAst(program, (node, ancestors) => {
    const at = [...ancestors, node];
    if (node.type === "VariableDeclaration") {
      const scope = node.kind === "var" ? nearest(ancestors, FUNCTIONS, new Set(["Program"])) : nearest(ancestors, BLOCKS);
      const parent = ancestors[ancestors.length - 1];
      const loop = parent?.type === "ForOfStatement" && parent.left === node ? parent : undefined;
      for (const decl of nodes(node.declarations)) {
        const id = unwrapExpr(decl.id);
        const init = node.kind === "const" && !loop && id?.type === "Identifier" ? unwrapExpr(decl.init) : undefined;
        bind(scope, decl.id, at, { ...(init ? { init } : {}), ...(loop ? { loop } : {}) });
      }
    } else if (FUNCTIONS.has(node.type)) {
      for (const param of nodes(node.params)) bind(node, param, at);
      if (node.type === "FunctionExpression") bind(node, node.id, at);
      if (node.type === "FunctionDeclaration") bind(nearest(ancestors, BLOCKS, FUNCTIONS), node.id, at);
    } else if (node.type === "ClassDeclaration" || node.type === "TSEnumDeclaration") {
      bind(nearest(ancestors, BLOCKS), node.id, at);
    } else if (node.type === "ClassExpression") {
      bind(node, node.id, at);
    } else if (node.type === "CatchClause") {
      bind(node, node.param, at);
    } else if (node.type === "ImportDeclaration") {
      for (const spec of nodes(node.specifiers)) bind(program, spec.local, at);
    }
  });
  const scopes: { bound: typeof bound; uses: Map<Binding, AstNode[][]> } = { bound, uses: new Map() };
  walkAst(program, (node, ancestors) => {
    if (!isReference(node, ancestors, ids)) return;
    const binding = bindingOf(scopes, node.name, ancestors);
    if (binding) scopes.uses.set(binding, [...(scopes.uses.get(binding) ?? []), [...ancestors, node]]);
  });
  return scopes;
}

function isLoopSource(path: readonly AstNode[]): boolean {
  const node = path[path.length - 1];
  const loop = useOf(path.slice(0, -1));
  return loop?.type === "ForOfStatement" && unwrapExpr(loop.right) === node;
}

function tableRows(right: AstNode | undefined, at: readonly AstNode[], scopes: Scopes): AstNode[] | undefined {
  if (right?.type === "Identifier") {
    const binding = bindingOf(scopes, right.name, at);
    if (!binding?.init) return undefined;
    if (!(scopes.uses.get(binding) ?? []).every(isLoopSource))
      throw new Error(`the table "${String(right.name)}" is used other than as a loop's source, so its rows may change`);
    return binding.init.type === "ArrayExpression" ? nodes(binding.init.elements) : undefined;
  }
  return right?.type === "ArrayExpression" ? nodes(right.elements) : undefined;
}

function loopPlaces(loop: AstNode, name: string, at: readonly AstNode[], scopes: Scopes): readonly string[] {
  const decl = unwrapExpr(loop.left);
  const pattern = decl?.type === "VariableDeclaration" ? unwrapExpr(nodes(decl.declarations)[0]?.id) : undefined;
  const whole = pattern?.type === "Identifier" && pattern.name === name;
  const index =
    pattern?.type === "ArrayPattern" && Array.isArray(pattern.elements)
      ? pattern.elements.findIndex((el) => {
          const id = unwrapExpr(el);
          return id?.type === "Identifier" && id.name === name;
        })
      : -1;
  if (!whole && index < 0) return [];
  const rows = tableRows(unwrapExpr(loop.right), at, scopes);
  if (!rows) return [];
  const places: string[] = [];
  for (const row of rows) {
    const cell = whole ? row : row.type === "ArrayExpression" && Array.isArray(row.elements) ? row.elements[index] : undefined;
    const place = staticStringValue(cell);
    if (place === undefined) return [];
    places.push(place);
  }
  return places;
}

function placesOf(value: AstNode | undefined, ancestors: readonly AstNode[], scopes: Scopes): readonly string[] {
  const literal = staticStringValue(value);
  if (literal !== undefined) return [literal];
  if (value?.type !== "Identifier" || typeof value.name !== "string") return [];
  const binding = bindingOf(scopes, value.name, ancestors);
  if (binding?.loop) return loopPlaces(binding.loop, value.name, binding.at, scopes);
  const bound = staticStringValue(binding?.init);
  return bound === undefined ? [] : [bound];
}

function fillsIn(file: string, src: string, owners: Set<string>): void {
  const program = parseModule(src, file);
  const scopes = scopesOf(program);
  walkAst(program, (node, ancestors) => {
    const where = () => `${file}:${lineColOf(src, node.start).line}`;
    if (node.type === "MemberExpression" && memberPropName(node) === "register" && isSlots(unwrapExpr(node.object))) {
      const use = useOf(ancestors);
      if (use?.type !== "CallExpression" || unwrapExpr(use.callee) !== node)
        throw new Error(`${where()}: slots.register is used other than as a call, so what it registers cannot be read`);
      return;
    }
    if (node.type === "VariableDeclarator" && takesRegister(unwrapExpr(node.id), isSlots(unwrapExpr(node.init))))
      throw new Error(`${where()}: slots.register is taken out of its registry, so what it registers cannot be read`);
    if (!isSlotsRegister(node)) return;
    let places: readonly string[];
    try {
      places = placesOf(nameValue(nodes(node.arguments)[0]), ancestors, scopes);
    } catch (error) {
      throw new Error(`${where()}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (places.length === 0) throw new Error(`${where()}: cannot read which place this slots.register fills`);
    for (const place of places) {
      const dot = place.indexOf(".");
      if (dot < 0) continue;
      const owner = place.slice(0, dot);
      if (owner === "main" || owner === "shell") continue;
      if (!SHORT_NAME.test(owner)) throw new Error(`${where()}: "${owner}" in place "${place}" is not an app's short name`);
      owners.add(owner);
    }
  });
}

export async function readClientFills(dir: string): Promise<readonly string[]> {
  const root = join(dir, "src", "client");
  const entry = join(root, "index.ts");
  let src: string;
  try {
    src = await readFile(entry, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  const owners = new Set<string>();
  fillsIn(entry, src, owners);
  const files = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name) && !e.name.endsWith(".d.ts"))
    .map((e) => join(e.parentPath, e.name))
    .filter((file) => file !== entry)
    .sort();
  for (const file of files) fillsIn(file, await readFile(file, "utf8"), owners);
  return [...owners].sort();
}

export async function readHasTile(dir: string): Promise<boolean> {
  try {
    const src = await readFile(join(dir, "src", "model.ts"), "utf8");
    return /^\s*readonly\s+tile\s*:/m.test(src);
  } catch {
    return false;
  }
}

export function readBundleCommands(code: string): CommandDescriptorMap {
  const exports = evaluateBundle("commands", code, { shared: MARKET_SHARED, print: () => {} }) as AppModule & {
    readonly commands?: unknown;
  };
  if (isCommandMap(exports.commands)) {
    return commandDescriptorsOf(exports.commands);
  }
  const device = start(exports, { offline: true, hangHost: true });
  try {
    const handed = device.shown();
    if (handed && isModel(handed.api) && handed.api.commands) {
      return commandDescriptorsOf(handed.api.commands);
    }
    return {};
  } finally {
    device.dispose();
  }
}

function marketBuildCurrent(out: string, dirs: readonly string[]): boolean {
  try {
    const index = join(out, "index.json");
    const built = statSync(index).mtimeMs;
    const newer = (file: string) => statSync(file).mtimeMs > built;
    if ([ROOT, import.meta.filename, join(import.meta.dirname, "ast.ts")].some(newer)) return false;
    const entries: unknown = JSON.parse(readFileSync(index, "utf8"));
    if (!Array.isArray(entries) || entries.length !== dirs.length) return false;
    for (const dir of dirs) {
      if (!statSync(join(out, `${basename(dir)}.js`)).isFile() || newer(join(dir, "package.json"))) return false;
    }
    const roots = [APP_KIT_SRC, dirname(CONTRACT_SOURCE), ZU_SRC, ...dirs.map((dir) => join(dir, "src"))];
    return roots.every(
      (root) => !newer(root) && !readdirSync(root, { recursive: true, encoding: "utf8" }).some((file) => newer(join(root, file))),
    );
  } catch {
    return false;
  }
}

if (import.meta.main) {
  const out = join(ROOT, "dist");
  await mkdir(out, { recursive: true });
  const entries = await readdir(ROOT, { withFileTypes: true });
  const dirs = entries
    .filter((e) => e.isDirectory() && e.name !== "dist" && e.name !== "node_modules")
    .map((e) => join(ROOT, e.name))
    .sort();
  if (process.argv.includes("--if-stale") && marketBuildCurrent(out, dirs)) process.exit(0);
  const built: { readonly app: Built; readonly fills: readonly string[]; readonly hasTile: boolean }[] = [];
  for (const dir of dirs) {
    const [app, fills, hasTile] = await Promise.all([buildApp(dir), readClientFills(dir), readHasTile(dir)]);
    built.push({ app, fills, hasTile });
  }
  for (const { app } of built) await writeFile(join(out, `${app.name}.js`), app.code);
  await writeFile(
    join(out, "index.json"),
    `${JSON.stringify(
      built.map(({ app: { code, ...rest }, fills, hasTile }) => {
        const manifest = manifestOf(code);
        const optional = optionalOf(code);
        const commands = readBundleCommands(code);
        return {
          ...rest,
          bytes: code.length,
          cid: codeCid(code),
          grants: manifest.grants,
          services: manifest.services,
          ...(optional.length > 0 ? { optional } : {}),
          ...(manifest.types.length > 0 ? { types: manifest.types } : {}),
          ...(fills.length > 0 ? { fills } : {}),
          ...(hasTile ? { hasTile: true } : {}),
          ...(Object.keys(commands).length > 0 ? { commands } : {}),
        };
      }),
    )}\n`,
  );
  for (const { app } of built) console.log(`${app.name} ${app.version}  ${(app.code.length / 1024).toFixed(1)} KB`);
}
