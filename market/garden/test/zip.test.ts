// Unit tests for the zero-dependency browser ZIP unpacker and static HTML preview bundler.

import { expect, test } from "vitest";
import { buildStaticPreview, readZip } from "../src/client/lib/zip.ts";

/** Builds a minimal valid uncompressed (STORE) ZIP archive in memory. */
function makeZip(entries: readonly { readonly name: string; readonly content: string }[]): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBytes = enc.encode(e.name);
    const dataBytes = enc.encode(e.content);

    const lfh = new Uint8Array(30 + nameBytes.length + dataBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true); // STORE
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);
    lfh.set(dataBytes, 30 + nameBytes.length);
    localParts.push(lfh);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true); // STORE
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += lfh.length;
  }

  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of [...localParts, ...cdParts, eocd]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

test("readZip unpacks files, strips a single common root folder, and ignores __MACOSX and hidden files", async () => {
  const archive = makeZip([
    { name: "mysite/index.html", content: '<!doctype html><link rel="stylesheet" href="style.css"><h1>Hello</h1>' },
    { name: "mysite/style.css", content: "h1 { color: red; }" },
    { name: "__MACOSX/mysite/._index.html", content: "macjunk" },
    { name: "mysite/.DS_Store", content: "hidden" },
  ]);
  const files = await readZip(archive);
  expect(files.map((f) => f.path)).toEqual(["/index.html", "/style.css"]);
  expect(files[0]?.type).toBe("text/html; charset=utf-8");
  expect(files[1]?.type).toBe("text/css; charset=utf-8");

  const preview = buildStaticPreview(files);
  expect(preview.document).toContain("<h1>Hello</h1>");
  expect(preview.document).toContain('href="blob:');
  preview.close();
});

test("readZip rejects non-ZIP bytes clearly", async () => {
  await expect(readZip(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow("无法读取 ZIP 文件");
});
