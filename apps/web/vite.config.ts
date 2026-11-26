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
  // Workers are modules, as in V0.2: ONNX Runtime loads a module at run time inside 健康's OCR worker.
  worker: { format: "es" },
  // The language packs and the catalogue of source words go under assets/l10n/: the service worker keeps those
  // only once a device has asked for them (public/sw.js).
  build: {
    target: TARGET,
    rollupOptions: {
      output: {
        chunkFileNames: (chunk) =>
          chunk.facadeModuleId?.includes("/locale/l10n/") ? "assets/l10n/[name]-[hash].js" : "assets/[name]-[hash].js",
      },
    },
  },
});
