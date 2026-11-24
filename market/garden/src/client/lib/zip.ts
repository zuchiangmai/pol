// Zero-dependency browser ZIP archive reader and sandboxed static-site preview builder.
// Supports STORE (method 0) and DEFLATE (method 8, via DecompressionStream("deflate-raw")).
// Used by client/index.ts to unpack uploaded .zip websites and assemble live srcdoc previews
// before or after publishing without touching any server.

import type { SiteFile } from "../../model.ts";

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

async function inflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("当前浏览器不支持解压 ZIP 文件，请先解压后选择文件夹上传");
  }
  const stream = new Blob([compressed as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

const MIME_MAP: Readonly<Record<string, string>> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  ico: "image/x-icon",
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  otf: "font/otf",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  wav: "audio/wav",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml",
  pdf: "application/pdf",
  wasm: "application/wasm",
  webmanifest: "application/manifest+json",
};

export function guessMime(path: string, fallback = ""): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext && Object.hasOwn(MIME_MAP, ext)) return MIME_MAP[ext] as string;
  return fallback || "application/octet-stream";
}

/** Unpacks a ZIP archive's files into normalized SiteFile entries, skipping hidden/macOS metadata and stripping a single common root folder. */
export async function readZip(bytes: Uint8Array): Promise<SiteFile[]> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const minPos = Math.max(0, bytes.byteLength - 65557);
  for (let i = bytes.byteLength - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("无法读取 ZIP 文件");
  const count = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const raw: { name: string; bytes: Uint8Array }[] = [];
  let pos = cdOffset;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > bytes.byteLength || view.getUint32(pos, true) !== CD_SIG) throw new Error("ZIP 文件已损坏");
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const lfhOffset = view.getUint32(pos + 42, true);
    const name = dec.decode(bytes.subarray(pos + 46, pos + 46 + nameLen)).replace(/\\/g, "/");
    pos += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    const parts = name.split("/").filter(Boolean);
    if (parts.length === 0 || parts[0] === "__MACOSX" || parts.some((p) => p.startsWith(".") || p === "..")) continue;
    if (lfhOffset + 30 > bytes.byteLength || view.getUint32(lfhOffset, true) !== LFH_SIG) throw new Error("ZIP 文件已损坏");
    const lfhNameLen = view.getUint16(lfhOffset + 26, true);
    const lfhExtraLen = view.getUint16(lfhOffset + 28, true);
    const dataStart = lfhOffset + 30 + lfhNameLen + lfhExtraLen;
    const slice = bytes.subarray(dataStart, dataStart + compSize);
    let data: Uint8Array;
    if (method === 0) data = slice.slice();
    else if (method === 8) data = await inflateRaw(slice);
    else throw new Error("不支持此 ZIP 压缩格式，请使用标准 ZIP 压缩或直接选择文件夹");
    raw.push({ name: parts.join("/"), bytes: data });
  }
  // If every file lives inside one shared top-level folder (e.g. `mysite/index.html`), strip that folder prefix.
  const roots = new Set(raw.map((r) => (r.name.includes("/") ? r.name.split("/")[0] : "")));
  const stripRoot = roots.size === 1 && ![...roots][0]?.includes(".") && raw.every((r) => r.name.includes("/"));
  return raw.map((r) => {
    const rel = stripRoot ? r.name.slice(r.name.indexOf("/") + 1) : r.name;
    const path = `/${rel}`;
    return { path, bytes: r.bytes, type: guessMime(path) };
  });
}

/** Resolves a relative asset path inside a static site to its normalized `/...` key. */
function resolveRel(baseDir: string, rawRef: string): string | null {
  const ref = rawRef.trim();
  if (!ref || /^(https?:|data:|blob:|mailto:|tel:|javascript:|#)/i.test(ref)) return null;
  const clean = ref.split(/[?#]/)[0] ?? "";
  if (!clean) return null;
  const joined = clean.startsWith("/") ? clean : `${baseDir}${clean}`;
  const out: string[] = [];
  for (const part of joined.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return `/${out.join("/")}`;
}

/** Assembles a self-contained HTML preview document from a list of SiteFiles, using temporary Blob URLs for sibling assets. */
export function buildStaticPreview(list: readonly SiteFile[]): { readonly document: string; close(): void } {
  const byPath = new Map<string, SiteFile>();
  for (const f of list) byPath.set(f.path, f);
  const index = byPath.get("/index.html");
  if (!index) throw new Error("根目录需要 index.html");

  const urls = new Map<string, string>();
  const allocated: string[] = [];
  const blobUrl = (path: string, file: SiteFile): string => {
    const existing = urls.get(path);
    if (existing) return existing;
    let body: BlobPart = file.bytes as BlobPart;
    // Inline/rewrite url(...) inside CSS files so relative images and fonts resolve in the preview.
    if (/^text\/css/i.test(file.type) || /\.css$/i.test(path)) {
      const dir = path.slice(0, path.lastIndexOf("/") + 1) || "/";
      const css = new TextDecoder().decode(file.bytes).replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, q: string, target: string) => {
        const resolved = resolveRel(dir, target);
        const found = resolved ? byPath.get(resolved) : undefined;
        return found ? `url(${q}${blobUrl(resolved as string, found)}${q})` : full;
      });
      body = css;
    }
    const url = URL.createObjectURL(new Blob([body], { type: guessMime(path, file.type) }));
    urls.set(path, url);
    allocated.push(url);
    return url;
  };

  let html = new TextDecoder().decode(index.bytes);
  // Rewrite src="..." and href="..." references to local assets in the picked site.
  html = html.replace(/\b(src|href|poster)=(['"])([^'"]+)\2/gi, (full, attr: string, q: string, target: string) => {
    const resolved = resolveRel("/", target);
    const found = resolved ? byPath.get(resolved) : undefined;
    if (!found) return full;
    if (/\.html?$/i.test(found.path) && attr.toLowerCase() === "href") return full;
    return `${attr}=${q}${blobUrl(resolved as string, found)}${q}`;
  });
  // Rewrite inline CSS url(...) in <style> blocks.
  html = html.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, q: string, target: string) => {
    const resolved = resolveRel("/", target);
    const found = resolved ? byPath.get(resolved) : undefined;
    return found ? `url(${q}${blobUrl(resolved as string, found)}${q})` : full;
  });

  return {
    document: html,
    close() {
      for (const u of allocated) URL.revokeObjectURL(u);
      allocated.length = 0;
    },
  };
}
