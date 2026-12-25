import { createHash } from "node:crypto";
import { globSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { constants, gzip } from "node:zlib";
import { type PluginDescriptor, type PluginFileIntegrity, parsePluginDescriptor, WEB_PLATFORM_ABI } from "@pol/contract/market";
import { build, Rolldown, type TsdownPlugin } from "tsdown";
import { readShippedApp } from "../../scripts/shipped-catalog.ts";
import { clientConfig } from "../../vendor/dsh-build/index.mjs";
import { WEB_PLATFORM_SPECIFIERS } from "./platform-abi.ts";

const DEFAULT_MARKET = resolve(import.meta.dirname, "../../market");
const COMPRESSIBLE = /\.(?:js|mjs|css|json|webmanifest|svg|wasm)$/;
const squeeze = promisify(gzip);

interface BuiltTarget {
  readonly id: string;
  readonly files: readonly { readonly fileName: string; readonly content: string | Uint8Array }[];
  readonly requests: readonly string[];
  readonly workers: readonly string[];
}

interface SinglePluginArtifacts {
  readonly descriptor: PluginDescriptor;
  readonly modules: Readonly<Record<string, readonly string[]>>;
}

function browserFiles(
  pluginId: string,
  out: string,
  workers: string[],
  requests: Set<string>,
  shared: (id: string) => boolean,
): TsdownPlugin {
  return {
    name: "pol-browser-files",
    resolveId(spec) {
      if (spec.startsWith("@pol/") && !spec.endsWith(".css") && !WEB_PLATFORM_SPECIFIERS.has(spec)) {
        throw new Error(`ABI purity violation in ${pluginId}: ${spec} is not in WEB_PLATFORM_SPECIFIERS (ABI v${WEB_PLATFORM_ABI})`);
      }
      return null;
    },
    async load(id) {
      if (!id.endsWith("?raw")) return null;
      return `export default ${JSON.stringify(await readFile(id.slice(0, -4), "utf8"))}`;
    },
    async transform(source, id) {
      const refs = source.matchAll(/new URL\(["'](\.\/[\w.-]+\.worker\.ts)["'],\s*import\.meta\.url\)/g);
      let code = source;
      for (const [ref, name] of refs) {
        if (!name) continue;
        const input = resolve(dirname(id), name);
        const { output } = await Rolldown.build({
          input,
          platform: "browser",
          output: { format: "es", codeSplitting: false, minify: true, entryFileNames: "assets/plugins/[name]-[hash].js", dir: out },
        });
        const url = `/${output[0].fileName}`;
        workers.push(url);
        code = code.replace(ref, JSON.stringify(url));
      }
      return code === source ? null : code;
    },
    generateBundle(_, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        for (const dep of chunk.imports) {
          if (dep in bundle) continue;
          if (!shared(dep)) throw new Error(`Unresolved browser dependency ${dep} in ${chunk.fileName}`);
          requests.add(dep);
        }
        for (const id of chunk.moduleIds) {
          for (const dep of this.getModuleInfo(id)?.dynamicallyImportedIds ?? []) if (shared(dep)) requests.add(dep);
        }
      }
    },
  };
}

function sha256Integrity(body: Uint8Array): PluginFileIntegrity {
  return {
    bytes: body.byteLength,
    integrity: `sha256-${createHash("sha256").update(body).digest("base64")}`,
  };
}

async function maybeCompress(outDir: string, url: string, body: Uint8Array): Promise<void> {
  if (!COMPRESSIBLE.test(url)) return;
  const packed = await squeeze(body, { level: constants.Z_BEST_COMPRESSION });
  if (packed.byteLength < body.byteLength) {
    await writeFile(join(outDir, `${url.slice(1)}.gz`), packed);
  }
}

async function buildSinglePluginCore(
  name: string,
  outDir: string,
  options: { readonly compress?: boolean; readonly marketDir?: string } = {},
): Promise<SinglePluginArtifacts> {
  if (!/^[a-z0-9-]+$/.test(name) || /^health(?:-|$)/.test(name)) throw new Error(`Invalid market app ${name}`);
  const marketDir = options.marketDir ?? DEFAULT_MARKET;
  const cwd = join(marketDir, name);
  const manifest = JSON.parse(await readFile(join(cwd, "package.json"), "utf8")) as {
    readonly exports: Record<string, string>;
    readonly [key: string]: unknown;
  };
  const shared = (spec: string): boolean => WEB_PLATFORM_SPECIFIERS.has(spec);

  const targets: BuiltTarget[] = [];
  const pairs: readonly (readonly [string, string])[] = [
    [`@pol-market/${name}`, "."],
    ...(manifest.exports["./client"] ? ([[`@pol-view/${name}`, "./client"]] as const) : []),
  ];

  for (const [id, key] of pairs) {
    const exportPath = manifest.exports[key];
    if (!exportPath) throw new Error(`Missing export ${key} for ${id}`);
    const preset = clientConfig({ ...manifest, name: id }, cwd, exportPath, true);
    const requests = new Set<string>();
    const workers: string[] = [];
    let sequence = 0;
    const [bundle] = await build({
      ...preset,
      cwd,
      config: false,
      write: false,
      logLevel: "error",
      sourcemap: false,
      target: "es2023",
      minify: true,
      plugins: [browserFiles(id, outDir, workers, requests, shared), ...preset.plugins],
      deps: { neverBundle: shared, alwaysBundle: (spec) => !shared(spec) },
      inputOptions: { ...preset.inputOptions, platform: "browser" },
      outputOptions: {
        ...preset.outputOptions,
        dynamicImportInCjs: false,
        chunkFileNames: (chunk) => `client.${chunk.name}.${++sequence}.js`,
      },
    });
    if (!bundle) throw new Error(`Missing output for ${id}`);
    try {
      const files = [...bundle.chunks]
        .sort((a, b) => (a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0))
        .map((item) => ({
          fileName: item.fileName,
          content: item.type === "chunk" ? item.code : item.source,
        }));
      if (!files.some((file) => file.fileName === "client.js")) throw new Error(`Missing factory for ${id}`);
      targets.push({ id, files, requests: [...requests].sort(), workers: [...workers] });
    } finally {
      await bundle[Symbol.asyncDispose]();
    }
  }

  const shipped = await readShippedApp(cwd);
  const revHash = createHash("sha256").update(String(WEB_PLATFORM_ABI)).update("\0").update(shipped.cid).update("\0");
  for (const target of targets) {
    revHash.update(target.id).update("\0");
    for (const file of target.files) {
      const bytes = typeof file.content === "string" ? Buffer.from(file.content) : Buffer.from(file.content);
      revHash.update(JSON.stringify([file.fileName, bytes.byteLength])).update(bytes);
    }
    for (const workerUrl of target.workers) {
      const workerBytes = await readFile(join(outDir, workerUrl.slice(1)));
      revHash.update(JSON.stringify([workerUrl, workerBytes.byteLength])).update(workerBytes);
    }
  }
  const rev = revHash.digest("hex").slice(0, 24);

  const entries: Record<string, string> = {};
  const modules: Record<string, string[]> = {};
  const external: Record<string, readonly string[]> = {};
  const files: Record<string, PluginFileIntegrity> = {};
  const lazy: string[] = [];

  for (const target of targets) {
    const base = `/assets/plugins/${rev}/${target.id}`;
    const entry = `${base}/client.js`;
    const paths = [entry];
    for (const item of target.files) {
      const url = `${base}/${item.fileName}`;
      const path = join(outDir, url.slice(1));
      const body = typeof item.content === "string" ? Buffer.from(item.content) : Buffer.from(item.content);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, body);
      if (options.compress) await maybeCompress(outDir, url, body);
      files[url] = sha256Integrity(body);
      if (url !== entry) paths.push(url);
      if (basename(item.fileName).startsWith("client.") && item.fileName !== "client.js") lazy.push(url);
    }
    for (const workerUrl of target.workers) {
      const workerBody = await readFile(join(outDir, workerUrl.slice(1)));
      if (options.compress) await maybeCompress(outDir, workerUrl, workerBody);
      files[workerUrl] = sha256Integrity(workerBody);
      lazy.push(workerUrl);
    }
    entries[target.id] = entry;
    modules[target.id] = [...paths, ...target.workers];
    external[target.id] = target.requests;
  }

  const descriptor = parsePluginDescriptor({
    abi: WEB_PLATFORM_ABI,
    name,
    rev,
    entries,
    external,
    files,
    lazy: [...new Set(lazy)],
    shipped,
  });
  if (!descriptor) throw new Error(`Invalid PluginDescriptor generated for ${name}`);

  const descriptorPath = join(outDir, "plugins", "entries", `${name}.json`);
  await mkdir(dirname(descriptorPath), { recursive: true });
  await writeFile(descriptorPath, `${JSON.stringify(descriptor)}\n`);

  return { descriptor, modules };
}

export async function buildSinglePlugin(
  name: string,
  outDir: string,
  options?: { readonly compress?: boolean; readonly marketDir?: string },
): Promise<PluginDescriptor> {
  const { descriptor } = await buildSinglePluginCore(name, outDir, options);
  return descriptor;
}

export async function buildPlugins(
  outDir: string,
  names: readonly string[] = globSync("*/package.json", { cwd: DEFAULT_MARKET, exclude: ["health*/**", "dist/**", "node_modules/**"] })
    .map(dirname)
    .sort(),
) {
  const entries: Record<string, string> = {};
  const modules: Record<string, string[]> = {};
  const external: Record<string, string[]> = {};
  const lazy: string[] = [];
  const descriptors: Record<string, PluginDescriptor> = {};
  for (const name of names) {
    const built = await buildSinglePluginCore(name, outDir);
    descriptors[name] = built.descriptor;
    for (const [id, entry] of Object.entries(built.descriptor.entries)) entries[id] = entry;
    for (const [id, paths] of Object.entries(built.modules)) modules[id] = [...paths];
    for (const [id, specs] of Object.entries(built.descriptor.external)) external[id] = [...specs];
    lazy.push(...built.descriptor.lazy);
  }
  return { entries, modules, external, lazy, descriptors };
}
