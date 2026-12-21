import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin, Rolldown } from "vite";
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

const PLATFORM = "virtual:pol-platform";
const ADAPTER = "virtual:pol-adapter/";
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
            if (!path || !Object.hasOwn(integrity, path)) return next();
            res.setHeader("Content-Type", "text/javascript");
            res.end(await readFile(join(out, path)));
          });
        },
        resolveId(id) {
          return id === PLATFORM || id.startsWith(ADAPTER) ? `\0${id}` : null;
        },
        load(key) {
          if (key === `\0${PLATFORM}`) {
            const loaders = Object.keys(plugins.entries).map((id) => `${JSON.stringify(id)}:()=>import(${JSON.stringify(ADAPTER + id)})`);
            return [
              'export {deviceShell,workshopPageModules} from "@pol/bundle-device/shell";',
              'export {pageShell} from "@pol/bundle-page/shell";',
              `export const entries=${JSON.stringify(plugins.entries)};`,
              `export const integrity=${JSON.stringify(integrity)};`,
              `export const platform={${loaders.join(",")}};`,
            ].join("\n");
          }
          if (!key.startsWith(`\0${ADAPTER}`)) return null;
          const imports = plugins.external[key.slice(ADAPTER.length + 1)];
          if (!imports) throw new Error(`Missing platform imports for ${key}`);
          return (
            imports.map((spec, i) => `import * as m${i} from ${JSON.stringify(spec)};`).join("\n") +
            "\nexport default {" +
            imports.map((spec, i) => `${JSON.stringify(spec)}:m${i}`).join(",") +
            "};"
          );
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
    collect(bundle: Rolldown.OutputBundle) {
      const graph = new Map<string, string[]>();
      const facades = new Map<string, string>();
      for (const file of Object.values(bundle)) {
        graph.set(file.fileName, [...dependencies(file), ...(workers.get(file.fileName) ?? [])]);
        if (file.type === "chunk" && file.facadeModuleId) facades.set(file.facadeModuleId, file.fileName);
      }
      for (const [id, paths] of Object.entries(plugins.modules)) {
        const platform = facades.get(`\0${ADAPTER}${id}`);
        if (!platform) throw new Error(`Missing platform entry for ${id}`);
        plugins.modules[id] = [...new Set([...paths, ...moduleFiles(graph, id, platform)])];
      }
      return plugins;
    },
  };
}
