import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { manifestOf, optionalOf, PLATFORM_SPECIFIERS } from "@pol/app-kit/platform";
import { codeCid } from "@pol/contract/market";
import { build } from "vite";

export interface Built {
  readonly name: string;
  readonly title: string;
  readonly summary: string;
  readonly version: string;
  readonly category: string;
  readonly icon: string;
  readonly color: string;
  /** Installed by default in a city that has not said otherwise (V0.2's manifest `default`; app/default `ok: false` undoes it). */
  readonly default: boolean;
  /** Whom it is for (@pol/device AUDIENCES), as written; empty for everyone. check-market holds it to the list. */
  readonly for: readonly string[];
  /** False for an app with no tile (V0.2's `desktop: false`). */
  readonly desk: boolean;
  readonly code: string;
}

const ROOT = join(import.meta.dirname, "..", "market");
const CONTRACT_SOURCE = resolve(import.meta.dirname, "..", "packages", "contract", "src", "source.ts");
const ZU_SRC = resolve(import.meta.dirname, "..", "packages", "zu", "src");
const APP_KIT_SRC = resolve(import.meta.dirname, "..", "packages", "app-kit", "src");
const PLATFORM_SET: ReadonlySet<string> = new Set(PLATFORM_SPECIFIERS);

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

/** Bundles one app's src/index.ts (its object layer, not its interface in src/client/) and wraps it as a pure dsh factory. */
export async function buildApp(dir: string): Promise<Built> {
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
  const leakedPlatform = chunk.moduleIds.find((id) => id.startsWith(ZU_SRC) || id.startsWith(APP_KIT_SRC));
  if (leakedPlatform) {
    throw new Error(`${dir}: bundled ${leakedPlatform} instead of externalizing platform module`);
  }
  const client = chunk.moduleIds.find((id) => id.startsWith(join(dir, "src", "client")));
  if (client) throw new Error(`${dir}: its object layer imports ${client}, which is its interface's`);
  const code = `(require) => {\nconst module = { exports: {} };\nlet exports = module.exports;\n${chunk.code.trimEnd()}\nreturn module.exports;\n}`;
  const { name = "", title = "", summary = "", category = "工具", icon = "a-sheet", color = "blue" } = pkg.pol;
  return {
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
}

/** Every app under market/, in the order of their folder names. */
export async function buildAll(only: readonly string[] = []): Promise<Built[]> {
  const entries = await readdir(ROOT, { withFileTypes: true });
  const dirs = entries
    .filter((e) => e.isDirectory() && e.name !== "dist" && e.name !== "node_modules" && (only.length === 0 || only.includes(e.name)))
    .map((e) => join(ROOT, e.name));
  const built: Built[] = [];
  for (const dir of dirs.sort()) built.push(await buildApp(dir));
  return built;
}

export async function readClientFills(dir: string): Promise<readonly string[]> {
  try {
    const src = await readFile(join(dir, "src", "client", "index.ts"), "utf8");
    const owners = new Set<string>();
    const named = src.matchAll(/slots\.inject\(\s*["']([a-z0-9-]+)\.[a-z0-9.-]+["']/g);
    const tabled = src.matchAll(/\[\s*["']([a-z0-9-]+)\.[a-z0-9.-]+["']\s*,\s*[A-Z][A-Za-z0-9]*\s*\]/g);
    for (const match of [...named, ...tabled]) {
      const owner = match[1];
      if (owner && owner !== "main") owners.add(owner);
    }
    return [...owners].sort();
  } catch {
    return [];
  }
}

async function readHasTile(dir: string): Promise<boolean> {
  try {
    const src = await readFile(join(dir, "src", "model.ts"), "utf8");
    return /^\s*readonly\s+tile\s*:/m.test(src);
  } catch {
    return false;
  }
}

if (import.meta.main) {
  const out = join(ROOT, "dist");
  await mkdir(out, { recursive: true });
  const served = join(ROOT, "..", "apps", "web", "public", "market");
  await rm(served, { recursive: true, force: true });
  const entries = await readdir(ROOT, { withFileTypes: true });
  const dirs = entries
    .filter((e) => e.isDirectory() && e.name !== "dist" && e.name !== "node_modules")
    .map((e) => join(ROOT, e.name))
    .sort();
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
        };
      }),
      null,
      2,
    )}\n`,
  );
  await cp(out, served, { recursive: true });
  for (const { app } of built) console.log(`${app.name} ${app.version}  ${(app.code.length / 1024).toFixed(1)} KB`);
}
