import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { builtinModules, createRequire, stripTypeScriptTypes } from "node:module";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { type CommandMap, defineCommands, s } from "@pol/app-kit";
import { type App, boot } from "@pol/boot";
import { type WorkerCommandDescriptor, WorkerSandbox } from "@pol/boot/sandbox";
import { APP_ART, APP_ICONS, CATEGORIES, COLORS, outdated, RESERVED_NAMES, SHORT_NAME } from "@pol/contract/market";
import type { CommandDescriptorMap, MapFieldDescription } from "@pol/contract/outcome";
import { Cid, descriptionProblem, type FieldDescription, type FieldType, type Value, type ValueMap, valueProblem } from "@pol/zu";
import { buildToolSchemas } from "./args.ts";
import { formatHumanData } from "./format.ts";

export interface PluginCliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
  readonly cwd?: () => string;
}

export interface PluginManifestPermissions {
  readonly grants?: {
    readonly keys?: { readonly types?: readonly string[] };
    readonly data?: { readonly read?: readonly string[]; readonly write?: readonly string[] };
    readonly slots?: readonly string[];
  };
  readonly services?: readonly string[];
  readonly network?: readonly string[];
}

export interface PluginManifest {
  readonly id: string;
  readonly name: string;
  readonly summary?: string;
  readonly version: string;
  readonly category?: string;
  readonly icon?: string;
  readonly color?: string;
  readonly entry?: string;
  readonly outFile?: string;
  readonly permissions?: PluginManifestPermissions;
}

/** Result returned by `initPluginProject` after scaffolding a workshop plugin. */
export interface PluginInitResult {
  readonly ok: true;
  readonly id: string;
  readonly dir: string;
  readonly files: readonly string[];
}

/** Result returned by `buildPluginProject` after bundling a workshop plugin. */
export interface PluginBuildResult {
  readonly ok: true;
  readonly dir: string;
  readonly entry: string;
  readonly outFile: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly bundler: "rolldown" | "builtin";
}

export interface PluginCheckItem {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface PluginCommandSummary {
  readonly name: string;
  readonly effect: "read" | "draft" | "write";
  readonly doc: string;
  readonly confirm?: boolean;
}

/** Result returned by `checkPluginProject` after validating manifest, bundle, and commands. */
export interface PluginCheckResult {
  readonly ok: boolean;
  readonly dir: string;
  readonly manifest?: string;
  readonly bundle?: string;
  readonly plugin?: string;
  readonly version?: string;
  readonly checks: readonly PluginCheckItem[];
  readonly errors: readonly string[];
  readonly commands: readonly PluginCommandSummary[];
}

interface RolldownOutputChunk {
  readonly type: string;
  readonly code?: string;
}

interface RolldownBundle {
  generate(options: { readonly format: "cjs"; readonly minify?: boolean }): Promise<{ readonly output: readonly RolldownOutputChunk[] }>;
  close(): Promise<void>;
}

interface RolldownModule {
  rolldown(options: {
    readonly input: string;
    readonly platform?: "neutral" | "browser" | "node";
    readonly external?: (id: string) => boolean;
    readonly onwarn?: () => void;
  }): Promise<RolldownBundle>;
}

const DEFAULT_IO: PluginCliIo = {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
  cwd: () => process.cwd(),
};

const SUMMARY_MAX = 40;
const BUNDLE_MAX_BYTES = 2_000_000;
const MIN_DOC_WORDS = 3;
const DEFAULT_ENTRY = "src/index.ts";
const DEFAULT_OUT_FILE = "dist/plugin.js";
const DEFAULT_CATEGORY = CATEGORIES[CATEGORIES.length - 1] ?? "AI";
const DEFAULT_ICON = "a-sheet";
const DEFAULT_COLOR = "blue";
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const COMMAND_NAME_PATTERN = /^[a-z][a-zA-Z0-9-]{0,31}$/;
const DESTRUCTIVE_WRITE_NAME = /^(?:remove|delete|revoke|expel|takedown|withdraw)/i;

const WORKER_ALLOWED_IMPORTS: ReadonlySet<string> = new Set([
  "@pol/app-kit",
  "@pol/app-kit/commands",
  "@pol/app-kit/refusal",
  "@pol/app-kit/source",
  "@pol/app-kit/tree",
  "@pol/contract/refusal",
  "@pol/contract/source",
  "@pol/view",
]);

const NODE_BUILTINS: ReadonlySet<string> = new Set(
  builtinModules.flatMap((name) => (name.startsWith("node:") ? [name, name.slice(5)] : [name, `node:${name}`])),
);

const PLUGIN_USAGE = `Usage:
  pol plugin init <id> [--dir <path>] [--force] [--json]
  pol plugin build [--dir <path>] [--entry <path>] [--out <path>] [--no-minify] [--json]
  pol plugin check [<path>] [--dir <path>] [--json]

Scaffold, bundle, and sandbox-verify third-party Pol workshop plugins.`;

const PLUGIN_SUB_USAGE = {
  init: `Usage: pol plugin init <id> [--dir <path>] [--force] [--json]

Create a zero-comment Pol workshop plugin scaffold with manifest.json, src/index.ts, and README.md.`,
  build: `Usage: pol plugin build [--dir <path>] [--entry <path>] [--out <path>] [--no-minify] [--json]

Bundle plugin source into a single-file Pol Worker bundle (default dist/plugin.js).`,
  check: `Usage: pol plugin check [<path>] [--dir <path>] [--json]

Validate manifest.json, scan for forbidden globals/modules, and load the bundle in Pol's headless Worker sandbox.`,
} as const;

type PluginSubcommand = keyof typeof PLUGIN_SUB_USAGE;

function isPluginSubcommand(value: string): value is PluginSubcommand {
  return Object.hasOwn(PLUGIN_SUB_USAGE, value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function emitError(code: string, messageKey: string, nextStep: string, jsonMode: boolean, io: PluginCliIo, exitCode: number): number {
  if (jsonMode) {
    io.stdout(
      JSON.stringify({
        ok: false,
        error: {
          code,
          retryable: false,
          messageKey,
          nextStep,
        },
      }),
    );
  } else {
    io.stderr(`pol plugin: ${messageKey}`);
    if (nextStep !== "") io.stderr(`Next: ${nextStep}`);
  }
  return exitCode;
}

/** Validates a workshop plugin short ID and returns an error reason if invalid. */
export function validatePluginId(id: string): string | undefined {
  const trimmed = id.trim();
  if (trimmed === "") return "Plugin id is required.";
  if (!SHORT_NAME.test(trimmed) || trimmed.endsWith("-") || trimmed.includes("--")) {
    return `Invalid plugin id "${id}". Use lowercase letters, digits, and single hyphens (a-z, 0-9, -), 1-32 chars, starting with a letter.`;
  }
  if (RESERVED_NAMES.has(trimmed)) {
    return `Plugin id "${trimmed}" is reserved by Pol and cannot be used.`;
  }
  return undefined;
}

function toDisplayTitle(id: string): string {
  return id
    .split("-")
    .filter((part) => part !== "")
    .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`)
    .join(" ");
}

function isSafeRelativeSubpath(raw: string): boolean {
  if (raw.trim() === "" || isAbsolute(raw)) return false;
  const normalized = raw.replaceAll("\\", "/");
  if (normalized.startsWith("/") || normalized.startsWith("../") || normalized === ".." || normalized.includes("/../")) {
    return false;
  }
  return true;
}

function resolveContainedPath(baseDir: string, relPath: string): string | undefined {
  if (!isSafeRelativeSubpath(relPath)) return undefined;
  const root = resolve(baseDir);
  const full = resolve(root, relPath);
  const rel = relative(root, full);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return undefined;
  return full;
}

function buildScaffoldManifest(id: string): PluginManifest {
  const title = toDisplayTitle(id);
  return {
    id,
    name: title,
    summary: `${title} workshop plugin for Pol`.slice(0, SUMMARY_MAX),
    version: "0.1.0",
    category: DEFAULT_CATEGORY,
    icon: DEFAULT_ICON,
    color: DEFAULT_COLOR,
    entry: DEFAULT_ENTRY,
    outFile: DEFAULT_OUT_FILE,
    permissions: {
      grants: {
        keys: {
          types: [`${id}/item`],
        },
      },
      services: [],
      network: [],
    },
  };
}

function buildScaffoldSource(id: string): string {
  const title = toDisplayTitle(id);
  const recordType = `${id}/item`;
  return `import { PAGE_SERVICES, declareTypes, defineCommands, definePage, newKey, refused, s, ui } from "@pol/app-kit";
import type { HeldRecord, Unit } from "@pol/app-kit";

const RECORD_TYPE = ${JSON.stringify(recordType)};

type PageContext = Parameters<typeof definePage>[0] & PluginContext;

interface PluginStoreRow {
  readonly header: { readonly key: string; readonly by: string; readonly at: number | bigint };
  readonly body?: Readonly<Record<string, unknown>> | undefined;
  readonly pending?: boolean | undefined;
}

interface PluginContext {
  readonly city: { now(): { readonly did: string; readonly label: string; readonly me?: string } };
  readonly clock: { now(): number };
  readonly store: {
    localQuery(q: {
      readonly to?: string;
      readonly type?: string;
      readonly key?: string;
      readonly by?: string;
    }): Promise<readonly PluginStoreRow[]>;
    write(input: {
      readonly type: string;
      readonly key: string;
      readonly to: string;
      readonly body: Readonly<Record<string, unknown>>;
    }): Promise<unknown>;
    remove(input: { readonly type: string; readonly key: string; readonly to: string }): Promise<unknown>;
  };
}

interface ItemView {
  readonly key: string;
  readonly by: string;
  readonly text: string;
  readonly at: number;
  readonly pending: boolean;
}

function foldItem(row: PluginStoreRow): ItemView | undefined {
  if (!row.body || typeof row.body.text !== "string") return undefined;
  const text = row.body.text.trim();
  if (text === "") return undefined;
  return {
    key: String(row.header.key),
    by: String(row.header.by),
    text,
    at: Number(row.header.at),
    pending: row.pending === true,
  };
}

function entryIdOf(by: string, key: string): string {
  return \`\${by}\\u0000\${key}\`;
}

function compareItems(a: ItemView, b: ItemView): number {
  if (a.at !== b.at) return b.at - a.at;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

function projectItems(rows: ReadonlyMap<string, ItemView>): readonly ItemView[] {
  return [...rows.values()].sort(compareItems);
}

function foldRows(rows: readonly PluginStoreRow[]): readonly ItemView[] {
  const acc = new Map<string, ItemView>();
  for (const row of rows) {
    const item = foldItem(row);
    const id = entryIdOf(row.header.by, row.header.key);
    if (item) acc.set(id, item);
    else acc.delete(id);
  }
  return projectItems(acc);
}

function itemsUnit(cityDid: string): Unit<ReadonlyMap<string, ItemView>, readonly ItemView[]> {
  return {
    key: \`\${name}:items:\${cityDid}\`,
    version: 1,
    reads: [{ to: cityDid, type: RECORD_TYPE }],
    init: () => new Map<string, ItemView>(),
    apply(state: ReadonlyMap<string, ItemView>, rec: HeldRecord) {
      const id = entryIdOf(rec.header.by, rec.header.key);
      const item = foldItem(rec);
      const next = new Map(state);
      if (item) next.set(id, item);
      else next.delete(id);
      return next;
    },
    retract(state: ReadonlyMap<string, ItemView>, path: { readonly by: string; readonly key: string }) {
      const id = entryIdOf(path.by, path.key);
      if (!state.has(id)) return state;
      const next = new Map(state);
      next.delete(id);
      return next;
    },
    view: projectItems,
  };
}

export const name = ${JSON.stringify(id)};
export const inject = PAGE_SERVICES;
export const grants = { keys: { types: [RECORD_TYPE] } };
export const types = declareTypes([
  { type: RECORD_TYPE, word: ${JSON.stringify(`${title} item`)}, reach: "public", growth: "event" },
]);

const itemViewSchema = s.object({
  key: s.string(64),
  by: s.string(128),
  text: s.string(280),
  at: s.int(),
  pending: s.boolean(),
});

export function commands(ctx: PluginContext) {
  return defineCommands({
    status: {
      doc: "Return current plugin metadata and local item count.",
      effect: "read",
      args: s.object({}),
      ret: s.object({
        plugin: s.string(64),
        city: s.string(128),
        label: s.string(128),
        count: s.int(),
        offlineReady: s.boolean(),
      }),
      async run() {
        const city = ctx.city.now();
        const rows = await ctx.store.localQuery({ to: city.did, type: RECORD_TYPE });
        const items = foldRows(rows);
        return {
          ok: true,
          data: {
            plugin: name,
            city: city.did,
            label: city.label,
            count: items.length,
            offlineReady: true,
          },
        };
      },
    },
    create: {
      doc: "Create a signed item record in the active city.",
      effect: "write",
      args: s.object({
        text: s.doc(s.text(280), "Item text content to store"),
      }),
      ret: s.object({
        key: s.string(64),
        text: s.string(280),
        by: s.string(128),
        at: s.int(),
      }),
      errs: {
        forbidden: "Sign in to a city identity before creating items.",
      },
      async run({ text }: { readonly text: string }) {
        const city = ctx.city.now();
        if (!city.me) {
          return refused(
            "forbidden",
            "Sign in to a city identity before creating items.",
            undefined,
            "Unlock or select an identity and retry.",
          );
        }
        const trimmed = text.trim();
        const at = ctx.clock.now();
        const key = newKey(at, trimmed);
        await ctx.store.write({
          type: RECORD_TYPE,
          key,
          to: city.did,
          body: { text: trimmed },
        });
        return { ok: true, data: { key, text: trimmed, by: city.me, at } };
      },
    },
    list: {
      doc: "List signed item records stored for this plugin.",
      effect: "read",
      args: s.object({
        limit: s.optional(s.doc(s.int(), "Maximum number of items to return")),
      }),
      ret: s.object({
        count: s.int(),
        items: s.array(itemViewSchema),
      }),
      async run({ limit }: { readonly limit?: number }) {
        const city = ctx.city.now();
        const rows = await ctx.store.localQuery({ to: city.did, type: RECORD_TYPE });
        const all = foldRows(rows);
        const items = limit !== undefined ? all.slice(0, Math.max(0, Math.trunc(limit))) : all;
        return { ok: true, data: { count: items.length, items } };
      },
    },
    remove: {
      doc: "Remove an item record you authored from the active city.",
      effect: "write",
      confirm: true,
      args: s.object({
        key: s.doc(s.text(64), "Key of the item record to remove"),
      }),
      ret: s.object({
        key: s.string(64),
        removed: s.boolean(),
      }),
      errs: {
        forbidden: "Sign in to a city identity before removing items.",
        not_found: "No matching item record exists for your identity.",
      },
      async run({ key }: { readonly key: string }) {
        const city = ctx.city.now();
        if (!city.me) {
          return refused(
            "forbidden",
            "Sign in to a city identity before removing items.",
            undefined,
            "Unlock or select an identity and retry.",
          );
        }
        const trimmedKey = key.trim();
        const rows = await ctx.store.localQuery({ to: city.did, type: RECORD_TYPE, key: trimmedKey, by: city.me });
        if (!rows.some((row) => row && row.body !== undefined)) {
          return refused(
            "not_found",
            \`Item "\${trimmedKey}" was not found for this identity.\`,
            "key",
            \`Run "\${name} list" to inspect your keys.\`,
          );
        }
        await ctx.store.remove({ type: RECORD_TYPE, key: trimmedKey, to: city.did });
        return { ok: true, data: { key: trimmedKey, removed: true } };
      },
    },
  });
}

export function apply(ctx: PageContext): void {
  definePage<{ readonly draft: string }, { readonly items: readonly ItemView[] }>(ctx, {
    state: { draft: "" },
    units: (register, cityDid) => ({
      items: register(itemsUnit(cityDid)),
    }),
    render(page) {
      const items = page.slices.items;
      const canWrite = Boolean(page.city.me);
      const trimmedDraft = page.state.draft.trim();
      return ui.page(
        { title: ${JSON.stringify(title)}, sub: page.city.label || "Local city" },
        ui.section(
          "Add item",
          ui.form(
            ui.field("Text", ui.input(page.state.draft, (draft) => page.set({ draft }), { placeholder: "Write an item" })),
            ui.actions(
              ui.button(
                "Save",
                () =>
                  page.run(async () => {
                    if (trimmedDraft === "" || !page.city.me) return;
                    const key = newKey(ctx.clock.now(), trimmedDraft);
                    await ctx.store.write({
                      type: RECORD_TYPE,
                      key,
                      to: page.city.did,
                      body: { text: trimmedDraft },
                    });
                    page.set({ draft: "" });
                  }),
                { tone: "accent", disabled: page.busy || !canWrite || trimmedDraft === "" },
              ),
            ),
          ),
          !canWrite ? ui.note("Sign in to add or remove items.", "warn") : null,
        ),
        ui.section(
          "Items",
          !page.ready
            ? ui.note("Loading local items...")
            : items.length === 0
              ? ui.empty("No items yet.")
              : ui.list(
                  ...items.map((item) =>
                    ui.row({
                      title: item.text,
                      sub: [item.by, item.pending ? " · " : false, ui.unsent(item)],
                      ...(item.by === page.city.me
                        ? {
                            end: ui.button(
                              "Remove",
                              () =>
                                page.run(async () => {
                                  await ctx.store.remove({ type: RECORD_TYPE, key: item.key, to: page.city.did });
                                }),
                              { tone: "bad", small: true, disabled: page.busy },
                            ),
                          }
                        : {}),
                    }),
                  ),
                ),
        ),
      );
    },
  });
}
`;
}

function buildScaffoldReadme(id: string): string {
  const title = toDisplayTitle(id);
  return `# ${title}

Third-party workshop plugin for Pol (\`${id}\`).

## Quickstart

\`\`\`sh
pol plugin build
pol plugin check --json
\`\`\`

When ready to publish, check the active account and city before confirming.

\`\`\`sh
pol push publish --name ${id} --title "${title}" --version 0.1.0 --code "$(cat dist/plugin.js)"
\`\`\`

## Terminal and MCP

Run \`pol tui\`, open **Workshop**, and install **${title}**. The enabled
plugin appears under **Commands** and as **+ ${title}** in the menu.
Open a command to see its help. Press Enter for options, then \`x\` to run
or review. Confirm a write with \`y\`. Press \`i\` in Workshop to manage it.

Export commands from \`commands(ctx)\` using \`defineCommands\` in
\`src/index.ts\`. Each command’s description, argument types and effect
drive the help, fields and confirmation in the terminal. No separate TUI
registration is needed. After installation, inspect \`pol ${id} --schema\`
or start \`pol mcp --apps ${id}\` and request \`tools/list\`.

For a settings page, expose a read command named \`settings\` and write
commands such as \`setSettings\` or \`resetSettings\`. **Settings** lists the
available commands for this app. Opening the page runs no plugin actions.
The plugin owns its values and must save them before returning success.

## Commands

- \`pol ${id} status\` — Return plugin metadata and local item count (read, offline-ready)
- \`pol ${id} list [--limit <n>]\` — List signed item records from local store (read)
- \`pol ${id} create --text "<item>"\` — Create a signed item record (write)
- \`pol ${id} remove --key <key> --yes\` — Remove your item record (destructive write, \`confirm: true\`)

## Structure

- \`manifest.json\` — Workshop metadata, entry path, and declared permissions
- \`src/index.ts\` — Local-first projection unit, typed \`commands\`, and Apple HIG \`apply\` UI
- \`dist/plugin.js\` — Single-file Worker bundle generated by \`pol plugin build\`
`;
}

/** Scaffolds a new workshop plugin project directory with manifest, source, and README. */
export function initPluginProject(options: {
  readonly id: string;
  readonly dir?: string;
  readonly force?: boolean;
  readonly cwd?: string;
}): PluginInitResult {
  const idError = validatePluginId(options.id);
  if (idError !== undefined) {
    throw new Error(idError);
  }
  const id = options.id.trim();
  const baseCwd = resolve(options.cwd ?? process.cwd());
  const targetDir = options.dir !== undefined ? resolve(baseCwd, options.dir) : resolve(baseCwd, id);

  const existing = lstatSync(targetDir, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isDirectory()) {
      throw new Error(`Target path "${targetDir}" exists and is not a directory.`);
    }
    const entries = readdirSync(targetDir);
    if (entries.length > 0 && !options.force) {
      throw new Error(`Target directory "${targetDir}" is not empty. Pass --force to overwrite.`);
    }
  }

  mkdirSync(join(targetDir, "src"), { recursive: true });
  const manifestPath = join(targetDir, "manifest.json");
  const sourcePath = join(targetDir, "src", "index.ts");
  const readmePath = join(targetDir, "README.md");

  writeFileSync(manifestPath, `${JSON.stringify(buildScaffoldManifest(id), null, 2)}\n`);
  writeFileSync(sourcePath, buildScaffoldSource(id));
  writeFileSync(readmePath, buildScaffoldReadme(id));

  return {
    ok: true,
    id,
    dir: targetDir,
    files: ["manifest.json", "src/index.ts", "README.md"],
  };
}

function ancestorDirs(startDir: string, maxDepth = 6): string[] {
  const dirs: string[] = [];
  let cur = resolve(startDir);
  for (let i = 0; i < maxDepth; i++) {
    dirs.push(cur);
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return dirs;
}

async function loadRolldown(searchRoots: readonly string[]): Promise<RolldownModule | undefined> {
  const pkgName = "rolldown";
  const visited = new Set<string>();
  for (const root of searchRoots) {
    for (const dir of ancestorDirs(root)) {
      if (visited.has(dir)) continue;
      visited.add(dir);
      try {
        const req = createRequire(join(dir, "package.json"));
        const resolved = req.resolve(pkgName);
        const mod = (await import(pathToFileURL(resolved).href)) as Partial<RolldownModule>;
        if (typeof mod.rolldown === "function") return mod as RolldownModule;
      } catch {}
    }
  }
  return undefined;
}

function isNodeBuiltinSpecifier(specifier: string): boolean {
  const clean = specifier.split("?")[0] ?? "";
  if (clean.startsWith("node:")) return true;
  if (NODE_BUILTINS.has(clean)) return true;
  const head = clean.split("/")[0] ?? "";
  return NODE_BUILTINS.has(head);
}

function isExternalBundleSpecifier(specifier: string): boolean {
  if (WORKER_ALLOWED_IMPORTS.has(specifier)) return true;
  if (specifier.startsWith("@pol/")) return true;
  return isNodeBuiltinSpecifier(specifier);
}

function wrapWorkerFactory(cjsBody: string): string {
  return `(require) => {\nconst module = { exports: {} };\nlet exports = module.exports;\n${cjsBody.trimEnd()}\nreturn module.exports;\n}\n`;
}

function transpileSingleFileFallback(entryPath: string): string {
  const raw = readFileSync(entryPath, "utf8");
  const stripped = extname(entryPath) === ".ts" || extname(entryPath) === ".mts" ? stripTypeScriptTypes(raw, { mode: "transform" }) : raw;
  const exportedNames: string[] = [];
  let body = stripped;

  body = body.replace(/^\s*import\s+type\s+[\s\S]*?from\s+["'][^"']+["']\s*;?\s*$/gm, "");
  body = body.replace(/^\s*import\s+\{([^}]+)\}\s+from\s+["']([^"']+)["']\s*;?/gm, (_m, names: string, spec: string) => {
    if (spec.startsWith(".")) {
      throw new Error(`Relative import "${spec}" requires rolldown to bundle multiple files.`);
    }
    const mapped = names
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "" && !part.startsWith("type "))
      .map((part) => part.replace(/\s+as\s+/, ": "))
      .join(", ");
    return `const { ${mapped} } = require(${JSON.stringify(spec)});`;
  });
  body = body.replace(/^\s*import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+["']([^"']+)["']\s*;?/gm, (_m, alias: string, spec: string) => {
    if (spec.startsWith(".")) {
      throw new Error(`Relative import "${spec}" requires rolldown to bundle multiple files.`);
    }
    return `const ${alias} = require(${JSON.stringify(spec)});`;
  });
  body = body.replace(/^\s*import\s+([A-Za-z_$][\w$]*)\s+from\s+["']([^"']+)["']\s*;?/gm, (_m, alias: string, spec: string) => {
    if (spec.startsWith(".")) {
      throw new Error(`Relative import "${spec}" requires rolldown to bundle multiple files.`);
    }
    return `const ${alias} = require(${JSON.stringify(spec)});`;
  });
  body = body.replace(/^\s*export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm, (match, fnName: string) => {
    exportedNames.push(fnName);
    return match.replace(/^\s*export\s+/, "");
  });
  body = body.replace(/^\s*export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)/gm, (_match, kind: string, varName: string) => {
    exportedNames.push(varName);
    return `${kind} ${varName}`;
  });
  body = body.replace(/^\s*export\s+default\s+/gm, "module.exports = ");
  body = body.replace(/^\s*export\s+\{([^}]+)\}\s*;?/gm, (_m, list: string) => {
    const assigns: string[] = [];
    for (const part of list.split(",")) {
      const cleaned = part.trim();
      if (cleaned === "") continue;
      const [local, exported] = cleaned.split(/\s+as\s+/).map((item) => item.trim());
      if (local) assigns.push(`exports[${JSON.stringify(exported ?? local)}] = ${local};`);
    }
    return assigns.join("\n");
  });

  const footer = exportedNames.map((n) => `exports[${JSON.stringify(n)}] = ${n};`).join("\n");
  return wrapWorkerFactory(`${body.trimEnd()}\n${footer}`);
}

/** Bundles a workshop plugin entry into a worker-ready single-file script. */
export async function buildPluginProject(options: {
  readonly dir?: string;
  readonly entry?: string;
  readonly outFile?: string;
  readonly minify?: boolean;
  readonly cwd?: string;
}): Promise<PluginBuildResult> {
  const baseCwd = resolve(options.cwd ?? process.cwd());
  const projectDir = options.dir !== undefined ? resolve(baseCwd, options.dir) : baseCwd;
  const dirStat = lstatSync(projectDir, { throwIfNoEntry: false });
  if (!dirStat?.isDirectory()) {
    throw new Error(`Plugin directory "${projectDir}" does not exist.`);
  }

  let manifestEntry = DEFAULT_ENTRY;
  let manifestOut = DEFAULT_OUT_FILE;
  const manifestPath = join(projectDir, "manifest.json");
  if (lstatSync(manifestPath, { throwIfNoEntry: false })?.isFile()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
    } catch (err) {
      throw new Error(`Invalid JSON in manifest.json: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (isPlainRecord(parsed)) {
      if (typeof parsed.entry === "string" && parsed.entry.trim() !== "") manifestEntry = parsed.entry.trim();
      if (typeof parsed.outFile === "string" && parsed.outFile.trim() !== "") manifestOut = parsed.outFile.trim();
    }
  }

  const entryPath =
    options.entry !== undefined
      ? resolve(projectDir, options.entry)
      : (resolveContainedPath(projectDir, manifestEntry) ?? resolve(projectDir, manifestEntry));
  const outPath =
    options.outFile !== undefined
      ? resolve(projectDir, options.outFile)
      : (resolveContainedPath(projectDir, manifestOut) ?? resolve(projectDir, manifestOut));

  if (!lstatSync(entryPath, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Plugin entry file "${entryPath}" does not exist.`);
  }

  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const rd = await loadRolldown([projectDir, baseCwd, moduleDir]);
  let wrapped: string;
  let bundler: "rolldown" | "builtin";

  if (rd) {
    const bundle = await rd.rolldown({
      input: entryPath,
      platform: "neutral",
      external: isExternalBundleSpecifier,
      onwarn: () => {},
    });
    try {
      const generated = await bundle.generate({
        format: "cjs",
        minify: options.minify !== false,
      });
      const chunks = generated.output.filter((item) => item.type === "chunk" && typeof item.code === "string");
      if (chunks.length !== 1 || !chunks[0]?.code) {
        throw new Error(`Expected exactly one bundled chunk for "${entryPath}", got ${chunks.length}.`);
      }
      wrapped = wrapWorkerFactory(chunks[0].code);
      bundler = "rolldown";
    } finally {
      await bundle.close();
    }
  } else {
    wrapped = transpileSingleFileFallback(entryPath);
    bundler = "builtin";
  }

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, wrapped, "utf8");

  const bytes = Buffer.byteLength(wrapped, "utf8");
  const sha256 = createHash("sha256").update(wrapped, "utf8").digest("hex");

  return {
    ok: true,
    dir: projectDir,
    entry: entryPath,
    outFile: outPath,
    bytes,
    sha256,
    bundler,
  };
}

function stringListOf(value: unknown, label: string, errors: string[]): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string" && item.trim() !== "")) {
    errors.push(`manifest.json ${label} must be an array of non-empty strings.`);
    return [];
  }
  return value.map((item) => item.trim());
}

function normalizeAllowedHost(entry: string): string | undefined {
  const trimmed = entry.trim().toLowerCase();
  if (trimmed === "") return undefined;
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    try {
      return new URL(trimmed).hostname.toLowerCase();
    } catch {
      return undefined;
    }
  }
  if (/^[a-z0-9.-]+(?::\d+)?$/.test(trimmed)) {
    return trimmed.split(":")[0];
  }
  return undefined;
}

function validateManifestObject(raw: unknown): { readonly manifest?: PluginManifest; readonly errors: string[] } {
  const errors: string[] = [];
  if (!isPlainRecord(raw)) {
    return { errors: ["manifest.json must contain a JSON object."] };
  }

  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const idErr = validatePluginId(id);
  if (idErr !== undefined) errors.push(`manifest.json: ${idErr}`);

  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (name === "" || [...name].length > 80) {
    errors.push("manifest.json name must be a non-empty string up to 80 characters.");
  }

  const version = typeof raw.version === "string" ? raw.version.trim() : "";
  if (!SEMVER_PATTERN.test(version)) {
    errors.push(`manifest.json version "${String(raw.version ?? "")}" must be a valid semver string (for example 0.1.0).`);
  }

  let summary: string | undefined;
  if (raw.summary !== undefined) {
    if (typeof raw.summary !== "string") {
      errors.push("manifest.json summary must be a string.");
    } else if ([...raw.summary.trim()].length > SUMMARY_MAX) {
      errors.push(`manifest.json summary exceeds maximum length of ${SUMMARY_MAX} characters.`);
    } else {
      summary = raw.summary.trim();
    }
  }

  let category: string | undefined;
  if (raw.category !== undefined) {
    if (typeof raw.category !== "string" || !(CATEGORIES as readonly string[]).includes(raw.category)) {
      errors.push(`manifest.json category "${String(raw.category)}" is not a supported Pol workshop category.`);
    } else {
      category = raw.category;
    }
  }

  let icon: string | undefined;
  if (raw.icon !== undefined) {
    const allowedIcons: readonly string[] = [...APP_ICONS, ...APP_ART];
    if (typeof raw.icon !== "string" || !allowedIcons.includes(raw.icon)) {
      errors.push(`manifest.json icon "${String(raw.icon)}" is not a supported Pol icon or artwork identifier.`);
    } else {
      icon = raw.icon;
    }
  }

  let color: string | undefined;
  if (raw.color !== undefined) {
    if (typeof raw.color !== "string" || !(COLORS as readonly string[]).includes(raw.color)) {
      errors.push(`manifest.json color "${String(raw.color)}" is not one of ${COLORS.join(", ")}.`);
    } else {
      color = raw.color;
    }
  }

  let entry: string | undefined;
  if (raw.entry !== undefined) {
    if (typeof raw.entry !== "string" || !isSafeRelativeSubpath(raw.entry)) {
      errors.push("manifest.json entry must be a safe relative file path inside the plugin directory.");
    } else {
      entry = raw.entry.trim();
    }
  }

  let outFile: string | undefined;
  if (raw.outFile !== undefined) {
    if (typeof raw.outFile !== "string" || !isSafeRelativeSubpath(raw.outFile)) {
      errors.push("manifest.json outFile must be a safe relative file path inside the plugin directory.");
    } else {
      outFile = raw.outFile.trim();
    }
  }

  let permissions: PluginManifestPermissions | undefined;
  if (raw.permissions !== undefined) {
    if (!isPlainRecord(raw.permissions)) {
      errors.push("manifest.json permissions must be an object.");
    } else {
      const services = stringListOf(raw.permissions.services, "permissions.services", errors);
      const network = stringListOf(raw.permissions.network, "permissions.network", errors);
      for (const host of network) {
        if (normalizeAllowedHost(host) === undefined) {
          errors.push(`manifest.json permissions.network entry "${host}" is not a valid hostname or URL.`);
        }
      }
      let grants: PluginManifestPermissions["grants"];
      if (raw.permissions.grants !== undefined) {
        if (!isPlainRecord(raw.permissions.grants)) {
          errors.push("manifest.json permissions.grants must be an object.");
        } else {
          const g = raw.permissions.grants;
          let keys: { readonly types?: readonly string[] } | undefined;
          if (g.keys !== undefined) {
            if (!isPlainRecord(g.keys)) {
              errors.push("manifest.json permissions.grants.keys must be an object.");
            } else {
              keys = { types: stringListOf(g.keys.types, "permissions.grants.keys.types", errors) };
            }
          }
          let data: { readonly read?: readonly string[]; readonly write?: readonly string[] } | undefined;
          if (g.data !== undefined) {
            if (!isPlainRecord(g.data)) {
              errors.push("manifest.json permissions.grants.data must be an object.");
            } else {
              data = {
                read: stringListOf(g.data.read, "permissions.grants.data.read", errors),
                write: stringListOf(g.data.write, "permissions.grants.data.write", errors),
              };
            }
          }
          const slots = g.slots !== undefined ? stringListOf(g.slots, "permissions.grants.slots", errors) : undefined;
          grants = {
            ...(keys ? { keys } : {}),
            ...(data ? { data } : {}),
            ...(slots ? { slots } : {}),
          };
        }
      }
      permissions = {
        ...(grants ? { grants } : {}),
        services,
        network,
      };
    }
  }

  if (errors.length > 0) return { errors };
  return {
    manifest: {
      id,
      name,
      version,
      ...(summary !== undefined ? { summary } : {}),
      ...(category !== undefined ? { category } : {}),
      ...(icon !== undefined ? { icon } : {}),
      ...(color !== undefined ? { color } : {}),
      ...(entry !== undefined ? { entry } : {}),
      ...(outFile !== undefined ? { outFile } : {}),
      ...(permissions !== undefined ? { permissions } : {}),
    },
    errors: [],
  };
}

function scanCodeSecurity(code: string, label: string, allowedNetworkHosts: ReadonlySet<string>): string[] {
  const issues = new Set<string>();

  if (
    /\beval\s*\(/.test(code) ||
    /\(\s*0\s*,\s*eval\s*\)/.test(code) ||
    /(?:globalThis|window|self)\s*(?:\.\s*eval\b|\[\s*["']eval["']\s*\])/.test(code)
  ) {
    issues.add(`Forbidden dynamic evaluation ("eval") detected in ${label}.`);
  }
  if (/\bnew\s+Function\s*\(/.test(code) || /\bFunction\s*\(/.test(code) || /\.constructor\s*\(\s*["'`]return\b/.test(code)) {
    issues.add(`Forbidden dynamic code constructor ("Function") detected in ${label}.`);
  }
  if (
    /\bprocess\s*\.\s*env\b/.test(code) ||
    /\bprocess\s*\[\s*["']env["']\s*\]/.test(code) ||
    /\bprocess\s*\.\s*(?:exit|binding|dlopen|kill|mainModule|cwd|chdir)\b/.test(code) ||
    /\bglobalThis\s*\.\s*process\b/.test(code)
  ) {
    issues.add(`Forbidden host process access ("process.env" or process API) detected in ${label}.`);
  }
  if (
    /\bfetch\s*\(/.test(code) ||
    /\bnew\s+WebSocket\s*\(/.test(code) ||
    /\bnew\s+EventSource\s*\(/.test(code) ||
    /\bnew\s+XMLHttpRequest\s*\(/.test(code)
  ) {
    issues.add(`Forbidden direct network API call (fetch/WebSocket/XHR) detected in ${label}; use declared city services instead.`);
  }

  const importPatterns = [
    /\brequire\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g,
    /\bimport\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g,
    /\bimport\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g,
    /\bexport\s+(?:[\s\S]*?\s+from\s+)["']([^"']+)["']/g,
  ];
  for (const pattern of importPatterns) {
    for (const match of code.matchAll(pattern)) {
      const spec = match[1]?.trim() ?? "";
      if (spec === "" || spec.startsWith(".")) continue;
      if (isNodeBuiltinSpecifier(spec)) {
        issues.add(`Forbidden Node.js module "${spec}" imported in ${label}.`);
      } else if (!WORKER_ALLOWED_IMPORTS.has(spec)) {
        issues.add(`Disallowed external module "${spec}" imported in ${label}.`);
      }
    }
  }

  for (const match of code.matchAll(/https?:\/\/[^\s"'`)\\]+/g)) {
    const rawUrl = match[0] ?? "";
    try {
      const host = new URL(rawUrl).hostname.toLowerCase();
      if (host !== "" && !allowedNetworkHosts.has(host)) {
        issues.add(
          `Undeclared network host "${host}" referenced in ${label}; declare it in manifest.json permissions.network or remove it.`,
        );
      }
    } catch {}
  }

  return [...issues];
}

/** Counts meaningful non-trivial words in a command documentation string. */
export function countMeaningfulWords(doc: string): number {
  const tokens = doc.trim().split(/\s+/);
  let count = 0;
  for (const token of tokens) {
    const cleaned = token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (/[\p{L}\p{N}]/u.test(cleaned)) count += 1;
  }
  return count;
}

function toSvcWord(raw: string): string {
  const kebab = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/_/g, "-")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return (kebab || "cmd").slice(0, 32);
}

function extractInjectServices(inject: unknown): { readonly required: readonly string[]; readonly optional: readonly string[] } {
  if (Array.isArray(inject)) {
    return {
      required: inject.filter((x): x is string => typeof x === "string" && x.startsWith("svc.")).map((x) => x.slice(4)),
      optional: [],
    };
  }
  if (isPlainRecord(inject)) {
    if ("required" in inject || "optional" in inject) {
      const req = Array.isArray(inject.required)
        ? inject.required.filter((x): x is string => typeof x === "string" && x.startsWith("svc.")).map((x) => x.slice(4))
        : [];
      const opt = Array.isArray(inject.optional)
        ? inject.optional.filter((x): x is string => typeof x === "string" && x.startsWith("svc.")).map((x) => x.slice(4))
        : [];
      return { required: req, optional: opt };
    }
    return {
      required: Object.keys(inject)
        .filter((k) => k.startsWith("svc."))
        .map((k) => k.slice(4)),
      optional: [],
    };
  }
  return { required: [], optional: [] };
}

function stringArrayOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
}

function checkManifestAgainstSandbox(
  manifest: PluginManifest | undefined,
  inspected: { readonly inject: unknown; readonly grants: Record<string, unknown> },
): string[] {
  const errors: string[] = [];
  const { required: reqSvcs, optional: optSvcs } = extractInjectServices(inspected.inject);
  for (const svc of reqSvcs) {
    errors.push(`Bundle declares required city service "svc.${svc}"; move it to inject.optional so the plugin boots offline.`);
  }
  if (!manifest) return errors;

  const declaredSvcs = new Set(manifest.permissions?.services ?? []);
  for (const svc of [...new Set([...reqSvcs, ...optSvcs])]) {
    if (!declaredSvcs.has(svc)) {
      errors.push(`Bundle requests undeclared city service "${svc}" not listed in manifest.json permissions.services.`);
    }
  }

  const bundleGrants = inspected.grants;
  const manifestGrants = manifest.permissions?.grants;
  const declaredKeyTypes = new Set(manifestGrants?.keys?.types ?? []);
  const declaredReadTypes = new Set(manifestGrants?.data?.read ?? []);
  const declaredWriteTypes = new Set(manifestGrants?.data?.write ?? []);
  const declaredSlots = new Set(manifestGrants?.slots ?? []);

  if (isPlainRecord(bundleGrants.keys)) {
    for (const type of stringArrayOf(bundleGrants.keys.types)) {
      if (!declaredKeyTypes.has(type)) {
        errors.push(`Bundle requests undeclared signing type "${type}" not listed in manifest.json permissions.grants.keys.types.`);
      }
    }
  }
  if (isPlainRecord(bundleGrants.data)) {
    for (const type of stringArrayOf(bundleGrants.data.read)) {
      if (!declaredReadTypes.has(type)) {
        errors.push(`Bundle requests undeclared local read type "${type}" not listed in manifest.json permissions.grants.data.read.`);
      }
    }
    for (const type of stringArrayOf(bundleGrants.data.write)) {
      if (!declaredWriteTypes.has(type)) {
        errors.push(`Bundle requests undeclared local write type "${type}" not listed in manifest.json permissions.grants.data.write.`);
      }
    }
  }
  if (Array.isArray(bundleGrants.slots)) {
    for (const slot of stringArrayOf(bundleGrants.slots)) {
      if (!declaredSlots.has(slot)) {
        errors.push(`Bundle requests undeclared slot "${slot}" not listed in manifest.json permissions.grants.slots.`);
      }
    }
  }

  return errors;
}

const FIELD_TYPES: ReadonlySet<FieldType> = new Set(["string", "integer", "boolean", "bytes", "list", "map", "any"]);

function isFieldType(value: unknown): value is FieldType {
  return typeof value === "string" && FIELD_TYPES.has(value as FieldType);
}

function parseFieldDescription(raw: unknown): FieldDescription | undefined {
  if (!isPlainRecord(raw) || !isFieldType(raw.type)) return undefined;
  const out: FieldDescription = { type: raw.type };
  if (typeof raw.doc === "string") out.doc = raw.doc;
  if (typeof raw.max === "number") out.max = raw.max;
  if (typeof raw.min === "number") out.min = raw.min;
  if (Array.isArray(raw.enum)) {
    const allowed: (string | number)[] = [];
    for (const item of raw.enum) {
      if (typeof item === "string" || typeof item === "number") allowed.push(item);
    }
    if (allowed.length > 0) out.enum = allowed;
  }
  if (raw.items !== undefined) {
    const items = parseFieldDescription(raw.items);
    if (items) out.items = items;
  }
  if (isPlainRecord(raw.fields)) {
    const fields: Record<string, FieldDescription> = {};
    for (const [k, v] of Object.entries(raw.fields)) {
      const parsed = parseFieldDescription(v);
      if (parsed) fields[k] = parsed;
    }
    out.fields = fields;
  }
  if (Array.isArray(raw.req)) {
    out.req = raw.req.filter((k): k is string => typeof k === "string");
  }
  return out;
}

function parseMapFieldDescription(raw: unknown): MapFieldDescription | undefined {
  if (!isPlainRecord(raw) || raw.type !== "map") return undefined;
  const out: MapFieldDescription = { type: "map" };
  if (typeof raw.doc === "string") out.doc = raw.doc;
  if (isPlainRecord(raw.fields)) {
    const fields: Record<string, FieldDescription> = {};
    for (const [k, v] of Object.entries(raw.fields)) {
      const parsed = parseFieldDescription(v);
      if (parsed) fields[k] = parsed;
    }
    out.fields = fields;
  }
  if (Array.isArray(raw.req)) {
    out.req = raw.req.filter((k): k is string => typeof k === "string");
  }
  return out;
}

async function startHeadlessCheckHost(): Promise<App> {
  const emptyCity = {
    did: "did:zu:checkcity000000000000001",
    label: "Check",
    me: undefined,
    residents: [],
    holders: { coordinator: [], curator: [], inviter: [] },
    roles: [],
    resident: false,
    terms: [],
    loaded: true,
  };
  const checkHostPlugin = {
    name: "plugin-check-host",
    apply(ctx: Parameters<WorkerSandbox["activate"]>[0]) {
      const provide = (name: string, svc: unknown): void => {
        Reflect.apply(ctx.provide, ctx, [name, svc]);
      };
      const neverSettle = <T>(): Promise<T> => new Promise<T>(() => {});
      provide("city", {
        now: () => emptyCity,
        refresh: () => neverSettle(),
        settled: () => neverSettle(),
      });
      provide("clock", {
        now: () => 1_700_000_000_000,
        zone: () => 0,
      });
      provide("store", {
        query: async () => [],
        localQuery: async () => [],
        write: async () => {
          throw new Error("store.write is disabled during plugin check");
        },
        remove: async () => {
          throw new Error("store.remove is disabled during plugin check");
        },
        verify: async () => false,
      });
      provide("data", {
        read: async () => [],
        write: async () => {},
        remove: async () => {},
      });
      provide("views", {
        register: () => () => {},
        fill: () => () => {},
        refresh: () => {},
      });
      provide("files", {
        put: async () => ({ cid: "", state: "pending" }),
        read: async () => undefined,
        state: async () => undefined,
        watch: () => () => {},
      });
      provide("garden", {
        find: () => neverSettle(),
        of: () => neverSettle(),
        mine: () => neverSettle(),
      });
      provide("keys", {
        sign: async () => {
          throw new Error("keys.sign is disabled during plugin check");
        },
      });
    },
  };
  return boot(
    {
      name: "plugin-check",
      kind: "device",
      layers: [
        {
          source: "plugin-check",
          patches: [{ op: "insert", row: { id: "plugin-check-host", name: "@pol/plugin-check-host" } }],
        },
      ],
    },
    [],
    {
      modules: {
        "@pol/plugin-check-host": async () => checkHostPlugin,
      },
    },
  );
}

function validateWorkerCommands(
  pluginId: string,
  commands: Readonly<Record<string, WorkerCommandDescriptor>>,
): { readonly errors: string[]; readonly summaries: PluginCommandSummary[]; readonly retFields: ReadonlyMap<string, MapFieldDescription> } {
  const errors: string[] = [];
  const summaries: PluginCommandSummary[] = [];
  const retFields = new Map<string, MapFieldDescription>();
  const entries = Object.entries(commands);
  if (entries.length === 0) {
    errors.push("Plugin must export at least one command via defineCommands(...).");
    return { errors, summaries, retFields };
  }

  const svcName = toSvcWord(pluginId);
  for (const [cmdName, desc] of entries) {
    summaries.push({
      name: cmdName,
      effect: desc.effect,
      doc: desc.doc,
      ...(desc.confirm === true ? { confirm: true } : {}),
    });

    if (!COMMAND_NAME_PATTERN.test(cmdName)) {
      errors.push(`Command "${cmdName}" has an invalid name; expected /^[a-z][a-zA-Z0-9-]{0,31}$/.`);
      continue;
    }

    const words = countMeaningfulWords(desc.doc);
    if (words < MIN_DOC_WORDS) {
      errors.push(`Command "${cmdName}" doc "${desc.doc}" has ${words} meaningful word(s); minimum is ${MIN_DOC_WORDS} words.`);
    }

    if (desc.effect === "write" && DESTRUCTIVE_WRITE_NAME.test(cmdName) && desc.confirm !== true) {
      errors.push(
        `Command "${cmdName}" is a destructive write and must declare confirm: true so CLI and MCP callers require explicit confirmation.`,
      );
    }

    const argsField = parseMapFieldDescription(desc.args);
    if (!argsField) {
      errors.push(`Command "${cmdName}" args schema must be a valid map FieldDescription.`);
      continue;
    }
    const retField = parseMapFieldDescription(desc.ret);
    if (!retField) {
      errors.push(
        desc.ret === undefined
          ? `Command "${cmdName}" must declare a ret schema via s.object({...}) so output is validated.`
          : `Command "${cmdName}" ret schema must be a valid map FieldDescription.`,
      );
      continue;
    }
    retFields.set(cmdName, retField);

    const callKey = toSvcWord(cmdName);
    const errs = desc.errs ? Object.fromEntries(Object.entries(desc.errs).map(([word, text]) => [toSvcWord(word), text])) : undefined;
    const descProblem = descriptionProblem({
      $type: "svc",
      v: 1,
      name: svcName,
      calls: {
        [callKey]: {
          doc: desc.doc,
          args: argsField,
          ret: retField,
          ...(errs && Object.keys(errs).length > 0 ? { errs } : {}),
        },
      },
    });
    if (descProblem !== undefined) {
      errors.push(`Command "${cmdName}" schema is invalid: ${descProblem}`);
      continue;
    }

    const normalized: CommandDescriptorMap = {
      [cmdName]: {
        doc: desc.doc,
        effect: desc.effect,
        args: argsField,
        ret: retField,
        ...(desc.errs ? { errs: desc.errs } : {}),
        ...(desc.confirm === true ? { confirm: true } : {}),
      },
    };
    try {
      const tools = buildToolSchemas(pluginId, normalized);
      if (tools[0]?.inputSchema.type !== "object") {
        errors.push(`Command "${cmdName}" args schema must compile to an object JSON Schema.`);
      }
      JSON.stringify(tools);
    } catch (err) {
      errors.push(`Command "${cmdName}" JSON Schema generation failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { errors, summaries, retFields };
}

function toZuValue(value: unknown): Value {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "string" ||
    value instanceof Uint8Array ||
    Cid.isCid(value)
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => toZuValue(item));
  }
  if (isPlainRecord(value)) {
    const out: ValueMap = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = toZuValue(v);
    }
    return out;
  }
  return null;
}

async function probeWorkerOfflineReadiness(
  box: WorkerSandbox,
  commands: Readonly<Record<string, WorkerCommandDescriptor>>,
  retFields: ReadonlyMap<string, MapFieldDescription>,
  timeoutMs: number,
): Promise<{ readonly errors: string[]; readonly probedCount: number }> {
  const errors: string[] = [];
  let probedCount = 0;
  for (const [cmdName, desc] of Object.entries(commands)) {
    const req = desc.args.req;
    if (Array.isArray(req) && req.length > 0) continue;
    probedCount += 1;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const outcome = await Promise.race([
        box.invokeCommand(cmdName, {}),
        new Promise<"__timeout__">((resolve) => {
          timer = setTimeout(() => resolve("__timeout__"), timeoutMs);
        }),
      ]);
      if (outcome === "__timeout__") {
        errors.push(`Command "${cmdName}" timed out after ${timeoutMs}ms during cold-start offline check.`);
        break;
      }
      if (!isPlainRecord(outcome) || typeof outcome.ok !== "boolean") {
        errors.push(`Command "${cmdName}" did not return an ActionOutcome object during offline check.`);
        continue;
      }
      if (desc.effect === "read") {
        if (!outcome.ok) {
          const errObj = isPlainRecord(outcome.error) ? outcome.error : undefined;
          const code = typeof errObj?.code === "string" ? errObj.code : "unknown";
          errors.push(`Read command "${cmdName}" failed while offline with hung host (${code}).`);
          continue;
        }
        const retField = retFields.get(cmdName);
        if (retField) {
          const problem = valueProblem(retField, toZuValue(outcome.data), "output");
          if (problem !== undefined) {
            errors.push(`Read command "${cmdName}" returned data failing its ret schema: ${problem}.`);
          }
        }
      } else if (outcome.ok) {
        const retField = retFields.get(cmdName);
        if (retField) {
          const problem = valueProblem(retField, toZuValue(outcome.data), "output");
          if (problem !== undefined) {
            errors.push(`Write command "${cmdName}" returned data failing its ret schema: ${problem}.`);
          }
        }
      }
    } catch (err) {
      errors.push(
        `Command "${cmdName}" timed out or threw during cold-start offline check: ${err instanceof Error ? err.message : String(err)}`,
      );
      break;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  return { errors, probedCount };
}

function locateCheckTargets(
  rawTarget: string | undefined,
  cwd: string,
): {
  readonly dir: string;
  readonly manifestPath: string;
  readonly explicitBundlePath?: string;
} {
  const resolved = rawTarget !== undefined ? resolve(cwd, rawTarget) : resolve(cwd);
  const st = lstatSync(resolved, { throwIfNoEntry: false });
  if (st?.isFile()) {
    const ext = extname(resolved).toLowerCase();
    if (ext === ".json") {
      return { dir: dirname(resolved), manifestPath: resolved };
    }
    const sameDirManifest = join(dirname(resolved), "manifest.json");
    const parentDirManifest = join(dirname(dirname(resolved)), "manifest.json");
    if (existsSync(sameDirManifest)) {
      return { dir: dirname(resolved), manifestPath: sameDirManifest, explicitBundlePath: resolved };
    }
    if (existsSync(parentDirManifest)) {
      return { dir: dirname(dirname(resolved)), manifestPath: parentDirManifest, explicitBundlePath: resolved };
    }
    return { dir: dirname(resolved), manifestPath: sameDirManifest, explicitBundlePath: resolved };
  }
  return { dir: resolved, manifestPath: join(resolved, "manifest.json") };
}

/** Runs static manifest, bundle, sandbox, and command checks on a workshop plugin project. */
export async function checkPluginProject(options: {
  readonly target?: string;
  readonly cwd?: string;
  readonly timeoutMs?: number;
}): Promise<PluginCheckResult> {
  const baseCwd = resolve(options.cwd ?? process.cwd());
  const { dir, manifestPath, explicitBundlePath } = locateCheckTargets(options.target, baseCwd);
  const checks: PluginCheckItem[] = [];
  const errors: string[] = [];
  let commands: PluginCommandSummary[] = [];

  let manifest: PluginManifest | undefined;
  let manifestFound = false;
  if (lstatSync(manifestPath, { throwIfNoEntry: false })?.isFile()) {
    manifestFound = true;
    try {
      const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
      const validation = validateManifestObject(parsed);
      if (validation.errors.length > 0) {
        errors.push(...validation.errors);
        checks.push({ name: "manifest", ok: false, detail: validation.errors.join("; ") });
      } else if (validation.manifest) {
        manifest = validation.manifest;
        checks.push({ name: "manifest", ok: true, detail: `id=${manifest.id} version=${manifest.version}` });
      }
    } catch (err) {
      const msg = `manifest.json is not valid JSON: ${err instanceof Error ? err.message : String(err)}`;
      errors.push(msg);
      checks.push({ name: "manifest", ok: false, detail: msg });
    }
  } else {
    const msg = `Missing manifest.json at ${manifestPath}.`;
    errors.push(msg);
    checks.push({ name: "manifest", ok: false, detail: msg });
  }

  const bundleRel = manifest?.outFile ?? DEFAULT_OUT_FILE;
  const bundlePath = explicitBundlePath ?? resolveContainedPath(dir, bundleRel) ?? join(dir, DEFAULT_OUT_FILE);
  let bundleCode: string | undefined;
  const bundleStat = lstatSync(bundlePath, { throwIfNoEntry: false });
  if (!bundleStat?.isFile()) {
    const msg = `Missing built bundle at ${bundlePath}. Run "pol plugin build" first.`;
    errors.push(msg);
    checks.push({ name: "bundle", ok: false, detail: msg });
  } else {
    const raw = readFileSync(bundlePath, "utf8");
    const size = Buffer.byteLength(raw, "utf8");
    if (size === 0) {
      const msg = `Built bundle ${bundlePath} is empty.`;
      errors.push(msg);
      checks.push({ name: "bundle", ok: false, detail: msg });
    } else if (size > BUNDLE_MAX_BYTES) {
      const msg = `Built bundle ${bundlePath} is ${size} bytes; maximum is ${BUNDLE_MAX_BYTES} bytes.`;
      errors.push(msg);
      checks.push({ name: "bundle", ok: false, detail: msg });
    } else {
      bundleCode = raw;
      checks.push({ name: "bundle", ok: true, detail: `${size} bytes` });
    }
  }

  const allowedNetworkHosts = new Set<string>();
  for (const entry of manifest?.permissions?.network ?? []) {
    const host = normalizeAllowedHost(entry);
    if (host !== undefined) allowedNetworkHosts.add(host);
  }

  const securityErrors: string[] = [];
  if (bundleCode !== undefined) {
    securityErrors.push(...scanCodeSecurity(bundleCode, relative(dir, bundlePath) || bundlePath, allowedNetworkHosts));
  }
  const sourceRel = manifest?.entry ?? DEFAULT_ENTRY;
  const sourcePath = resolveContainedPath(dir, sourceRel);
  if (sourcePath !== undefined && lstatSync(sourcePath, { throwIfNoEntry: false })?.isFile()) {
    const srcText = readFileSync(sourcePath, "utf8");
    securityErrors.push(...scanCodeSecurity(srcText, sourceRel, allowedNetworkHosts));
  }
  const uniqueSecurityErrors = [...new Set(securityErrors)];
  if (uniqueSecurityErrors.length > 0) {
    errors.push(...uniqueSecurityErrors);
    checks.push({ name: "static-security", ok: false, detail: uniqueSecurityErrors.join("; ") });
  } else if (bundleCode !== undefined) {
    checks.push({ name: "static-security", ok: true, detail: "No forbidden globals, modules, or undeclared hosts found" });
  }

  const pluginId = manifest?.id ?? "plugin";
  if (bundleCode !== undefined) {
    let box: WorkerSandbox | undefined;
    let hostApp: App | undefined;
    try {
      const timeoutMs = options.timeoutMs ?? 3_000;
      box = await WorkerSandbox.evaluate(pluginId, bundleCode, {
        timeoutMs,
        spawnTimeoutMs: Math.max(timeoutMs, 3_000),
        print: () => {},
      });
      const inspected = box.inspected;
      if (!inspected) {
        throw new Error("Worker sandbox returned no inspection metadata.");
      }
      const outdatedMsg = outdated(inspected.inject);
      if (outdatedMsg !== undefined) {
        throw new Error(`Bundle ${outdatedMsg}`);
      }
      if (!inspected.grantsValid) {
        throw new Error("Exported grants must be a plain object.");
      }
      if (!inspected.typesValid) {
        throw new Error("Exported types must be an array.");
      }
      for (const rawType of inspected.types) {
        const t = isPlainRecord(rawType) ? rawType : {};
        if (typeof t.type !== "string" || typeof t.word !== "string" || typeof t.reach !== "string" || typeof t.growth !== "string") {
          throw new Error("Each declared type must include string fields: type, word, reach, and growth.");
        }
      }

      hostApp = await startHeadlessCheckHost();
      await box.activate(hostApp.ctx);
      checks.push({ name: "sandbox", ok: true, detail: "Loaded in headless Worker sandbox" });

      const permErrors = checkManifestAgainstSandbox(manifest, inspected);
      if (permErrors.length > 0) {
        errors.push(...permErrors);
        checks.push({ name: "permissions", ok: false, detail: permErrors.join("; ") });
      } else {
        checks.push({ name: "permissions", ok: true, detail: "Bundle grants and services match manifest.json" });
      }

      const cmdCheck = validateWorkerCommands(pluginId, box.commands);
      commands = cmdCheck.summaries;
      if (cmdCheck.errors.length > 0) {
        errors.push(...cmdCheck.errors);
        checks.push({ name: "commands", ok: false, detail: cmdCheck.errors.join("; ") });
      } else {
        checks.push({
          name: "commands",
          ok: true,
          detail: `${commands.length} valid command(s) with >=${MIN_DOC_WORDS}-word docs`,
        });
        if (uniqueSecurityErrors.length === 0 && permErrors.length === 0) {
          const probeTimeout = Math.min(options.timeoutMs ?? 400, 1_500);
          const offlineProbe = await probeWorkerOfflineReadiness(box, box.commands, cmdCheck.retFields, probeTimeout);
          if (offlineProbe.errors.length > 0) {
            errors.push(...offlineProbe.errors);
            checks.push({ name: "offline-ready", ok: false, detail: offlineProbe.errors.join("; ") });
          } else {
            checks.push({
              name: "offline-ready",
              ok: true,
              detail: `${offlineProbe.probedCount} zero-arg command(s) completed without hanging offline`,
            });
          }
        }
      }
    } catch (err) {
      const msg = `Sandbox load failed: ${err instanceof Error ? err.message : String(err)}`;
      errors.push(msg);
      checks.push({ name: "sandbox", ok: false, detail: msg });
    } finally {
      if (box) {
        await box.terminate().catch(() => undefined);
      }
      if (hostApp) {
        await hostApp.dispose().catch(() => undefined);
      }
    }
  }

  return {
    ok: errors.length === 0,
    dir,
    ...(manifestFound ? { manifest: manifestPath } : {}),
    ...(bundleCode !== undefined ? { bundle: bundlePath } : {}),
    ...(manifest ? { plugin: manifest.id, version: manifest.version } : {}),
    checks,
    errors,
    commands,
  };
}

function formatCheckHuman(result: PluginCheckResult): string {
  const lines: string[] = [];
  const header = result.plugin ? `${result.plugin}${result.version ? `@${result.version}` : ""}` : result.dir;
  lines.push(`${result.ok ? "PASS" : "FAIL"}  ${header}`);
  for (const item of result.checks) {
    lines.push(`  ${item.ok ? "ok  " : "BAD "} ${item.name.padEnd(16)} ${item.detail}`);
  }
  if (result.commands.length > 0) {
    lines.push("", "Commands:");
    const width = result.commands.reduce((max, cmd) => Math.max(max, cmd.name.length), 0);
    for (const cmd of result.commands) {
      const badge = cmd.confirm ? `${cmd.effect.padEnd(5)} confirm` : cmd.effect.padEnd(5);
      lines.push(`  ${cmd.name.padEnd(width)}  [${badge}]  ${cmd.doc}`);
    }
  }
  if (result.errors.length > 0) {
    lines.push("", "Errors:");
    for (const err of result.errors) {
      lines.push(`  - ${err}`);
    }
  }
  return lines.join("\n");
}

function runInitCli(rest: readonly string[], io: PluginCliIo): number {
  const jsonHint = rest.includes("--json");
  if (rest.includes("--help") || rest.includes("-h")) {
    io.stdout(PLUGIN_SUB_USAGE.init);
    return 0;
  }
  let parsed: { values: { dir?: string; force?: boolean; json?: boolean }; positionals: string[] };
  try {
    parsed = parseArgs({
      args: [...rest],
      options: {
        dir: { type: "string" },
        force: { type: "boolean" },
        json: { type: "boolean" },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (err) {
    return emitError(
      "invalid",
      err instanceof Error ? err.message : String(err),
      'Run "pol plugin init --help" for usage.',
      jsonHint,
      io,
      2,
    );
  }

  const jsonMode = parsed.values.json === true;
  const id = parsed.positionals[0];
  if (!id || parsed.positionals.length > 1) {
    return emitError(
      "invalid",
      parsed.positionals.length > 1 ? `Unexpected argument "${parsed.positionals[1]}".` : "Missing plugin <id> argument.",
      'Run "pol plugin init <id> [--dir <path>]"',
      jsonMode,
      io,
      2,
    );
  }

  try {
    const result = initPluginProject({
      id,
      ...(parsed.values.dir !== undefined ? { dir: parsed.values.dir } : {}),
      force: parsed.values.force === true,
      cwd: io.cwd?.() ?? process.cwd(),
    });
    if (jsonMode) {
      io.stdout(JSON.stringify(result));
    } else {
      io.stdout(
        formatHumanData({
          plugin: result.id,
          dir: result.dir,
          files: result.files.join(", "),
        }),
      );
    }
    return 0;
  } catch (err) {
    return emitError(
      "invalid",
      err instanceof Error ? err.message : String(err),
      'Run "pol plugin init --help" for usage.',
      jsonMode,
      io,
      1,
    );
  }
}

async function runBuildCli(rest: readonly string[], io: PluginCliIo): Promise<number> {
  const jsonHint = rest.includes("--json");
  if (rest.includes("--help") || rest.includes("-h")) {
    io.stdout(PLUGIN_SUB_USAGE.build);
    return 0;
  }
  let parsed: { values: { dir?: string; entry?: string; out?: string; "no-minify"?: boolean; json?: boolean }; positionals: string[] };
  try {
    parsed = parseArgs({
      args: [...rest],
      options: {
        dir: { type: "string" },
        entry: { type: "string" },
        out: { type: "string" },
        "no-minify": { type: "boolean" },
        json: { type: "boolean" },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (err) {
    return emitError(
      "invalid",
      err instanceof Error ? err.message : String(err),
      'Run "pol plugin build --help" for usage.',
      jsonHint,
      io,
      2,
    );
  }

  const jsonMode = parsed.values.json === true;
  if (parsed.positionals.length > 0) {
    return emitError(
      "invalid",
      `Unexpected positional argument "${parsed.positionals[0]}". Pass --dir <path> to specify a plugin directory.`,
      'Run "pol plugin build --help" for usage.',
      jsonMode,
      io,
      2,
    );
  }

  try {
    const result = await buildPluginProject({
      ...(parsed.values.dir !== undefined ? { dir: parsed.values.dir } : {}),
      ...(parsed.values.entry !== undefined ? { entry: parsed.values.entry } : {}),
      ...(parsed.values.out !== undefined ? { outFile: parsed.values.out } : {}),
      minify: parsed.values["no-minify"] !== true,
      cwd: io.cwd?.() ?? process.cwd(),
    });
    if (jsonMode) {
      io.stdout(JSON.stringify(result));
    } else {
      io.stdout(
        formatHumanData({
          outFile: result.outFile,
          bytes: result.bytes,
          sha256: result.sha256,
          bundler: result.bundler,
        }),
      );
    }
    return 0;
  } catch (err) {
    return emitError(
      "invalid",
      err instanceof Error ? err.message : String(err),
      'Verify manifest.json and entry source, then retry "pol plugin build".',
      jsonMode,
      io,
      1,
    );
  }
}

async function runCheckCli(rest: readonly string[], io: PluginCliIo): Promise<number> {
  const jsonHint = rest.includes("--json");
  if (rest.includes("--help") || rest.includes("-h")) {
    io.stdout(PLUGIN_SUB_USAGE.check);
    return 0;
  }
  let parsed: { values: { dir?: string; json?: boolean }; positionals: string[] };
  try {
    parsed = parseArgs({
      args: [...rest],
      options: {
        dir: { type: "string" },
        json: { type: "boolean" },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (err) {
    return emitError(
      "invalid",
      err instanceof Error ? err.message : String(err),
      'Run "pol plugin check --help" for usage.',
      jsonHint,
      io,
      2,
    );
  }

  const jsonMode = parsed.values.json === true;
  if (parsed.positionals.length > 1) {
    return emitError(
      "invalid",
      `Unexpected positional argument "${parsed.positionals[1]}".`,
      'Run "pol plugin check --help" for usage.',
      jsonMode,
      io,
      2,
    );
  }
  if (parsed.values.dir !== undefined && parsed.positionals.length > 0) {
    return emitError(
      "invalid",
      "Pass either a positional <path> or --dir <path>, not both.",
      'Run "pol plugin check --help" for usage.',
      jsonMode,
      io,
      2,
    );
  }

  const target = parsed.positionals[0] ?? parsed.values.dir;
  const result = await checkPluginProject({
    ...(target !== undefined ? { target } : {}),
    cwd: io.cwd?.() ?? process.cwd(),
  });
  if (jsonMode) {
    io.stdout(JSON.stringify(result));
  } else {
    io.stdout(formatCheckHuman(result));
  }
  return result.ok ? 0 : 1;
}

/** Runs the `pol plugin` developer CLI subcommands (`init`, `build`, `check`). */
export async function runPluginCli(argv: readonly string[], io: PluginCliIo = DEFAULT_IO): Promise<number> {
  const sub = argv[0];
  if (!sub) {
    io.stderr(PLUGIN_USAGE);
    return 2;
  }
  if (sub === "--help" || sub === "-h") {
    const target = argv[1];
    if (target && isPluginSubcommand(target)) {
      io.stdout(PLUGIN_SUB_USAGE[target]);
      return 0;
    }
    io.stdout(PLUGIN_USAGE);
    return 0;
  }
  if (!isPluginSubcommand(sub)) {
    const jsonMode = argv.includes("--json");
    return emitError(
      "invalid",
      `Unknown plugin subcommand "${sub}".`,
      'Run "pol plugin --help" to list init, build, and check.',
      jsonMode,
      io,
      2,
    );
  }
  const rest = argv.slice(1);
  if (sub === "init") return runInitCli(rest, io);
  if (sub === "build") return runBuildCli(rest, io);
  return runCheckCli(rest, io);
}

export interface PluginCommandDefaults {
  readonly cwd?: () => string;
}

function parseOffsetCursor(cursor: string | undefined, maxLen: number): number {
  const trimmed = cursor?.trim() ?? "";
  if (trimmed === "") return 0;
  const m = /^(?:offset:)?(\d+)$/.exec(trimmed);
  if (m?.[1] !== undefined) {
    return Math.min(maxLen, Number.parseInt(m[1], 10));
  }
  return maxLen;
}

export function createPluginCommands(defaults: PluginCommandDefaults = {}): CommandMap {
  return defineCommands({
    init: {
      doc: "Scaffold a zero-comment Pol workshop plugin project with manifest.json, src/index.ts, and README.md.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(64), "Workshop plugin short identifier"),
        dir: s.optional(s.doc(s.string(4096), "Target project directory (defaults to ./<id>)")),
        force: s.optional(s.doc(s.boolean(), "Overwrite existing files in non-empty target directory")),
      }),
      ret: s.object({
        id: s.string(64),
        dir: s.string(4096),
        files: s.array(s.string(256), 64),
      }),
      errs: {
        invalid: "Plugin identifier is invalid, reserved, or target directory is non-empty without force.",
      },
      async run(args) {
        try {
          const result = initPluginProject({
            id: args.id,
            ...(args.dir !== undefined ? { dir: args.dir } : {}),
            force: args.force === true,
            cwd: defaults.cwd?.() ?? process.cwd(),
          });
          return {
            ok: true,
            data: {
              id: result.id,
              dir: result.dir,
              files: result.files,
            },
          };
        } catch (err) {
          return {
            ok: false,
            error: {
              code: "invalid",
              retryable: false,
              messageKey: err instanceof Error ? err.message : String(err),
              nextStep: "Pass a valid non-reserved plugin id and an empty target directory (or force: true).",
            },
          };
        }
      },
    },
    build: {
      doc: "Bundle a workshop plugin entry into a single-file Pol Worker bundle.",
      effect: "write",
      args: s.object({
        dir: s.optional(s.doc(s.string(4096), "Plugin project directory")),
        entry: s.optional(s.doc(s.string(4096), "Entry TypeScript or JavaScript path")),
        outFile: s.optional(s.doc(s.string(4096), "Output bundle path relative to project directory")),
        out: s.optional(s.doc(s.string(4096), "Alias for output bundle path")),
        minify: s.optional(s.doc(s.boolean(), "Minify output bundle (defaults to true)")),
      }),
      ret: s.object({
        dir: s.string(4096),
        entry: s.string(4096),
        outFile: s.string(4096),
        bytes: s.int(),
        sha256: s.string(128),
        bundler: s.oneOf("rolldown", "builtin"),
      }),
      errs: {
        invalid: "Plugin directory, manifest.json, or entry file is missing or failed to bundle.",
      },
      async run(args) {
        try {
          const outFile = args.outFile ?? args.out;
          const result = await buildPluginProject({
            ...(args.dir !== undefined ? { dir: args.dir } : {}),
            ...(args.entry !== undefined ? { entry: args.entry } : {}),
            ...(outFile !== undefined ? { outFile } : {}),
            minify: args.minify ?? true,
            cwd: defaults.cwd?.() ?? process.cwd(),
          });
          return {
            ok: true,
            data: {
              dir: result.dir,
              entry: result.entry,
              outFile: result.outFile,
              bytes: result.bytes,
              sha256: result.sha256,
              bundler: result.bundler,
            },
          };
        } catch (err) {
          return {
            ok: false,
            error: {
              code: "invalid",
              retryable: false,
              messageKey: err instanceof Error ? err.message : String(err),
              nextStep: "Verify manifest.json and entry source file, then retry plugin.build.",
            },
          };
        }
      },
    },
    check: {
      doc: "Validate manifest.json, static security rules, and headless Worker sandbox execution for a plugin.",
      effect: "read",
      args: s.object({
        dir: s.optional(s.doc(s.string(4096), "Plugin project directory or manifest/bundle file path")),
        target: s.optional(s.doc(s.string(4096), "Alias for target plugin directory or file path")),
        limit: s.optional(s.doc(s.int(), "Maximum number of checks, errors, and commands to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        ok: s.boolean(),
        dir: s.string(4096),
        manifest: s.optional(s.string(4096)),
        bundle: s.optional(s.string(4096)),
        plugin: s.optional(s.string(128)),
        version: s.optional(s.string(128)),
        checks: s.array(
          s.object({
            name: s.string(128),
            ok: s.boolean(),
            detail: s.string(4096),
          }),
          256,
        ),
        errors: s.array(s.string(4096), 256),
        commands: s.array(
          s.object({
            name: s.string(128),
            effect: s.oneOf("read", "draft", "write"),
            doc: s.string(4096),
            confirm: s.optional(s.boolean()),
          }),
          256,
        ),
        nextCursor: s.optional(s.string(256)),
      }),
      errs: {
        invalid: "Conflicting target/dir paths or invalid arguments.",
      },
      async run(args) {
        if (args.dir !== undefined && args.target !== undefined && args.dir !== args.target) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "target",
              retryable: false,
              messageKey: "Pass either dir or target, not conflicting paths.",
              nextStep: "Pass a single plugin directory path via dir.",
            },
          };
        }
        const resolvedTarget = args.target ?? args.dir;
        const result = await checkPluginProject({
          ...(resolvedTarget !== undefined ? { target: resolvedTarget } : {}),
          cwd: defaults.cwd?.() ?? process.cwd(),
        });
        const hasPagination = args.limit !== undefined || (args.cursor !== undefined && args.cursor.trim() !== "");
        if (!hasPagination) {
          return { ok: true, data: result };
        }
        const maxLen = Math.max(result.checks.length, result.errors.length, result.commands.length);
        const startIndex = parseOffsetCursor(args.cursor, maxLen);
        const cap = args.limit !== undefined ? Math.max(1, Math.trunc(args.limit)) : undefined;
        const end = cap !== undefined ? startIndex + cap : undefined;
        const checks = result.checks.slice(startIndex, end);
        const errors = result.errors.slice(startIndex, end);
        const commands = result.commands.slice(startIndex, end);
        const hasMore =
          cap !== undefined &&
          (startIndex + cap < result.checks.length || startIndex + cap < result.errors.length || startIndex + cap < result.commands.length);
        return {
          ok: true,
          data: {
            ...result,
            checks,
            errors,
            commands,
            ...(hasMore ? { nextCursor: String(startIndex + cap) } : {}),
          },
        };
      },
    },
  });
}
