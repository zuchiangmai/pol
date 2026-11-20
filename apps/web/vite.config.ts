import { readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { defineConfig, type Plugin } from "vite";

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
      const skipped = new Set(["/sw.js", "/precache.json", "/index.html"]);
      writeFileSync(join(out, "precache.json"), JSON.stringify(files.filter((file) => !skipped.has(file)).sort()));
    },
  };
}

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
  plugins: [precacheList()],
  // Workers are modules, as in V0.2: ONNX Runtime loads a module at run time inside 健康's OCR worker.
  worker: { format: "es" },
  // The language packs and the catalogue of source words go under assets/l10n/: the service worker keeps those
  // only once a device has asked for them (public/sw.js).
  build: {
    rollupOptions: {
      output: {
        chunkFileNames: (chunk) =>
          chunk.facadeModuleId?.includes("/locale/l10n/") ? "assets/l10n/[name]-[hash].js" : "assets/[name]-[hash].js",
      },
    },
  },
});
