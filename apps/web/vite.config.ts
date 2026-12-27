import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { constants, gzip } from "node:zlib";
import { WEB_PLATFORM_ABI } from "@pol/contract/market";
import { defineConfig, type Plugin } from "vite";
import { hantPacksPlugin } from "../../scripts/hant-words.ts";
import { readShippedApp } from "../../scripts/shipped-catalog.ts";
import { stamp, treeOf } from "../../scripts/version.ts";
import bootWords from "./boot-words.json" with { type: "json" };
import web from "./package.json" with { type: "json" };
import { releaseGraph } from "./release-assets.ts";
import { buildUpload, uploadDev } from "./upload-build.ts";

const host = process.env.POL_HOST ?? "http://127.0.0.1:4100";
const relay = process.env.POL_RELAY ?? "http://127.0.0.1:3340";

const COMPRESSED = /\.(?:js|mjs|css|json|webmanifest|svg|wasm)$/;

const graph = releaseGraph();

function precacheList(): Plugin {
  let out = "";
  let healthFiles: string[] = [];
  let releaseAssets: Awaited<ReturnType<typeof graph.collect>> | undefined;
  return {
    name: "pol-precache",
    transformIndexHtml(html) {
      return html.replace(
        '<script type="application/json" id="boot-words">{}</script>',
        () => `<script type="application/json" id="boot-words">${JSON.stringify(bootWords).replaceAll("<", "\\u003c")}</script>`,
      );
    },
    configResolved(config) {
      if (config.command === "build") out = resolve(config.root, config.build.outDir);
    },
    async writeBundle(_options, bundle) {
      releaseAssets = graph.collect(bundle);
      healthFiles = graph.health(bundle);
    },
    async closeBundle() {
      if (!releaseAssets || !existsSync(out)) return;
      const { entries, modules, external, lazy, descriptors, specifierFiles } = releaseAssets;
      const pluginEntriesDir = join(out, "plugins", "entries");
      await mkdir(pluginEntriesDir, { recursive: true });
      const sortedDescriptors = Object.values(descriptors).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const descriptor of sortedDescriptors) {
        await writeFile(join(pluginEntriesDir, `${descriptor.name}.json`), `${JSON.stringify(descriptor)}\n`);
      }
      await writeFile(
        join(out, "plugins", "index.json"),
        `${JSON.stringify({ abi: WEB_PLATFORM_ABI, plugins: sortedDescriptors, specifierFiles })}\n`,
      );
      const upload = await buildUpload(out, TARGET);
      const files: string[] = [];
      const walk = (dir: string): void => {
        for (const name of readdirSync(dir)) {
          const path = join(dir, name);
          if (statSync(path).isDirectory()) walk(path);
          else files.push(`/${relative(out, path).split(sep).join("/")}`);
        }
      };
      walk(out);
      const skipped = new Set(["/sw.js", "/precache.json", "/index.html", "/version.json", "/release-assets.json", "/plugins/index.json"]);
      const listed = files
        .filter((file) => !skipped.has(file) && !file.startsWith("/legal/") && !file.startsWith("/plugins/entries/"))
        .sort();
      const listedJson = JSON.stringify(listed);
      writeFileSync(join(out, "precache.json"), listedJson);
      const swPath = join(out, "sw.js");
      const htmlPath = join(out, "index.html");
      const digest = async (path: string) => {
        const body = await readFile(join(out, `.${path}`));
        if (body.byteLength === 0) throw new Error(`Empty release asset ${path}`);
        return { bytes: body.byteLength, integrity: `sha256-${createHash("sha256").update(body).digest("base64")}` };
      };
      const moduleFiles: Record<string, Awaited<ReturnType<typeof digest>>> = {};
      const moduleDigests: Record<string, string> = {};
      for (const path of new Set(Object.values(modules).flat())) {
        moduleFiles[path] = await digest(path);
        moduleDigests[path] = moduleFiles[path].integrity;
      }
      const assets: Record<string, string> = {};
      for (const path of listed) {
        if (
          !/^\/assets\/(?:index|boot-[\w-]+|city-(?:shell|kernel)|rolldown-runtime|sqlite3|(?:opfs-aux|record-db)\.worker)-[\w-]{8}\.(?:js|css|wasm)$/.test(
            path,
          )
        )
          continue;
        assets[path] = (moduleFiles[path] ?? (await digest(path))).integrity;
      }
      const { commit, dirty, version } = JSON.parse(await readFile(join(out, "version.json"), "utf8"));
      const release = { version, commit: dirty ? "" : commit };
      const page = await readFile(htmlPath, "utf8");
      const marker = '<script type="application/json" id="boot-assets">{}</script>';
      if (!page.includes(marker)) throw new Error("Missing boot asset manifest");
      const stamp = createHash("sha256").update(JSON.stringify(assets)).update(page).digest("hex").slice(0, 16);
      await writeFile(
        join(out, "release-assets.json"),
        JSON.stringify({ release, rev: stamp, entries, modules, external, lazy, files: moduleFiles }),
      );
      await writeFile(
        htmlPath,
        page.replace(
          marker,
          () =>
            `<script type="application/json" id="boot-assets">${JSON.stringify({ build: commit, release: stamp, files: assets })}</script>`,
        ),
      );
      await writeFile(join(out, "event-upload.html"), upload(await readFile(htmlPath, "utf8")));
      const readerStyle = await readFile(join(import.meta.dirname, "../../packages/garden/src/client/article-reader.css"), "utf8");
      const readerScript = stripTypeScriptTypes(
        await readFile(join(import.meta.dirname, "../../packages/garden/src/client/article-reader.ts"), "utf8"),
      );
      await writeFile(
        join(out, "article.html"),
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>Archive</title><style>${readerStyle}</style></head><body><main id="reader"></main><script type="module">${readerScript}</script></body></html>`,
      );
      if (existsSync(swPath)) {
        const rawSw = await readFile(swPath, "utf8");
        const health: Record<string, string> = {};
        for (const path of healthFiles) if (!assets[path]) health[path] = (await digest(path)).integrity;
        const fields = {
          RELEASE: stamp,
          BOOT_ASSETS: assets,
          MODULE_ASSETS: moduleDigests,
          MODULES: modules,
          LAZY: lazy,
          HEALTH_ASSETS: health,
        };
        const header = Object.entries(fields)
          .map(([key, value]) => `self.__POL_${key}__ = ${JSON.stringify(value)};\n`)
          .join("");
        await writeFile(swPath, header + rawSw);
      }
      const squeeze = promisify(gzip);
      await Promise.all(
        listed
          .filter((file) => COMPRESSED.test(file))
          .map(async (file) => {
            const path = join(out, `.${file}`);
            const body = await readFile(path);
            const packed = await squeeze(body, { level: constants.Z_BEST_COMPRESSION });
            if (packed.length < body.length) await writeFile(`${path}.gz`, packed);
          }),
      );
    },
  };
}

function versionStamp(): Plugin {
  let tree = { commit: "", dirty: false };
  return {
    name: "pol-version",
    config() {
      tree = treeOf(import.meta.dirname);
      return {
        define: {
          __POL_VERSION__: JSON.stringify(web.version),
          __POL_COMMIT__: JSON.stringify(tree.dirty ? "" : tree.commit),
        },
      };
    },
    generateBundle(_options, _bundle, isWrite) {
      if (!isWrite) return;
      this.emitFile({
        type: "asset",
        fileName: "version.json",
        source: `${JSON.stringify({ ...stamp(tree, new Date()), version: web.version })}\n`,
      });
    },
  };
}

function inlineImportMap(): Plugin {
  const MAP = /(<script type="importmap">)([^<]*)(<\/script>)/;
  let base = "/";
  return {
    name: "pol-import-map",
    apply: "build",
    configResolved(config) {
      base = config.base;
    },
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        delete bundle["importmap.json"];
        const page = bundle["index.html"];
        if (page?.type !== "asset" || typeof page.source !== "string")
          throw new Error("the build has no index.html to hold the import map");
        const found = MAP.exec(page.source);
        if (!found) throw new Error("index.html has no import map: build.chunkImportMap wrote none");
        const { imports } = JSON.parse(found[2] ?? "") as { imports: Record<string, string> };
        const kept = Object.fromEntries(Object.entries(imports).filter(([, file]) => file.slice(base.length) in bundle));
        let html = page.source.replace(
          MAP,
          (_all, open: string, _map: string, close: string) => `${open}${JSON.stringify({ imports: kept })}${close}`,
        );
        const bootLinks = Object.keys(bundle)
          .filter((name) => /^assets\/boot-[^/]+\.(?:js|css)$/.test(name))
          .sort()
          .flatMap((name) => {
            const href = `${base}${name}`;
            if (html.includes(`href="${href}"`) || html.includes(`src="${href}"`)) return [];
            return name.endsWith(".css")
              ? [`<link rel="stylesheet" crossorigin href="${href}">`]
              : [`<link rel="modulepreload" crossorigin href="${href}">`];
          });
        if (bootLinks.length > 0) {
          html = html.replace("</head>", `    ${bootLinks.join("\n    ")}\n  </head>`);
        }
        page.source = html;
      },
    },
  };
}

function externalizeDeepFilterWasm(): Plugin {
  return {
    name: "pol-externalize-deepfilter-wasm",
    transform(code, id) {
      if (!/[\\/]@lofcz[\\/]deepfilternet-web[\\/]/.test(id)) return null;
      const stripped = code
        .replace(/new URL\(["'](?:\.\/)?df_bg\.wasm["'],\s*import\.meta\.url\)\.href/g, '""')
        .replace(/new URL\(["'](?:\.\/)?df_bg\.wasm["'],\s*import\.meta\.url\)/g, '""');
      return stripped === code ? null : { code: stripped, map: null };
    },
  };
}

const VIRTUAL_SHIPPED = "virtual:pol-shipped";
const RESOLVED_SHIPPED = "\0virtual:pol-shipped";
const MARKET_ROOT = resolve(import.meta.dirname, "..", "..", "market");

const REACHES = ["public", "self", "device"] as const;
const GROWTHS = ["state", "event"] as const;

function encodeShippedCatalog(entries: readonly Awaited<ReturnType<typeof readShippedApp>>[]): string {
  const rows = entries.map((e) => [
    e.name,
    e.title,
    e.summary,
    e.version,
    e.category,
    e.icon,
    e.color,
    e.cid,
    e.grants,
    (e.default ? 1 : 0) | (e.desk ? 2 : 0) | (e.hasTile ? 4 : 0),
    e.for,
    e.services,
    e.optional ?? [],
    e.fills ?? [],
    (e.types ?? []).map((t) => [
      t.type,
      t.word === e.title ? 0 : t.word,
      REACHES.indexOf(t.reach as (typeof REACHES)[number]),
      GROWTHS.indexOf(t.growth as (typeof GROWTHS)[number]),
      ...(t.sign ? [t.sign] : []),
    ]),
  ]);
  const json = JSON.stringify(rows);
  return `const R=["public","self","device"],G=["state","event"];
export default JSON.parse(${JSON.stringify(json)}).map(([n,t,s,v,c,i,k,d,g,f,a,sv,op,fl,ty])=>({
name:n,title:t,summary:s,version:v,category:c,icon:i,color:k,cid:d,grants:g,
default:Boolean(f&1),desk:Boolean(f&2),for:a,services:sv,
...(op.length?{optional:op}:{}),...(fl.length?{fills:fl}:{}),...(f&4?{hasTile:true}:{}),
...(ty.length?{types:ty.map(([y,w,r,gr,sg])=>({type:y,word:w||t,reach:R[r],growth:G[gr],...(sg?{sign:sg}:{})}))}:{})
}));\n`;
}

function shippedCatalog(): Plugin {
  let devCounter = 0;
  return {
    name: "pol-shipped-catalog",
    resolveId(id) {
      return id === VIRTUAL_SHIPPED ? RESOLVED_SHIPPED : null;
    },
    async load(id) {
      if (id !== RESOLVED_SHIPPED) return null;
      const dirs = readdirSync(MARKET_ROOT)
        .filter((name) => /^health(?:-|$)/.test(name))
        .sort()
        .map((name) => join(MARKET_ROOT, name));
      const entries = await Promise.all(dirs.map((dir) => readShippedApp(dir, devCounter > 0 ? String(devCounter) : undefined)));
      return encodeShippedCatalog(entries);
    },
    handleHotUpdate({ file, server }) {
      if (!file.startsWith(join(MARKET_ROOT, "health"))) return;
      devCounter += 1;
      const mod = server.moduleGraph.getModuleById(RESOLVED_SHIPPED);
      if (mod) {
        server.moduleGraph.invalidateModule(mod);
        return [mod];
      }
      return;
    },
  };
}

const L10N_DYNAMIC = /[\\/]locale[\\/]l10n[\\/](?:packs[\\/]|hans[\\/]|catalog\.json$)/;
const BOOT_RENDERER = /[\\/]packages[\\/]ui[\\/]src[\\/](?:renderer|dsh)\.ts$/;
const DSH_RENDERER = /[\\/](?:@deepseek-ai[\\/])?dsh-client-ui-renderer[\\/]/;
const RELEASE_MODULES = /[\\/](?:packages[\\/]ui[\\/]src[\\/]release\.ts$|(?:@deepseek-ai[\\/])?dsh-client-modules[\\/])/;
const CITY_KERNEL_PKG =
  /[\\/]packages[\\/](?:zu|device|pod|places|apps|names|near|bundle-device|garden)[\\/]|[\\/]packages[\\/]bundle-page[\\/]src[\\/]shell\.ts$|[\\/]packages[\\/]contract[\\/]src[\\/](?:city|pod|table)\.ts$|[\\/]packages[\\/]contract[\\/]src[\\/]svc[\\/]/;
const CITY_SHELL_PKG =
  /[\\/]packages[\\/](?:client[\\/](?:ui-city|ui-identity|ui-desk|ui-notes|ui-tree)|app-(?:hall|identity|notes|workshop))[\\/]|[\\/]packages[\\/](?:app-log|app-passport|app-push|app-services|app-vault|upgrade)[\\/]src[\\/](?!client[\\/])|[\\/]packages[\\/](?:app-log|app-passport|app-push|app-services|app-vault|upgrade)[\\/]src[\\/]client[\\/](?:index\.ts|nav\.tsx)$|[\\/]packages[\\/]client[\\/]ui-layout[\\/]src[\\/]place\.ts$|[\\/]packages[\\/]client[\\/]ui-kit[\\/]src[\\/](?:page-bar|popover)\.(?:tsx?|css)$/;
const DESK_THEMES =
  /[\\/]packages[\\/]client[\\/](?:ui-desk[\\/]src[\\/]client[\\/](?:agent|classic|now|now-feed|now-rules)\.(?:tsx?|css)|ui-widgets[\\/])/;
const UI_IDENTITY_ROUTES =
  /[\\/]packages[\\/]client[\\/]ui-identity[\\/]src[\\/]client[\\/](?:city|create|give|join|journey|key|login|receive|recover|routes|section)\.(?:tsx?|css)$/;
const BOOT_DEVICE_PKG = /[\\/]packages[\\/](?:boot|contract|views|locale|bundle-base|bundle-page)[\\/]/;
const BOOT_SHELL_PKG =
  /[\\/]packages[\\/](?:ui|client[\\/](?:ui-theme|ui-layout))[\\/]|[\\/]packages[\\/]app-kit[\\/]src[\\/](?:index|source)\.ts$|[\\/]packages[\\/]client[\\/]ui-kit[\\/]src[\\/](?:alert-dialog|button|chevron|figures|host|input|sheet|switch)\.(?:tsx?|css)$|[\\/]packages[\\/]client[\\/]ui-kit[\\/]src[\\/]kiln\.css$|[\\/]node_modules[\\/]lucide-react[\\/]/;

const TARGET = ["chrome111", "edge111", "firefox114", "safari16.4", "ios16.4"];
const VITE_INTERNAL_AT = /^\/@(?:fs|vite|id|react-refresh)(?:[/?#]|$)/;

export default defineConfig({
  root: import.meta.dirname,
  server: {
    proxy: {
      "/.well-known": { target: host, changeOrigin: false },
      "^/@(?!(?:fs|vite|id|react-refresh)(?:[/?#]|$))": {
        target: host,
        changeOrigin: false,
        bypass: (req) => (req.url && VITE_INTERNAL_AT.test(req.url) ? req.url : undefined),
        rewrite: (p) => `/.well-known/pol-garden/site/${p.slice(2)}`,
      },
      "/relay": { target: relay, ws: true, changeOrigin: false },
      "/ping": { target: relay, changeOrigin: false },
    },
  },
  plugins: [
    uploadDev(),
    hantPacksPlugin(),
    graph.platform(),
    externalizeDeepFilterWasm(),
    shippedCatalog(),
    versionStamp(),
    precacheList(),
    inlineImportMap(),
  ],
  optimizeDeps: {
    entries: ["index.html", "../../market/*/src/**/*.worker.ts", "../../packages/*/src/**/*.worker.ts"],
  },
  worker: {
    format: "es",
    plugins: () => [externalizeDeepFilterWasm(), graph.worker()],
    rolldownOptions: {
      output: {
        entryFileNames: (chunk) =>
          chunk.name === "record-db.worker" || chunk.name === "opfs-aux.worker"
            ? "assets/[name]-[hash].js"
            : "assets/ondemand/[name]-[hash].js",
        chunkFileNames: "assets/ondemand/[name]-[hash].js",
        assetFileNames: (asset) =>
          asset.names.some((name) => /^sqlite3.*\.wasm$/.test(name))
            ? "assets/[name]-[hash][extname]"
            : "assets/ondemand/[name]-[hash][extname]",
      },
    },
  },
  build: {
    target: TARGET,
    chunkImportMap: true,
    rolldownOptions: {
      output: {
        minifyInternalExports: false,
        codeSplitting: {
          minSize: 16_000,
          groups: [
            {
              name: "boot-landing",
              tags: ["$initial"],
              test: /[\\/]packages[\\/]landing[\\/]/,
              priority: 60,
              minSize: 0,
            },
            {
              name: "boot-vendor",
              tags: ["$initial"],
              test: /[\\/](?:node_modules|vendor)[\\/]/,
              priority: 50,
              minSize: 0,
            },
            {
              name: "boot-kernel",
              tags: ["$initial"],
              test: /[\\/]packages[\\/](?:zu|boot|contract|device|pod|places|apps|views|locale)[\\/]/,
              priority: 40,
              minSize: 0,
            },
            {
              name: "boot-ui",
              tags: ["$initial"],
              test: (id) => !/[\\/]apps[\\/]web[\\/]/.test(id),
              priority: 30,
              minSize: 0,
            },
            {
              name: "boot-react",
              test: (id) =>
                !DSH_RENDERER.test(id) &&
                !RELEASE_MODULES.test(id) &&
                /[\\/](?:node_modules[\\/](?:react|react-dom|scheduler|@deepseek-ai)|vendor[\\/]dsh-client-(?:store|ui-slots))[\\/]/.test(
                  id,
                ),
              priority: 28,
              minSize: 0,
            },
            {
              debugName: "workshop",
              name: (id) => {
                const entry = /[\\/]packages[\\/]bundle-device[\\/]src[\\/]workshop[\\/]([^\\/]+)[\\/]([^\\/]+)[\\/]/.exec(id);
                return entry ? `workshop-${entry[1]}-${entry[2]}` : null;
              },
              priority: 27,
              minSize: 0,
              includeDependenciesRecursively: false,
            },
            {
              name: "boot-device",
              test: (id) => !L10N_DYNAMIC.test(id) && !CITY_KERNEL_PKG.test(id) && BOOT_DEVICE_PKG.test(id),
              priority: 26,
              minSize: 0,
            },
            {
              name: "boot-shell",
              test: (id) =>
                !L10N_DYNAMIC.test(id) &&
                !BOOT_RENDERER.test(id) &&
                !RELEASE_MODULES.test(id) &&
                !DSH_RENDERER.test(id) &&
                !CITY_SHELL_PKG.test(id) &&
                BOOT_SHELL_PKG.test(id),
              priority: 24,
              minSize: 0,
            },
            {
              name: "city-kernel",
              test: (id) => id === "\0virtual:pol-platform" || RELEASE_MODULES.test(id) || CITY_KERNEL_PKG.test(id),
              priority: 20,
              minSize: 0,
            },
            {
              name: "city-shell",
              test: (id) => CITY_SHELL_PKG.test(id) && !DESK_THEMES.test(id) && !UI_IDENTITY_ROUTES.test(id),
              priority: 15,
              minSize: 0,
            },
          ],
        },
        chunkFileNames: (chunk) => {
          if (chunk.facadeModuleId?.includes("/locale/l10n/")) return "assets/l10n/[name]-[hash].js";
          if (chunk.name === "renderer" && chunk.moduleIds.some((id) => BOOT_RENDERER.test(id))) {
            return "assets/boot-renderer-[hash].js";
          }
          if (chunk.moduleIds.some((id) => DSH_RENDERER.test(id))) {
            return "assets/boot-dsh-renderer-[hash].js";
          }
          if (chunk.moduleIds.some((id) => /[\\/](?:pdfjs-dist|onnxruntime-web|pptxtojson|zxing-wasm|@mediabunny)[\\/]/.test(id))) {
            return "assets/ondemand/[name]-[hash].js";
          }
          if (
            chunk.name.startsWith("boot-") ||
            chunk.name.startsWith("city-") ||
            chunk.name.startsWith("record-db.worker") ||
            chunk.name.startsWith("opfs-aux.worker") ||
            chunk.name === "rolldown-runtime"
          ) {
            return "assets/[name]-[hash].js";
          }
          return "assets/routes/[name]-[hash].js";
        },
        assetFileNames: (asset) => {
          const loaded = asset.names.some((name) => /\.(?:wasm|m?js|bin)$/.test(name));
          if (
            loaded ||
            asset.originalFileNames.some((file) =>
              /[\\/](?:pdfjs-dist|onnxruntime-web|pptxtojson|zxing-wasm)[\\/]|[\\/]market[\\/]health[\\/]/.test(file),
            )
          ) {
            return "assets/ondemand/[name]-[hash][extname]";
          }
          const primary = asset.names[0] ?? "";
          if (primary.endsWith(".css") && !primary.startsWith("boot-") && !primary.startsWith("city-") && primary !== "index.css") {
            return "assets/routes/[name]-[hash][extname]";
          }
          return "assets/[name]-[hash][extname]";
        },
      },
    },
  },
});
