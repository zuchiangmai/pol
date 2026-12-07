import { unzipSync, zipSync } from "fflate";
import type { SiteFile } from "./model.ts";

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
  md: "text/markdown; charset=utf-8",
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

export function writeZip(files: readonly SiteFile[]): Uint8Array {
  const input: Record<string, Uint8Array> = {};
  for (const f of files) {
    const key = f.path.replace(/^\/+/, "");
    if (key) input[key] = f.bytes;
  }
  return zipSync(input, { level: 6 });
}
