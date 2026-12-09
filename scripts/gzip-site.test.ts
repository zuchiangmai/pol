import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { expect, test } from "vitest";
import { gzipSite } from "./gzip-site.ts";

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pol-gzip-site-"));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("gzipSite hardlinks previous .gz when uncompressed file shares the exact same inode", async () => {
  await withTempDir(async (dir) => {
    const prev = join(dir, "prev");
    const next = join(dir, "next");
    mkdirSync(join(prev, "assets"), { recursive: true });
    mkdirSync(join(next, "assets"), { recursive: true });

    const body = "export const chunk = " + JSON.stringify("repeat-".repeat(200)) + ";\n";
    const prevJs = join(prev, "assets/chunk-aaa11111.js");
    const prevGz = `${prevJs}.gz`;
    writeFileSync(prevJs, body);
    writeFileSync(prevGz, gzipSync(Buffer.from(body)));

    const nextJs = join(next, "assets/chunk-aaa11111.js");
    linkSync(prevJs, nextJs);

    const result = await gzipSite(next, prev);
    expect(result).toEqual({ linked: 1, compressed: 0, skipped: 0 });

    const nextGz = `${nextJs}.gz`;
    expect(existsSync(nextGz)).toBe(true);
    expect(statSync(nextGz).ino).toBe(statSync(prevGz).ino);
    expect(statSync(nextGz).dev).toBe(statSync(prevGz).dev);
  });
});

test("gzipSite freshly compresses changed files even when previous .gz exists at the same path", async () => {
  await withTempDir(async (dir) => {
    const prev = join(dir, "prev");
    const next = join(dir, "next");
    mkdirSync(prev, { recursive: true });
    mkdirSync(next, { recursive: true });

    const oldBody = "const version = " + JSON.stringify("old-".repeat(200)) + ";\n";
    const newBody = "const version = " + JSON.stringify("new-".repeat(200)) + ";\n";
    writeFileSync(join(prev, "sw.js"), oldBody);
    writeFileSync(join(prev, "sw.js.gz"), gzipSync(Buffer.from(oldBody)));
    writeFileSync(join(next, "sw.js"), newBody);

    const result = await gzipSite(next, prev);
    expect(result).toEqual({ linked: 0, compressed: 1, skipped: 0 });

    const nextGz = join(next, "sw.js.gz");
    expect(existsSync(nextGz)).toBe(true);
    expect(statSync(nextGz).ino).not.toBe(statSync(join(prev, "sw.js.gz")).ino);
    expect(gunzipSync(readFileSync(nextGz)).toString("utf8")).toBe(newBody);
  });
});

test("gzipSite skips incompressible extensions and omits .gz when compressed output is not smaller", async () => {
  await withTempDir(async (dir) => {
    const site = join(dir, "site");
    mkdirSync(join(site, "assets"), { recursive: true });

    writeFileSync(join(site, "index.html"), "<html>".repeat(100));
    writeFileSync(join(site, "logo.png"), Buffer.alloc(1024, 0));
    writeFileSync(join(site, "font.woff2"), Buffer.alloc(1024, 0));
    writeFileSync(join(site, "tiny.json"), "{}\n");
    writeFileSync(join(site, "manifest.webmanifest"), JSON.stringify({ name: "ZuChiangMai ".repeat(30) }));
    writeFileSync(join(site, "assets/icon.svg"), `<svg>${"<path d='M0 0'/>".repeat(30)}</svg>`);
    writeFileSync(join(site, "assets/mod.wasm"), Buffer.alloc(2048, 0x61));

    const result = await gzipSite(site, join(dir, "missing-prev"));
    expect(result).toEqual({ linked: 0, compressed: 3, skipped: 1 });

    expect(existsSync(join(site, "index.html.gz"))).toBe(false);
    expect(existsSync(join(site, "logo.png.gz"))).toBe(false);
    expect(existsSync(join(site, "font.woff2.gz"))).toBe(false);
    expect(existsSync(join(site, "tiny.json.gz"))).toBe(false);
    expect(existsSync(join(site, "manifest.webmanifest.gz"))).toBe(true);
    expect(existsSync(join(site, "assets/icon.svg.gz"))).toBe(true);
    expect(existsSync(join(site, "assets/mod.wasm.gz"))).toBe(true);
  });
});

test("gzipSite preserves pre-existing .gz files without overwriting them", async () => {
  await withTempDir(async (dir) => {
    const site = join(dir, "site");
    mkdirSync(site, { recursive: true });

    const body = "body { color: black; }\n".repeat(40);
    const sentinel = Buffer.from("existing-gz");
    writeFileSync(join(site, "app.css"), body);
    writeFileSync(join(site, "app.css.gz"), sentinel);

    const result = await gzipSite(site);
    expect(result).toEqual({ linked: 0, compressed: 0, skipped: 1 });
    expect(readFileSync(join(site, "app.css.gz"))).toEqual(sentinel);
  });
});
