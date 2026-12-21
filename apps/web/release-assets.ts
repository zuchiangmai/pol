import { marketModuleId, pageModules } from "@pol/bundle-page/modules";
import type { Plugin, Rolldown } from "vite";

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

export function releaseGraph() {
  const workers = new Map<string, string[]>();
  return {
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
    async collect(bundle: Rolldown.OutputBundle, resolve: (name: string) => Promise<string | undefined>) {
      const graph = new Map<string, string[]>();
      const facades = new Map<string, string>();
      for (const file of Object.values(bundle)) {
        graph.set(file.fileName, [...dependencies(file), ...(workers.get(file.fileName) ?? [])]);
        if (file.type === "chunk" && file.facadeModuleId) facades.set(file.facadeModuleId, file.fileName);
      }
      const entries: Record<string, string> = {};
      const modules: Record<string, [string, ...string[]]> = {};
      const roots = new Set<string>();
      for (const name of Object.keys(pageModules).sort()) {
        const id = marketModuleId(name);
        if (!id) continue;
        const source = await resolve(name);
        const entry = source && facades.get(source);
        if (!entry) throw new Error(`No emitted entry for ${name}`);
        if (entries[id] || roots.has(entry)) throw new Error(`Duplicate release entry for ${id}: ${entry}`);
        roots.add(entry);
        const paths = moduleFiles(graph, id, entry);
        entries[id] = paths[0];
        modules[id] = paths;
      }
      return { entries, modules };
    },
  };
}
