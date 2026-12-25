import { ELEMENT_NODE, parse, renderSync, walkSync } from "ultrahtml";

import { bytesToDataUrl } from "./bytes.ts";
import type { FileRef, SiteFile, StudioDraft } from "./model.ts";
import { guessMime } from "./zip-archive.ts";

function resolveRel(baseDir: string, rawRef: string): string | null {
  const ref = rawRef.trim();
  if (!ref || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)) return null;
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

export function rewriteCssUrls(css: string, baseDir: string, resolveBlob: (resolved: string) => string | undefined): string {
  return css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, q: string, target: string) => {
    const resolved = resolveRel(baseDir, target);
    const mapped = resolved ? resolveBlob(resolved) : undefined;
    return mapped ? `url(${q}${mapped}${q})` : full;
  });
}

export function rewriteSiteAssets(rawHtml: string, entryDir: string, map: (path: string) => string | undefined): string {
  const ast = parse(rawHtml);
  walkSync(ast, (node) => {
    if (node.type !== ELEMENT_NODE) return;
    const attrs = node.attributes;
    const image = node.name === "meta" && ["og:image", "twitter:image"].includes(attrs.property ?? attrs.name ?? "");
    for (const attr of image ? ["content"] : ["src", "href", "poster", "xlink:href"]) {
      const val = attrs[attr];
      if (typeof val !== "string") continue;
      const resolved = resolveRel(entryDir, val);
      if (!resolved) continue;
      if (/\.html?$/i.test(resolved) && attr === "href") continue;
      const mapped = map(resolved);
      if (mapped) attrs[attr] = mapped;
    }
    if (typeof attrs.srcset === "string" && !/data:/i.test(attrs.srcset)) {
      attrs.srcset = attrs.srcset
        .split(",")
        .map((part) => {
          const tokens = part.trim().split(/\s+/);
          const urlPart = tokens[0] ?? "";
          const resolved = resolveRel(entryDir, urlPart);
          const mapped = resolved ? map(resolved) : undefined;
          if (!mapped) return part;
          return [mapped, ...tokens.slice(1)].join(" ");
        })
        .join(", ");
    }
    if (typeof attrs.style === "string") {
      attrs.style = rewriteCssUrls(attrs.style, entryDir, map);
    }
    if (node.name === "style" && Array.isArray(node.children)) {
      for (const child of node.children) {
        if (typeof child.value === "string") {
          child.value = rewriteCssUrls(child.value, entryDir, map);
        }
      }
    }
  });

  return renderSync(ast);
}

const MAX_PREVIEW_CHARS = 50 * 1024 * 1024;
const PREVIEW_POLICY = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data:; img-src data: blob:; media-src data:; font-src data:; base-uri 'none'; form-action 'none'">`;

const PREVIEW_LINKS = `<script data-garden-preview-links>
window.addEventListener("click", (event) => {
  if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const link = event.target?.closest?.("a[href]");
  const href = link?.getAttribute("href")?.trim();
  if (!href?.startsWith("#") || link.hasAttribute("download")) return;
  event.preventDefault();
  let id = href.slice(1);
  try { id = decodeURIComponent(id); } catch {}
  const target = document.getElementById(id) || Array.from(document.getElementsByName(id)).find(el => el.localName === "a");
  if (target) {
    target.scrollIntoView();
    target.focus?.({ preventScroll: true });
  } else if (!id || id.toLowerCase() === "top") {
    window.scrollTo(0, 0);
  }
});
</script>`;

export function previewDocument(home: string, assets: readonly SiteFile[]): string {
  const files = new Map(assets.map((file) => [file.path, file]));
  const cache = new Map<string, string>();
  let remaining = MAX_PREVIEW_CHARS - home.length;
  const url = (path: string): string | undefined => {
    const file = files.get(path);
    if (!file) return undefined;
    let data = cache.get(path);
    if (data === undefined) {
      cache.set(path, "");
      const mime = guessMime(path);
      const bytes = mime.startsWith("text/css")
        ? new TextEncoder().encode(rewriteCssUrls(new TextDecoder().decode(file.bytes), path.slice(0, path.lastIndexOf("/") + 1), url))
        : file.bytes;
      if (bytes.byteLength * 4 > remaining * 3) throw new Error("Can’t read this file.");
      data = bytesToDataUrl(bytes, mime);
      cache.set(path, data);
    }
    remaining -= data.length;
    if (remaining < 0) throw new Error("Can’t read this file.");
    return data;
  };
  const doc = rewriteSiteAssets(home, "/", url);
  return `<!doctype html>${PREVIEW_POLICY}${PREVIEW_LINKS}${doc.replace(/^\s*<!doctype html>/i, "")}`;
}

export function studioDependencies(studio: StudioDraft): Record<string, FileRef> {
  const keep: Record<string, FileRef> = {};
  const use = (path: string) => {
    const ref = studio.mediaFiles[path];
    if (ref) keep[path] = ref;
    return undefined;
  };
  if (studio.profile.avatarPath) use(studio.profile.avatarPath);
  for (const article of studio.articles) rewriteSiteAssets(article.html, "/", use);
  rewriteSiteAssets(studio.postTemplate, "/", use);
  return keep;
}

export async function publicStudioMedia(
  studio: StudioDraft,
  pages: readonly { readonly entryDir: string; readonly html: string }[],
  read?: (cid: string) => Promise<Uint8Array | undefined>,
): Promise<Record<string, FileRef>> {
  const selected = new Set<string>();
  const include = (path: string) => {
    if (Object.hasOwn(studio.mediaFiles, path)) selected.add(path);
    return undefined;
  };
  if (studio.profile.avatarPath && Object.hasOwn(studio.mediaFiles, studio.profile.avatarPath)) {
    selected.add(studio.profile.avatarPath);
  }
  for (const page of pages) {
    rewriteSiteAssets(page.html, page.entryDir, include);
  }
  for (const article of studio.articles) {
    if (!article.enabled || article.workId) continue;
    rewriteSiteAssets(article.html, "/", include);
  }
  const keep: Record<string, FileRef> = {};
  for (const path of selected) {
    const ref = studio.mediaFiles[path];
    if (!ref) continue;
    keep[path] = ref;
    if (ref.mime.startsWith("text/css") && read) {
      const bytes = await read(ref.hash).catch(() => undefined);
      if (bytes) {
        rewriteCssUrls(new TextDecoder().decode(bytes), path.slice(0, path.lastIndexOf("/") + 1), include);
      }
    }
  }
  return keep;
}

export async function linkedFiles(
  pages: readonly { readonly path: string; readonly html: string }[],
  media: Readonly<Record<string, FileRef>>,
  read: (cid: string) => Promise<Uint8Array | undefined>,
): Promise<readonly SiteFile[]> {
  const selected = new Set<string>();
  const include = (path: string) => {
    if (media[path]) selected.add(path);
    return undefined;
  };
  const list: SiteFile[] = [];
  for (const { path, html } of pages) {
    rewriteSiteAssets(html, "/", include);
    list.push({ path, bytes: new TextEncoder().encode(html), type: "text/html" });
  }
  for (const path of selected) {
    const ref = media[path];
    if (!ref) continue;
    const bytes = await read(ref.hash);
    if (!bytes) throw new Error("Can’t read this file.");
    list.push({ path, type: ref.mime, bytes });
    if (ref.mime.startsWith("text/css")) {
      rewriteCssUrls(new TextDecoder().decode(bytes), path.slice(0, path.lastIndexOf("/") + 1), include);
    }
  }
  return list;
}
