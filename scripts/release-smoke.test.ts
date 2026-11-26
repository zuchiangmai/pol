// The smoke check runs on the preview's runner from a checkout with no dependencies installed
// (scripts/preview-rollback.ts). These tests run it the same way: the script and the files it imports by
// their path, copied where no node_modules can be found, checking a site served here.

import { execFile } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { homeTitle as contractTitle } from "@pol/contract/routes";
import { afterAll, beforeAll, expect, test } from "vitest";
import { homeTitle } from "./release-smoke.ts";

const ROOT = resolve(import.meta.dirname, "..");
const SCRIPT = join(ROOT, "scripts", "release-smoke.ts");

/** The files a script imports by their path, and theirs, from the script on. */
function closure(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen;
  seen.add(file);
  const text = readFileSync(file, "utf8");
  for (const m of text.matchAll(/(?:from\s+|import\s*\(\s*)"(\.{1,2}\/[^"]+)"/g)) {
    const spec = m[1];
    if (spec !== undefined) closure(resolve(dirname(file), spec), seen);
  }
  return seen;
}

/** The packages a file imports, by name: what a checkout without dependencies cannot load. */
function packages(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const names = [...text.matchAll(/(?:from\s+|import\s*\(\s*)"([^".][^"]*)"/g)].map((m) => m[1] ?? "");
  return [...new Set(names.filter((n) => !n.startsWith("node:")))];
}

test("the home page's title the smoke check expects is the one the contract makes", () => {
  for (const [name, tagline] of [
    ["测试城邦", undefined],
    ["测试城邦", ""],
    ["测试城邦", "  "],
    ["测试城邦", "a & b"],
    ["ZuChiangMai", " A popup city "],
  ] as const) {
    expect(homeTitle(name, tagline)).toBe(contractTitle(name, tagline));
  }
});

test("the smoke check imports no package but @pol/zu, which only the steps that sign or read records load", () => {
  for (const file of closure(SCRIPT)) {
    const names = packages(file);
    expect({ file: relative(ROOT, file), names }).toEqual({ file: relative(ROOT, file), names: names.filter((n) => n === "@pol/zu") });
  }
});

// A 16x16 PNG as far as the icon check reads it: the signature and the IHDR chunk's width and height.
const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 16, 0, 0, 0, 16, 8, 6, 0, 0, 0,
]);
const CARD = { name: "测试城邦", tagline: "a & b", listed: true };

const escaped = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const page = (title: string, canonical: boolean): string =>
  `<!doctype html><html><head><title>${escaped(title)}</title><meta property="og:type" content="website">` +
  `${canonical ? '<link rel="canonical" href="/">' : ""}` +
  '<link rel="icon" href="/.well-known/pol-head/logo?v=l1" type="image/png"></head><body><script src="/a.js"></script></body></html>';

let server: Server;
let origin = "";
let copy = "";

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = req.url ?? "/";
    const send = (status: number, type: string, body: string | Uint8Array, extra: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": type, ...extra });
      res.end(body);
    };
    if (path === "/.well-known/pol-city") return send(200, "application/json", JSON.stringify(CARD));
    if (path === "/") return send(200, "text/html", page(contractTitle(CARD.name, CARD.tagline), true));
    if (path === "/@smoke-check") return send(200, "text/html", page(CARD.name, false));
    if (path === "/.well-known/pol-head/logo") return send(200, "image/png", PNG, { etag: '"l1"' });
    if (path === "/robots.txt") return send(200, "text/plain", "User-agent: *\nAllow: /\n");
    if (path === "/sitemap.xml") return send(200, "application/xml", "<urlset><url><loc>/</loc></url></urlset>");
    return send(404, "text/plain", "");
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // The checkout as the runner has it: these files, a package.json, and no node_modules anywhere above.
  copy = mkdtempSync(join(tmpdir(), "pol-smoke-"));
  for (const file of closure(SCRIPT)) {
    const to = join(copy, relative(ROOT, file));
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(file, to);
  }
  writeFileSync(join(copy, "package.json"), '{ "type": "module" }\n');
});

afterAll(() => {
  server.close();
  rmSync(copy, { recursive: true, force: true });
});

test("the head check runs from a checkout with no dependencies installed", async () => {
  const run = await new Promise<{ code: number; out: string }>((done) => {
    execFile(process.execPath, [join(copy, "scripts", "release-smoke.ts"), "head", origin], { cwd: copy }, (err, stdout, stderr) =>
      done({ code: err ? Number(err.code ?? 1) : 0, out: `${stdout}${stderr}` }),
    );
  });
  expect(run.out).toContain(`with the tagline "a & b" on the home page, indexed; the icon is the city's logo (image/png)`);
  expect(run.code).toBe(0);
}, 30_000);
