import { defineConfig } from "vite";

// In development the host runs on its own port; the page's /.well-known/ is
// passed to it, so that the page and its host share one origin, as they do
// when the host serves the page.
const host = process.env.POL_HOST ?? "http://127.0.0.1:4100";

export default defineConfig({
  root: import.meta.dirname,
  server: { proxy: { "/.well-known": { target: host, changeOrigin: false } } },
});
