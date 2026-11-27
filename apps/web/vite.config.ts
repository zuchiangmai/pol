import { readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { defineConfig, type Plugin } from "vite";
import { stamp, treeOf } from "../../scripts/version.ts";

// In development the host runs on its own port; the page's /.well-known/ is
// passed to it, so that the page and its host share one origin, as they do
// when the host serves the page.
const host = process.env.POL_HOST ?? "http://127.0.0.1:4100";
// The iroh relay of 在地传输 (同网), at /relay as the deployments' nginx puts it (deploy/*/locations): a websocket.
const relay = process.env.POL_RELAY ?? "http://127.0.0.1:3340";

/**
 * Writes precache.json into the build: every file of the release, for the
 * page's service worker (public/sw.js) to keep, so that the page opens with
 * no network. The page itself is "/", which the worker keeps by that name.
 */
function precacheList(): Plugin {
  let out = "";
  return {
    name: "pol-precache",
    apply: "build",
    configResolved(config) {
      out = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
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
      writeFileSync(join(out, "precache.json"), JSON.stringify(files.filter((file) => !skipped.has(file)).sort()));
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
    buildStart() {
      tree = treeOf(import.meta.dirname);
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "version.json", source: `${JSON.stringify(stamp(tree, new Date()))}\n` });
    },
  };
}

/**
 * The oldest browsers the page is built for: syntax newer than these is rewritten, and the page's styles and scripts
 * may use what they all have. It is the list Vite 8 takes when none is given, written here so that a new Vite cannot
 * move it. A browser older than this is told so when the page does not start (index.html, the start's guard, which
 * tells by color-mix(): Chrome 111, Firefox 113, Safari 16.2).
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
  plugins: [versionStamp(), precacheList()],
  // Workers are modules, as in V0.2: ONNX Runtime loads a module at run time inside 健康's OCR worker. The record store's
  // worker and its SQLite are the device's own (packages/device record-db.worker.ts) and kept when the service worker
  // is installed; every other worker and what it loads (健康's OCR and database, 播客's noise filter, ONNX Runtime) is
  // an app's, under assets/ondemand/, kept once a device uses it.
  worker: {
    format: "es",
    rolldownOptions: {
      output: {
        entryFileNames: (chunk) => (chunk.name === "record-db.worker" ? "assets/[name]-[hash].js" : "assets/ondemand/[name]-[hash].js"),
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
    rolldownOptions: {
      output: {
        codeSplitting: {
          minSize: 16_000,
          groups: [
            {
              name: "boot-landing",
              tags: ["$initial"],
              test: /[\\/]packages[\\/]landing[\\/]/,
              priority: 40,
              minSize: 0,
            },
            {
              name: "boot-vendor",
              tags: ["$initial"],
              test: /[\\/](?:node_modules|vendor)[\\/]/,
              priority: 30,
              minSize: 0,
            },
            {
              name: "boot-kernel",
              tags: ["$initial"],
              test: /[\\/]packages[\\/](?:zu|boot|contract|device|pod|places|apps|views|locale)[\\/]/,
              priority: 20,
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
              priority: 10,
              minSize: 0,
            },
          ],
        },
        chunkFileNames: (chunk) => {
          if (chunk.facadeModuleId?.includes("/locale/l10n/")) return "assets/l10n/[name]-[hash].js";
          if (chunk.moduleIds.some((id) => /[\\/](?:pdfjs-dist|onnxruntime-web|pptxtojson|jsqr)[\\/]/.test(id))) {
            return "assets/ondemand/[name]-[hash].js";
          }
          if (chunk.name.startsWith("boot-") || chunk.name.startsWith("record-db.worker") || chunk.name === "rolldown-runtime") {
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
          if (primary.endsWith(".css") && !primary.startsWith("boot-") && primary !== "index.css") {
            return "assets/routes/[name]-[hash][extname]";
          }
          return "assets/[name]-[hash][extname]";
        },
      },
    },
  },
});
