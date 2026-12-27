import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WEB_PLATFORM_ABI } from "@pol/contract/market";
import type { Plugin, Rolldown } from "vite";
import { WEB_PLATFORM_RUNTIME_SPECIFIERS } from "./platform-abi.ts";
import { buildPlugins } from "./plugin-build.ts";

type Graph = ReadonlyMap<string, readonly string[]>;

export function moduleFiles(graph: Graph, id: string, entry: string): [string, ...string[]] {
  const seen = new Set([entry]);
  for (const file of seen) {
    const dependencies = graph.get(file);
    if (!dependencies) throw new Error(`${id} needs missing file ${file}`);
    for (const dependency of dependencies) seen.add(dependency);
  }
  seen.delete(entry);
  return [`/${entry}`, ...[...seen].sort().map((file) => `/${file}`)];
}

function dependencies(file: Rolldown.OutputChunk | Rolldown.OutputAsset): string[] {
  return [
    ...(file.type === "chunk" ? file.imports : []),
    ...(file.viteMetadata?.importedCss ?? []),
    ...(file.viteMetadata?.importedAssets ?? []),
  ];
}

const HEALTH_ENTRY = /[\\/]market[\\/]health[\\/]src[\\/]client[\\/]index\.ts$/;
const HEALTH_MODULE = /[\\/]market[\\/]health[\\/]/;
const HEALTH_ON_DEMAND = /\.(?:bcmap|ttf|pfb)$|\/(?:pdf|ort|ocr|openjpeg|jbig2|qcms|loinc|zxing)[\w.-]*$/i;

const PLATFORM = "virtual:pol-platform";
const SPEC = "virtual:pol-spec/";

export function releaseGraph() {
  let out: string;
  let build = false;
  let plugins: Awaited<ReturnType<typeof buildPlugins>>;
  const integrity: Record<string, string> = {};

  const workers = new Map<string, string[]>();
  return {
    platform(): Plugin {
      return {
        name: "pol-platform",
        configResolved(config) {
          build = config.command === "build";
        },
        async buildStart() {
          out = await mkdtemp(join(tmpdir(), "pol-release-"));
          plugins = await buildPlugins(out);
          for (const path of new Set(Object.values(plugins.modules).flat())) {
            const source = await readFile(join(out, path));
            integrity[path] = `sha256-${createHash("sha256").update(source).digest("base64")}`;
            if (build) this.emitFile({ type: "asset", fileName: path.slice(1), source });
          }
        },
        async closeBundle() {
          if (out) await rm(out, { recursive: true, force: true });
        },
        configureServer(server) {
          server.middlewares.use(async (req, res, next) => {
            const path = req.url?.split("?")[0];
            if (!path) return next();
            if (path === "/plugins/index.json") {
              const sorted = Object.values(plugins.descriptors).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
              res.setHeader("Content-Type", "application/json; charset=utf-8");
              res.setHeader("Cache-Control", "no-cache");
              res.end(JSON.stringify({ abi: WEB_PLATFORM_ABI, plugins: sorted }));
              return;
            }
            const entryMatch = /^\/plugins\/entries\/([a-z][a-z0-9-]{0,31})\.json$/.exec(path);
            if (entryMatch?.[1] && Object.hasOwn(plugins.descriptors, entryMatch[1])) {
              res.setHeader("Content-Type", "application/json; charset=utf-8");
              res.setHeader("Cache-Control", "no-cache");
              res.end(JSON.stringify(plugins.descriptors[entryMatch[1]]));
              return;
            }
            if (!Object.hasOwn(integrity, path)) return next();
            res.setHeader("Content-Type", "text/javascript");
            res.end(await readFile(join(out, path)));
          });
        },
        resolveId(id) {
          return id === PLATFORM || id.startsWith(SPEC) ? `\0${id}` : null;
        },
        load(key) {
          if (key === `\0${PLATFORM}`) {
            const loaders = WEB_PLATFORM_RUNTIME_SPECIFIERS.map(
              (spec) => `${JSON.stringify(spec)}:()=>import(${JSON.stringify(SPEC + spec)}).then((m)=>m.default)`,
            );
            return [
              'export {deviceShell,workshopPageModules} from "@pol/bundle-device/shell";',
              'export {pageShell} from "@pol/bundle-page/shell";',
              `export const specifiers={${loaders.join(",")}};`,
            ].join("\n");
          }
          if (!key.startsWith(`\0${SPEC}`)) return null;
          const spec = key.slice(SPEC.length + 1);
          return `import * as m from ${JSON.stringify(spec)};\nexport default m;\n`;
        },
        handleHotUpdate({ file, server }) {
          if (file.includes("/market/") && !file.includes("/market/dist/") && !file.includes("/market/health")) {
            void server.restart();
            return [];
          }
        },
      };
    },
    worker(): Plugin {
      return {
        name: "pol-worker-assets",
        generateBundle: {
          order: "post",
          handler(_options, bundle) {
            for (const file of Object.values(bundle)) workers.set(file.fileName, dependencies(file));
          },
        },
      };
    },
    health(bundle: Rolldown.OutputBundle): string[] {
      const files = Object.values(bundle);
      const byName = new Map(files.map((file) => [file.fileName, file]));
      const seen = new Set<string>();
      const add = (name: string, needed = true): void => {
        if (seen.has(name) || (!needed && HEALTH_ON_DEMAND.test(name))) return;
        seen.add(name);
        const file = byName.get(name);
        const imports = file?.type === "chunk" ? file.imports : [];
        for (const one of imports) add(one);
        const later = file?.type === "chunk" && file.moduleIds.some((id) => HEALTH_MODULE.test(id)) ? file.dynamicImports : [];
        for (const one of [...(file ? dependencies(file) : []), ...later, ...(workers.get(name) ?? [])]) add(one, false);
      };
      for (const file of files) {
        if (file.type === "chunk" && file.moduleIds.some((id) => HEALTH_ENTRY.test(id))) add(file.fileName);
        if (/^assets\/l10n\/(?:zh|en)-/.test(file.fileName)) add(file.fileName);
      }
      return [...seen].map((name) => `/${name}`).sort();
    },
    collect(bundle: Rolldown.OutputBundle) {
      const graph = new Map<string, string[]>();
      const facades = new Map<string, string>();
      for (const file of Object.values(bundle)) {
        graph.set(file.fileName, [...dependencies(file), ...(workers.get(file.fileName) ?? [])]);
        if (file.type === "chunk" && file.facadeModuleId) facades.set(file.facadeModuleId, file.fileName);
      }
      const specifierFiles: Record<string, string[]> = {};
      for (const spec of WEB_PLATFORM_RUNTIME_SPECIFIERS) {
        const facade = facades.get(`\0${SPEC}${spec}`);
        if (!facade) throw new Error(`Missing platform specifier entry for ${spec}`);
        specifierFiles[spec] = moduleFiles(graph, spec, facade);
      }
      for (const [id, paths] of Object.entries(plugins.modules)) {
        const extra = (plugins.external[id] ?? []).flatMap((spec) => {
          const files = specifierFiles[spec];
          if (!files) throw new Error(`Missing platform files for specifier ${spec} required by ${id}`);
          return files;
        });
        plugins.modules[id] = [...new Set([...paths, ...extra])];
      }
      return { ...plugins, specifierFiles };
    },
  };
}
