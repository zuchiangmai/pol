import { unzipSync, zipSync } from "fflate";
import { ELEMENT_NODE, parse, renderSync, walkSync } from "ultrahtml";
import type { SiteFile } from "../../model.ts";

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
  avif: "image/avif",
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

/** Infers the content MIME type from a file path extension or falls back to `fallback`. */
export function guessMime(path: string, fallback = ""): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext && Object.hasOwn(MIME_MAP, ext)) return MIME_MAP[ext] as string;
  return fallback || "application/octet-stream";
}

/** Unpacks a ZIP archive into normalized `SiteFile` entries via `fflate`, stripping `__MACOSX`, hidden files, and a single common root folder. */
export async function readZip(bytes: Uint8Array): Promise<SiteFile[]> {
  if (bytes.byteLength < 22) throw new Error("Can’t read this ZIP file.");
  let unpacked: Record<string, Uint8Array>;
  try {
    unpacked = unzipSync(bytes);
  } catch {
    throw new Error("Can’t read this ZIP file.");
  }
  const raw: { name: string; bytes: Uint8Array }[] = [];
  for (const [rawName, data] of Object.entries(unpacked)) {
    const normalized = rawName.replace(/\\/g, "/");
    if (normalized.endsWith("/")) continue;
    const parts = normalized.split("/").filter(Boolean);
    if (parts.length === 0 || parts[0] === "__MACOSX" || parts.some((p) => p.startsWith(".") || p === "..")) continue;
    raw.push({ name: parts.join("/"), bytes: data });
  }
  const roots = new Set(raw.map((r) => (r.name.includes("/") ? r.name.split("/")[0] : "")));
  const stripRoot = roots.size === 1 && ![...roots][0]?.includes(".") && raw.every((r) => r.name.includes("/"));
  return raw.map((r) => {
    const rel = stripRoot ? r.name.slice(r.name.indexOf("/") + 1) : r.name;
    const path = `/${rel}`;
    return { path, bytes: r.bytes, type: guessMime(path) };
  });
}

/** Packs normalized `SiteFile` entries into a standard downloadable `.zip` archive via `fflate`. */
export function writeZip(files: readonly SiteFile[]): Uint8Array {
  const input: Record<string, Uint8Array> = {};
  for (const f of files) {
    const key = f.path.replace(/^\/+/, "");
    if (key) input[key] = f.bytes;
  }
  return zipSync(input, { level: 6 });
}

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

function rewriteCssUrls(css: string, baseDir: string, resolveBlob: (resolved: string) => string | undefined): string {
  return css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, q: string, target: string) => {
    const resolved = resolveRel(baseDir, target);
    const mapped = resolved ? resolveBlob(resolved) : undefined;
    return mapped ? `url(${q}${mapped}${q})` : full;
  });
}

/** Assembles a self-contained HTML preview document from `SiteFile` entries using `ultrahtml` AST rewriting and temporary Blob URLs. */
export function buildStaticPreview(list: readonly SiteFile[], entryPath = "/index.html"): { readonly document: string; close(): void } {
  const byPath = new Map<string, SiteFile>();
  for (const f of list) byPath.set(f.path, f);
  const entry = byPath.get(entryPath) ?? byPath.get("/index.html");
  if (!entry) throw new Error("The top folder needs an index.html file.");

  const entryDir = entry.path.slice(0, entry.path.lastIndexOf("/") + 1) || "/";
  const urls = new Map<string, string>();
  const allocated: string[] = [];

  const blobForPath = (resolved: string): string | undefined => {
    const file = byPath.get(resolved);
    if (!file) return undefined;
    const existing = urls.get(resolved);
    if (existing) return existing;
    let body: BlobPart = file.bytes as BlobPart;
    if (/^text\/css/i.test(file.type) || /\.css$/i.test(resolved)) {
      const dir = resolved.slice(0, resolved.lastIndexOf("/") + 1) || "/";
      body = rewriteCssUrls(new TextDecoder().decode(file.bytes), dir, blobForPath);
    }
    const url = URL.createObjectURL(new Blob([body], { type: guessMime(resolved, file.type) }));
    urls.set(resolved, url);
    allocated.push(url);
    return url;
  };

  const rawHtml = new TextDecoder().decode(entry.bytes);
  const ast = parse(rawHtml);
  walkSync(ast, (node) => {
    if (node.type !== ELEMENT_NODE) return;
    const attrs = node.attributes;
    for (const attr of ["src", "href", "poster"]) {
      const val = attrs[attr];
      if (typeof val !== "string") continue;
      const resolved = resolveRel(entryDir, val);
      if (!resolved) continue;
      const found = byPath.get(resolved);
      if (!found) continue;
      if (/\.html?$/i.test(found.path) && attr === "href") continue;
      const mapped = blobForPath(resolved);
      if (mapped) attrs[attr] = mapped;
    }
    if (typeof attrs.srcset === "string") {
      attrs.srcset = attrs.srcset
        .split(",")
        .map((part) => {
          const tokens = part.trim().split(/\s+/);
          const urlPart = tokens[0] ?? "";
          const resolved = resolveRel(entryDir, urlPart);
          const mapped = resolved ? blobForPath(resolved) : undefined;
          if (!mapped) return part;
          return [mapped, ...tokens.slice(1)].join(" ");
        })
        .join(", ");
    }
    if (typeof attrs.style === "string") {
      attrs.style = rewriteCssUrls(attrs.style, entryDir, blobForPath);
    }
    if (node.name === "style" && Array.isArray(node.children)) {
      for (const child of node.children) {
        if (typeof child.value === "string") {
          child.value = rewriteCssUrls(child.value, entryDir, blobForPath);
        }
      }
    }
  });

  return {
    document: renderSync(ast),
    close() {
      for (const u of allocated) URL.revokeObjectURL(u);
      allocated.length = 0;
    },
  };
}
