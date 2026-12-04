import { expect, test } from "vitest";
import { buildStaticPreview, readZip, writeZip } from "../src/client/lib/zip.ts";

test("readZip and writeZip roundtrip deflate archives, strip __MACOSX/hidden files, and rewrite multiline HTML/CSS assets via ultrahtml", async () => {
  const enc = new TextEncoder();
  const archive = writeZip([
    {
      path: "/mysite/index.html",
      bytes: enc.encode('<!doctype html><link\n  rel="stylesheet"\n  href="style.css"><img srcset="pic.png 1x, pic.png 2x"><h1>Hello</h1>'),
      type: "text/html; charset=utf-8",
    },
    { path: "/mysite/style.css", bytes: enc.encode("h1 { background: url('pic.png'); color: red; }"), type: "text/css; charset=utf-8" },
    { path: "/mysite/pic.png", bytes: new Uint8Array([137, 80, 78, 71]), type: "image/png" },
    { path: "/__MACOSX/mysite/._index.html", bytes: enc.encode("macjunk"), type: "application/octet-stream" },
    { path: "/mysite/.DS_Store", bytes: enc.encode("hidden"), type: "application/octet-stream" },
  ]);
  const files = await readZip(archive);
  expect(files.map((f) => f.path)).toEqual(["/index.html", "/style.css", "/pic.png"]);
  expect(files[0]?.type).toBe("text/html; charset=utf-8");
  expect(files[1]?.type).toBe("text/css; charset=utf-8");

  const preview = buildStaticPreview(files);
  expect(preview.document).toContain("<h1>Hello</h1>");
  expect(preview.document).toContain('href="blob:');
  expect(preview.document).toContain('srcset="blob:');
  preview.close();
});

test("readZip rejects non-ZIP bytes clearly", async () => {
  await expect(readZip(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow("Can’t read this ZIP file.");
});
