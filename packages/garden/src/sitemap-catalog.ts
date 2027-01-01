import type { SitemapCatalog, SitemapEntry, SitemapFile } from "@pol/city-head/head";

const ISO_LASTMOD = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/;

function latestSitemapLastmod(entries: readonly SitemapEntry[], now: number): string | undefined {
  let latest = 0;
  let latestIso: string | undefined;
  for (const entry of entries) {
    if (!entry.lastmod || !ISO_LASTMOD.test(entry.lastmod)) continue;
    const ms = Date.parse(entry.lastmod);
    if (!Number.isFinite(ms) || ms <= 0) continue;
    const clamped = Math.min(ms, now);
    if (clamped >= latest) {
      latest = clamped;
      latestIso = clamped === ms ? entry.lastmod : new Date(now).toISOString();
    }
  }
  return latestIso;
}

export const SITEMAP_SHARD_SIZE = 5000;

export interface GardenSitemapSource {
  readonly handle: string;
  readonly xml: string;
  readonly noindex?: boolean;
}

export function shardSitemapEntries(entries: readonly SitemapEntry[], size = SITEMAP_SHARD_SIZE): readonly (readonly SitemapEntry[])[] {
  if (entries.length === 0) return [];
  const shards: SitemapEntry[][] = [];
  for (let i = 0; i < entries.length; i += size) shards.push(entries.slice(i, i + size));
  return shards;
}

export function sitemapShardPath(base: string, index: number, total: number): string {
  return total <= 1 ? `/${base}.xml` : `/${base}-${index}.xml`;
}

export function parseGardenSitemapEntries(xml: string, site: string | undefined): readonly SitemapEntry[] {
  const entries: SitemapEntry[] = [];
  const seen = new Set<string>();
  for (const block of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const body = block[1] ?? "";
    const loc = /<loc>([^<]+)<\/loc>/.exec(body)?.[1];
    if (!loc) continue;
    const path = sitemapPathOf(loc, site);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const lastmod = /<lastmod>([^<]+)<\/lastmod>/.exec(body)?.[1];
    entries.push({ path, ...(lastmod ? { lastmod } : {}) });
  }
  return entries;
}

export function sitemapPathOf(loc: string, site: string | undefined): string | undefined {
  const trimmed = loc.trim();
  if (trimmed.startsWith("/")) return trimmed;
  if (site && trimmed.startsWith(site)) {
    const path = trimmed.slice(site.length);
    return path.startsWith("/") ? path : `/${path}`;
  }
  try {
    const url = new URL(trimmed);
    return `${url.pathname}${url.search}`;
  } catch {
    return undefined;
  }
}

export function splitGardenSitemapEntries(
  handle: string,
  entries: readonly SitemapEntry[],
): { readonly homes: readonly SitemapEntry[]; readonly posts: readonly SitemapEntry[] } {
  const home = `/@${handle}`;
  const homes: SitemapEntry[] = [];
  const posts: SitemapEntry[] = [];
  for (const entry of entries) {
    if (entry.path === home || entry.path === `${home}/`) homes.push({ ...entry, path: home });
    else if (entry.path.startsWith(`${home}/`) || entry.path.startsWith(`${home}?`)) posts.push(entry);
  }
  return { homes, posts };
}

function fileOf(path: string, entries: readonly SitemapEntry[], now: number): SitemapFile {
  const lastmod = latestSitemapLastmod(entries, now) ?? new Date(now).toISOString();
  return { path, entries, lastmod };
}

function filesOf(base: string, entries: readonly SitemapEntry[], now: number, size = SITEMAP_SHARD_SIZE): SitemapFile[] {
  const shards = shardSitemapEntries(entries, size);
  return shards.map((shard, i) => fileOf(sitemapShardPath(base, i + 1, shards.length), shard, now));
}

export function buildSitemapCatalog(input: {
  readonly pages: readonly SitemapEntry[];
  readonly events: readonly SitemapEntry[];
  readonly archive: readonly SitemapEntry[];
  readonly gardens: readonly GardenSitemapSource[];
  readonly site?: string;
  readonly now: number;
  readonly shardSize?: number;
}): SitemapCatalog {
  const homes: SitemapEntry[] = [];
  const posts: SitemapEntry[] = [];
  const seenHomes = new Set<string>();
  const seenPosts = new Set<string>();
  for (const garden of input.gardens) {
    if (garden.noindex) continue;
    const split = splitGardenSitemapEntries(garden.handle, parseGardenSitemapEntries(garden.xml, input.site));
    for (const entry of split.homes) {
      if (seenHomes.has(entry.path)) continue;
      seenHomes.add(entry.path);
      homes.push(entry);
    }
    for (const entry of split.posts) {
      if (seenPosts.has(entry.path) || seenHomes.has(entry.path)) continue;
      seenPosts.add(entry.path);
      posts.push(entry);
    }
  }

  const size = input.shardSize ?? SITEMAP_SHARD_SIZE;
  const files: SitemapFile[] = [fileOf("/sitemap-pages.xml", input.pages, input.now)];
  files.push(...filesOf("sitemap-events", input.events, input.now, size));
  files.push(...filesOf("sitemap-archive", input.archive, input.now, size));
  files.push(...filesOf("sitemap-gardens", homes, input.now, size));
  files.push(...filesOf("sitemap-garden-posts", posts, input.now, size));
  return { files };
}

export function catalogIndexEntries(catalog: SitemapCatalog): readonly SitemapEntry[] {
  return catalog.files.map((file) => ({ path: file.path, ...(file.lastmod ? { lastmod: file.lastmod } : {}) }));
}

export function catalogFileEntries(catalog: SitemapCatalog, name: string): readonly SitemapEntry[] | undefined {
  const path = name.startsWith("/") ? name : `/${name}`;
  return catalog.files.find((file) => file.path === path)?.entries;
}
