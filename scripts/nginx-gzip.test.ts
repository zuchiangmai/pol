import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const CONFIGS = ["deploy/polis.exe.xyz/nginx.conf", "deploy/polis2.exe.xyz/nginx.conf", "deploy/zuchiangmai.com/locations.inc"];

const typesOf = (path: string): string[] => {
  const line = /^\s*gzip_types\s+([^;]+);/m.exec(readFileSync(join(ROOT, path), "utf8"))?.[1] ?? "";
  return line.split(/\s+/).filter(Boolean).sort();
};

test("every machine gzips the same types, WebAssembly among them", () => {
  const [first, ...rest] = CONFIGS.map(typesOf);
  expect(first).toContain("application/wasm");
  expect(first).toContain("application/javascript");
  expect(first).toContain("text/javascript");
  for (const types of rest) expect(types).toEqual(first);
});

test("every machine sends a release's precompressed files as they are, and says the answer varies by encoding", () => {
  for (const path of CONFIGS) {
    const text = readFileSync(join(ROOT, path), "utf8");
    expect(text, path).toMatch(/^\s*gzip_static on;/m);
    expect(text, path).toMatch(/^\s*gzip_vary on;/m);
  }
});

test("every machine sends anti-framing headers on the @page_as_built static fallback", () => {
  for (const path of CONFIGS) {
    const text = readFileSync(join(ROOT, path), "utf8");
    const start = text.indexOf("location @page_as_built {");
    expect(start, path).toBeGreaterThanOrEqual(0);
    const block = text.slice(start, text.indexOf("}", start) + 1);
    expect(block, path).toContain('add_header Cache-Control "no-cache";');
    expect(block, path).toContain("add_header Content-Security-Policy \"frame-ancestors 'none'\";");
    expect(block, path).toContain('add_header X-Frame-Options "DENY";');
  }
});

test("every machine answers /market/index.json with 200 {} when no legacy market catalog exists on disk", () => {
  for (const path of CONFIGS) {
    const text = readFileSync(join(ROOT, path), "utf8");
    const locStart = text.indexOf("location = /market/index.json {");
    expect(locStart, path).toBeGreaterThanOrEqual(0);
    const locBlock = text.slice(locStart, text.indexOf("}", locStart) + 1);
    expect(locBlock, path).toContain("try_files $uri @retired_market;");

    const fallbackMatch = /location @retired_market \{[\s\S]*?\n\s*\}/.exec(text);
    expect(fallbackMatch, path).not.toBeNull();
    const fallbackBlock = fallbackMatch?.[0] ?? "";
    expect(fallbackBlock, path).toContain("default_type application/json;");
    expect(fallbackBlock, path).toContain('return 200 "{}\\n";');
  }
});

test("city icons go to the host with their version and fall back to static artwork, never the page", () => {
  for (const path of CONFIGS) {
    const text = readFileSync(join(ROOT, path), "utf8");
    const entry = /location ~ (\S*favicon\S*) \{([\s\S]*?)\n\s*\}/.exec(text);
    expect(entry, path).not.toBeNull();
    const route = new RegExp(entry?.[1] ?? "never");
    for (const target of ["/favicon.ico", "/icon-180.png", "/icon-192.png", "/icon-512.png", "/manifest.webmanifest"])
      expect(route.test(target), target).toBe(true);
    for (const target of ["/health.webmanifest", "/health-icon-180.png", "/icon-4096.png", "/archive"])
      expect(route.test(target), target).toBe(false);
    const location = entry?.[2] ?? "";
    expect(location).toContain("rewrite ^/(.*)$ /.well-known/pol-head/$1 break;");
    expect(location).toContain(path.endsWith(".inc") ? "127.0.0.1:$pol_host_port;" : "127.0.0.1:4100;");
    expect(location).toContain("= @city_icon_as_built;");
    expect(text).toContain("try_files $city_icon_file /icon-192.png =404;");
    expect(text).toContain("rewrite ^ /icon-180.png last;");
  }
});
