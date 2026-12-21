import { createHash } from "node:crypto";
import { globSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { build, Rolldown, type TsdownPlugin } from "tsdown";
import { clientConfig } from "../../vendor/dsh-build/index.mjs";

const market = resolve(import.meta.dirname, "../../market");

function browserFiles(out: string, workers: string[], requests: Set<string>, shared: (id: string) => boolean): TsdownPlugin {
  return {
    name: "pol-browser-files",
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

export async function buildPlugins(
  outDir: string,
  names: readonly string[] = globSync("*/package.json", { cwd: market, exclude: ["health*/**", "dist/**", "node_modules/**"] })
    .map(dirname)
    .sort(),
) {
  const entries: Record<string, string> = {};
  const modules: Record<string, string[]> = {};
  const external: Record<string, string[]> = {};
  const lazy: string[] = [];
  for (const name of names) {
    if (!/^[a-z0-9-]+$/.test(name) || /^health(?:-|$)/.test(name)) throw new Error(`Invalid market app ${name}`);
    const cwd = join(market, name);
    const manifest = JSON.parse(await readFile(join(cwd, "package.json"), "utf8"));
    for (const [id, key] of [
      [`@pol-market/${name}`, "."],
      [`@pol-view/${name}`, "./client"],
    ] as const) {
      const preset = clientConfig({ ...manifest, name: id }, cwd, manifest.exports[key], true);
      const shared = (spec: string) => (spec.startsWith("@pol/") && !spec.endsWith(".css")) || preset.deps.neverBundle(spec);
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
        plugins: [browserFiles(outDir, workers, requests, shared), ...preset.plugins],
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
        const files = [...bundle.chunks].sort((a, b) => (a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0));
        const hash = createHash("sha256");
        for (const file of files) {
          const content = file.type === "chunk" ? file.code : file.source;
          hash.update(JSON.stringify([file.fileName, Buffer.byteLength(content)])).update(content);
        }
        const base = `/assets/plugins/${hash.digest("hex").slice(0, 24)}/${id}`;
        const entry = `${base}/client.js`;
        if (!files.some((file) => file.fileName === "client.js")) throw new Error(`Missing factory for ${id}`);
        const paths = [entry];
        for (const item of files) {
          const file = item.fileName;
          const url = `${base}/${file}`;
          const path = join(outDir, url);
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, item.type === "chunk" ? item.code : item.source);
          if (url !== entry) paths.push(url);
          if (basename(file).startsWith("client.") && file !== "client.js") lazy.push(url);
        }
        entries[id] = entry;
        modules[id] = [...paths, ...workers];
        external[id] = [...requests].sort();
        lazy.push(...workers);
      } finally {
        await bundle[Symbol.asyncDispose]();
      }
    }
  }
  return { entries, modules, external, lazy };
}
