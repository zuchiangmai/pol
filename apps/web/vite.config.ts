import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { constants, gzip } from "node:zlib";
import { defineConfig, type Plugin } from "vite";
import { readShippedCatalog } from "../../scripts/shipped-catalog.ts";
import { stamp, treeOf } from "../../scripts/version.ts";

// In development the host runs on its own port; the page's /.well-known/ is
// passed to it, so that the page and its host share one origin, as they do
// when the host serves the page.
const host = process.env.POL_HOST ?? "http://127.0.0.1:4100";
// The iroh relay of 在地传输 (同网), at /relay as the deployments' nginx puts it (deploy/*/locations): a websocket.
const relay = process.env.POL_RELAY ?? "http://127.0.0.1:3340";

/** What nginx compresses (deploy/*: gzip_types), by the file's extension. */
const COMPRESSED = /\.(?:js|mjs|css|json|webmanifest|svg|wasm)$/;

/**
 * Writes precache.json into the build: every file of the release, for the
 * page's service worker (public/sw.js) to keep, so that the page opens with
 * no network. The page itself is "/", which the worker keeps by that name.
 *
 * Then each of those files that nginx would compress is written beside it compressed as well (<file>.gz, gzip at its
 * best), for nginx to send as it is (gzip_static) in place of compressing the file again for every request: 播客's
 * noise model is 34 MB, and nginx's own gzip, at its first level, sends a release's scripts some 16% larger. The page
 * itself, the worker and the two lists stay with nginx's gzip: the host fills the page's head, and the lists are
 * written here, last.
 */
function precacheList(): Plugin {
  let out = "";
  return {
    name: "pol-precache",
    apply: "build",
    configResolved(config) {
      out = resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      // A build that failed before writing has no folder: its own error is the one to see.
      if (!existsSync(out)) return;
      const files: string[] = [];
      const walk = (dir: string): void => {
        for (const name of readdirSync(dir)) {
          const path = join(dir, name);
          if (statSync(path).isDirectory()) walk(path);
          else files.push(`/${relative(out, path).split(sep).join("/")}`);
        }
      };
      walk(out);
      // /version.json says which release answers now: it is asked of the network each time, never kept.
      const skipped = new Set(["/sw.js", "/precache.json", "/index.html", "/version.json"]);
      const listed = files.filter((file) => !skipped.has(file)).sort();
      const listedJson = JSON.stringify(listed);
      writeFileSync(join(out, "precache.json"), listedJson);
      const swPath = join(out, "sw.js");
      const htmlPath = join(out, "index.html");
      if (existsSync(swPath)) {
        const releaseHash = createHash("sha256")
          .update(listedJson)
          .update("\n")
          .update(existsSync(htmlPath) ? await readFile(htmlPath) : "")
          .digest("hex")
          .slice(0, 16);
        const rawSw = await readFile(swPath, "utf8");
        await writeFile(swPath, `self.__POL_RELEASE__ = "${releaseHash}";\n${rawSw}`);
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

/**
 * Writes version.json into the build: the commit the page is built from, the
 * time, and whether the tree had uncommitted changes (scripts/version.ts).
 * A build outside a git checkout stops here, before anything is built.
 */
function versionStamp(): Plugin {
  let tree = { commit: "", dirty: false };
  return {
    name: "pol-version",
    apply: "build",
    config() {
      tree = treeOf(import.meta.dirname);
      return {
        define: {
          __POL_COMMIT__: JSON.stringify(tree.dirty ? "" : tree.commit),
        },
      };
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "version.json", source: `${JSON.stringify(stamp(tree, new Date()))}\n` });
    },
  };
}

/**
 * Chunks import one another, and name the files to fetch ahead of a dynamic import, by keys that stay the same from
 * release to release; the import map Vite writes at the top of the page (build.chunkImportMap below) turns each key
 * into the hashed file. Without it a chunk's name hashed the names of the chunks it imports, and a change to one module
 * of the start renamed nearly every route chunk (93 of 127 for one changed string), which every device then fetched
 * again. The map is in the page itself: the copy Vite also writes beside it (importmap.json) is left out of the build,
 * and so are the map's lines for the chunks that held only styles, which Vite drops after it has written the map into
 * the page (their styles keep their own lines).
 */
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

const VIRTUAL_SHIPPED = "virtual:pol-shipped";
const RESOLVED_SHIPPED = "\0virtual:pol-shipped";
const MARKET_ROOT = resolve(import.meta.dirname, "..", "..", "market");

const REACHES = ["public", "self", "device"] as const;
const GROWTHS = ["state", "event"] as const;

function encodeShippedCatalog(entries: Awaited<ReturnType<typeof readShippedCatalog>>): string {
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

/**
 * Generates `virtual:pol-shipped` directly from `market/*` sources at build and dev time so the browser boots with an
 * in-memory built-in app catalogue and zero `/market/` HTTP requests.
 */
function shippedCatalog(): Plugin {
  let devCounter = 0;
  return {
    name: "pol-shipped-catalog",
    resolveId(id) {
      return id === VIRTUAL_SHIPPED ? RESOLVED_SHIPPED : null;
    },
    async load(id) {
      if (id !== RESOLVED_SHIPPED) return null;
      const entries = await readShippedCatalog(MARKET_ROOT, devCounter > 0 ? String(devCounter) : undefined);
      return encodeShippedCatalog(entries);
    },
    handleHotUpdate({ file, server }) {
      if (!file.startsWith(MARKET_ROOT) || file.startsWith(join(MARKET_ROOT, "dist"))) return;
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

const L10N_DYNAMIC = /[\\/]locale[\\/]l10n[\\/](?:packs[\\/]|catalog\.json$)/;
const BOOT_RENDERER = /[\\/]packages[\\/]ui[\\/]src[\\/](?:renderer|dsh)\.ts$/;
const DSH_RENDERER = /[\\/]@deepseek-ai[\\/]dsh-client-ui-renderer[\\/]/;
const CITY_KERNEL_PKG =
  /[\\/]packages[\\/](?:zu|device|pod|places|apps|names|near|bundle-device)[\\/]|[\\/]packages[\\/]bundle-page[\\/]src[\\/]modules\.ts$|[\\/]packages[\\/]contract[\\/]src[\\/](?:city|pod|table)\.ts$|[\\/]packages[\\/]contract[\\/]src[\\/]svc[\\/]|[\\/]packages[\\/]app-kit[\\/]src[\\/]kinds[\\/]/;
const CITY_SHELL_PKG =
  /[\\/]packages[\\/](?:client[\\/](?:ui-city|ui-identity|ui-desk|ui-notes|ui-tree)|app-(?:hall|workshop)|garden)[\\/]|[\\/]packages[\\/](?:app-log|app-passport|app-push|app-services|app-vault|upgrade)[\\/]src[\\/](?!client[\\/])|[\\/]packages[\\/](?:app-log|app-passport|app-push|app-services|app-vault|upgrade)[\\/]src[\\/]client[\\/](?:index\.ts|nav\.tsx)$|[\\/]packages[\\/]client[\\/]ui-layout[\\/]src[\\/]place\.ts$|[\\/]packages[\\/]client[\\/]ui-kit[\\/]src[\\/](?:page-bar|popover)\.(?:tsx?|css)$/;
const BOOT_DEVICE_PKG = /[\\/]packages[\\/](?:boot|contract|views|locale|bundle-base|bundle-page)[\\/]/;
const BOOT_SHELL_PKG =
  /[\\/]packages[\\/](?:ui|client[\\/](?:ui-theme|ui-layout))[\\/]|[\\/]packages[\\/]app-kit[\\/]src[\\/](?:index|source)\.ts$|[\\/]packages[\\/]client[\\/]ui-kit[\\/]src[\\/](?:alert-dialog|button|chevron|figures|host|input|sheet|switch)\.(?:tsx?|css)$|[\\/]packages[\\/]client[\\/]ui-kit[\\/]src[\\/]kiln\.css$|[\\/]node_modules[\\/]lucide-react[\\/]/;

/**
 * The oldest browsers the page is built for: syntax newer than these is rewritten, and the page's styles and scripts
 * may use what they all have. It is the list Vite 8 takes when none is given, written here so that a new Vite cannot
 * move it. A browser older than this is told so when the page does not start (index.html, the start's guard, which
 * tells by color-mix(): Chrome 111, Firefox 113, Safari 16.2; and by import maps: Safari 16.4).
 */
const TARGET = ["chrome111", "edge111", "firefox114", "safari16.4", "ios16.4"];

export default defineConfig({
  root: import.meta.dirname,
  server: {
    proxy: {
      "/.well-known": { target: host, changeOrigin: false },
      "/relay": { target: relay, ws: true, changeOrigin: false },
      // iroh in the browser times its way to the relay with /ping.
      "/ping": { target: relay, changeOrigin: false },
    },
  },
  plugins: [shippedCatalog(), versionStamp(), precacheList(), inlineImportMap()],
  // Workers are modules, as in V0.2: ONNX Runtime loads a module at run time inside 健康's OCR worker. The record store's
  // worker and its SQLite are the device's own (packages/device record-db.worker.ts) and kept when the service worker
  // is installed; every other worker and what it loads (健康's OCR and database, 播客's noise filter, ONNX Runtime) is
  // an app's, under assets/ondemand/, kept once a device uses it.
  worker: {
    format: "es",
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
  // The language packs go under assets/l10n/ and heavy viewers/CMaps under assets/ondemand/ (kept by sw.js only once
  // asked for); initial boot modules are grouped into cohesive boot-* chunks while non-entry route chunks go under
  // assets/routes/ for post-boot idle progressive caching.
  build: {
    target: TARGET,
    // Keys in place of hashed names between chunks (inlineImportMap above). The browsers of TARGET all have import maps
    // and import.meta.resolve, which Vite's preload helper resolves those keys with.
    chunkImportMap: true,
    rolldownOptions: {
      output: {
        // A chunk's exports keep their own names, not letters handed out in order: a new export of one chunk would
        // otherwise rename what every importer imports, and change each of those chunks.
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
              // The page's own modules (index.html, its inline scripts, src/) stay in the entry chunk. src/main.ts
              // waits at its top level on boot(), which imports the profile's modules; a chunk that holds main.ts and
              // that those modules import back would wait on them as they wait on it, and the page never starts
              // (test/chunks.test.ts). index.html is matched too: a group takes in what its modules import.
              test: (id) => !/[\\/]apps[\\/]web[\\/]/.test(id),
              priority: 30,
              minSize: 0,
            },
            {
              name: "boot-react",
              test: (id) => !DSH_RENDERER.test(id) && /[\\/]node_modules[\\/](?:react|react-dom|scheduler|@deepseek-ai)[\\/]/.test(id),
              priority: 28,
              minSize: 0,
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
                !DSH_RENDERER.test(id) &&
                !CITY_SHELL_PKG.test(id) &&
                BOOT_SHELL_PKG.test(id),
              priority: 24,
              minSize: 0,
            },
            {
              name: "city-kernel",
              test: (id) => id === RESOLVED_SHIPPED || CITY_KERNEL_PKG.test(id),
              priority: 20,
              minSize: 0,
            },
            {
              name: "city-shell",
              test: (id) => CITY_SHELL_PKG.test(id),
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
          // The PDF and slide readers, ONNX Runtime, QR scanning, and 播客's MP3 and AAC encoders (market/podcast media.ts).
          if (chunk.moduleIds.some((id) => /[\\/](?:pdfjs-dist|onnxruntime-web|pptxtojson|jsqr|@mediabunny)[\\/]/.test(id))) {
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
          // What the page loads by its address rather than imports (WebAssembly, a script for a worklet or a <script>,
          // a model's data) is an app's heavy part: 播客's noise model alone is 34 MB.
          const loaded = asset.names.some((name) => /\.(?:wasm|m?js|bin)$/.test(name));
          if (
            loaded ||
            asset.originalFileNames.some((file) =>
              /[\\/](?:pdfjs-dist|onnxruntime-web|pptxtojson|jsqr)[\\/]|[\\/]market[\\/]health[\\/]/.test(file),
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
