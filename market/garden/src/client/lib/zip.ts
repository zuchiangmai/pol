import { ELEMENT_NODE, parse, renderSync, walkSync } from "ultrahtml";
import type { SiteFile } from "../../model.ts";
import { guessMime, readZip, writeZip } from "../../zip-archive.ts";

export { guessMime, readZip, writeZip };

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
