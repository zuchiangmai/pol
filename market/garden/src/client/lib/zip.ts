import { siteEntryPath } from "@pol/app-kit";
import { renderSampleHome } from "../../live-template.ts";
import type { SiteFile } from "../../model.ts";
import { rewriteCssUrls, rewriteSiteAssets } from "../../site-assets.ts";
import { guessMime, readZip, writeZip } from "../../zip-archive.ts";

export { guessMime, readZip, writeZip };

export function buildStaticPreview(list: readonly SiteFile[]): { readonly document: string; close(): void } {
  const byPath = new Map<string, SiteFile>();
  for (const f of list) byPath.set(f.path, f);
  const entry = byPath.get(siteEntryPath(byPath.keys()) ?? "");
  if (!entry) throw new Error("The top folder needs an index.html file.");

  const entryDir = entry.path.slice(0, entry.path.lastIndexOf("/") + 1) || "/";
  const urls = new Map<string, string>();
  const allocated: string[] = [];

  const blobForPath = (resolved: string): string | undefined => {
    const file = byPath.get(resolved);
    if (!file) return undefined;
    const existing = urls.get(resolved);
    if (existing !== undefined) return existing;
    urls.set(resolved, "");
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

  const page = new TextDecoder().decode(entry.bytes);
  const rawHtml = entry.path === "/home.html" ? renderSampleHome(page, Date.now()) : page;
  return {
    document: rewriteSiteAssets(rawHtml, entryDir, blobForPath),
    close() {
      for (const u of allocated) URL.revokeObjectURL(u);
      allocated.length = 0;
    },
  };
}
