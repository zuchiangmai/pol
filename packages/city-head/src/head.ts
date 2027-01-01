import type { IconType } from "@pol/contract/logo";
import { homeTitle } from "@pol/contract/routes";

export interface Card {
  readonly name: string;
  readonly tagline?: string;
  readonly about?: string;
  readonly listed?: false;
}

export interface Logo {
  readonly path: string;
  readonly icon: IconType | undefined;
}

export interface PageAlternate {
  readonly hreflang: string;
  readonly path: string;
}

export interface SitemapEntry {
  readonly path: string;
  readonly lastmod?: string;
}

export interface SitemapFile {
  readonly path: string;
  readonly lastmod?: string;
  readonly entries: readonly SitemapEntry[];
}

export interface SitemapCatalog {
  readonly files: readonly SitemapFile[];
}

export const CITY_SITEMAP_FILE = /^sitemap(?:-[a-z0-9-]+)?\.xml$/;
export const SITEMAP_CACHE_CONTROL = "public, max-age=300, s-maxage=1800";

export interface FeedAuthor {
  readonly name: string;
  readonly url?: string;
}

export interface FeedItem {
  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly summary?: string;
  readonly contentHtml?: string;
  readonly published: string;
  readonly updated: string;
  readonly language?: string;
  readonly authors?: readonly FeedAuthor[];
  readonly tags?: readonly string[];
}

export interface FeedDocument {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly homePageUrl: string;
  readonly feedXmlUrl: string;
  readonly feedJsonUrl: string;
  readonly rssXmlUrl?: string;
  readonly iconUrl?: string;
  readonly updated: string;
  readonly authors?: readonly FeedAuthor[];
  readonly items: readonly FeedItem[];
}

export interface AgentMapPage {
  readonly path: string;
  readonly url: string;
  readonly title: string;
  readonly description?: string;
  readonly markdownUrl?: string;
  readonly actions: readonly never[];
}

export interface AgentMap {
  readonly version: 2;
  readonly site: {
    readonly name: string;
    readonly description: string;
    readonly url: string;
    readonly actions: readonly never[];
  };
  readonly pages: readonly AgentMapPage[];
}

export interface PagePreview {
  readonly readerHtml?: string;
  readonly articlePending?: boolean;
  readonly gallery?: {
    readonly event: string;
    readonly uploadHref: string;
    readonly title: string;
    readonly items: readonly { readonly title: string; readonly href: string; readonly photo?: string; readonly preview?: string }[];
  };
  readonly author?: string;
  readonly title: string;
  readonly description: string;
  readonly article: boolean;
  readonly personal?: boolean;
  readonly image?: { readonly path: string; readonly wide: boolean };
  readonly icon?: { readonly href: string; readonly type: IconType };
  readonly keepHomeTitle?: boolean;
  readonly canonicalPath?: string;
  readonly lang?: string;
  readonly alternates?: readonly PageAlternate[];
  readonly noindex?: boolean;
  readonly bodyHtml?: string;
  readonly noscript?: boolean;
  readonly publishedTime?: string;
  readonly modifiedTime?: string;
  readonly jsonLd?: readonly Record<string, unknown>[];
  readonly markdown?: string;
  readonly markdownPath?: string;
  readonly feedPath?: string;
  readonly rssPath?: string;
}

export type FeedScope = "all" | "articles" | "feed";

declare module "cordis" {
  interface Events {
    "head/preview"(path: string, options?: { readonly lang?: string }): Promise<PagePreview | undefined>;
    "head/sitemap"(): Promise<readonly SitemapEntry[] | undefined>;
    "head/sitemaps"(): Promise<readonly SitemapEntry[] | undefined>;
    "head/sitemap-file"(name: string): Promise<readonly SitemapEntry[] | undefined>;
    "head/sitemap-catalog"(): Promise<SitemapCatalog | undefined>;
    "head/llms"(options?: { readonly full?: boolean; readonly handle?: string }): Promise<string | undefined>;
    "head/feed"(options?: { readonly handle?: string; readonly scope?: FeedScope }): Promise<FeedDocument | undefined>;
    "head/agent-pages"(): Promise<readonly AgentMapPage[] | undefined>;
  }
}

export interface RuntimeConfig {
  readonly did?: string;
  readonly directory?: string;
}

export interface Place {
  readonly site: string | undefined;
  readonly path: string | undefined;
  readonly logo: Logo | undefined;
  readonly ogImage?: { readonly path: string; readonly width: number; readonly height: number };
  readonly noindex: boolean;
  readonly runtimeConfig?: RuntimeConfig;
}

export interface Head {
  readonly title: string | undefined;
  readonly appTitle?: string;
  readonly tags: readonly string[];
  readonly icon: { readonly href: string; readonly type: IconType } | undefined;
  readonly indexed: boolean;
  readonly personal?: boolean;
  readonly lang?: string;
  readonly bodyHtml?: string;
  readonly noscriptHtml?: string;
  readonly runtimeConfig?: RuntimeConfig;
}

const ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

export function jsonLd(value: object): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

export function runtimeConfigTag(config: RuntimeConfig | undefined): string | undefined {
  if (!config) return undefined;
  const did = config.did?.trim();
  const directory = config.directory?.trim();
  const payload: Record<string, string> = {};
  if (did) payload.did = did;
  if (directory) payload.directory = directory;
  if (Object.keys(payload).length === 0) return undefined;
  return `<script type="application/json" id="pol-config">${jsonLd(payload)}</script>`;
}

export function isIndexed(card: Card | undefined, noindex: boolean): boolean {
  return card?.listed !== false && !noindex;
}

export function siteOf(endpoint: string | undefined): string | undefined {
  if (endpoint === undefined) return undefined;
  try {
    const { origin } = new URL(endpoint);
    return origin === "null" ? undefined : origin;
  } catch {
    return undefined;
  }
}

const FRAMEABLE_STANDALONE_PATH = /^\/health(?:\/|$)/;
const DOT_OR_ENCODED_SLASH = /(?:^|\/)\.\.?(?:\/|$)|%(?:2e|2f|5c)/i;

export function allowsFraming(path: string | undefined): boolean {
  return path !== undefined && FRAMEABLE_STANDALONE_PATH.test(path) && !DOT_OR_ENCODED_SLASH.test(path);
}

const STATIC_FILE_EXTENSIONS = new Set([
  "html",
  "htm",
  "php",
  "asp",
  "aspx",
  "jsp",
  "cgi",
  "txt",
  "xml",
  "json",
  "md",
  "css",
  "js",
  "mjs",
  "cjs",
  "map",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "ico",
  "pdf",
  "zip",
  "gz",
  "tar",
  "wasm",
  "webmanifest",
]);

const KNOWN_SPA_FIRST_SEGMENTS = new Set([
  "app",
  "me",
  "notes",
  "new",
  "receive",
  "give",
  "recover",
  "upgrade",
  "link",
  "login",
  "settings",
  "vault",
  "workshop",
  "passport",
  "push",
  "join",
  "visit",
  "kiln",
  "agora",
  "polis",
  "hall",
  "identity",
  "board",
  "bulletin",
  "card",
  "clock",
  "curate",
  "demos",
  "echo",
  "embassy",
  "feed",
  "garden",
  "health",
  "health-desk",
  "live",
  "local",
  "poap",
  "podcast",
  "podcast-r2",
  "post",
  "role",
  "sola",
  "spaces",
  "who",
  "zutalk",
]);

const CITY_DOMAIN_ROUTE = /^\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)\/?$/i;

export function isEventUploadRoute(path: string | undefined): boolean {
  return path !== undefined && /^\/events\/[a-z0-9_-]+\/upload\/?$/.test(path);
}

export function isKnownSpaShellRoute(path: string | undefined): boolean {
  if (path === undefined) return true;
  if (!path.startsWith("/") || DOT_OR_ENCODED_SLASH.test(path) || /\\|\/\//.test(path)) return false;
  if (path === "/" || /^\/(?:events|archive|plaza)\/?$/.test(path)) return true;
  if (/^\/events\/(?:new|host-apply|peek)\/?$/.test(path)) return true;
  if (isEventUploadRoute(path)) return true;
  if (/^\/did:[^/]+\/?$/.test(path)) return true;
  const domainMatch = CITY_DOMAIN_ROUTE.exec(path);
  if (domainMatch) {
    const host = domainMatch[1] ?? "";
    const ext = host.slice(host.lastIndexOf(".") + 1).toLowerCase();
    if (!STATIC_FILE_EXTENSIONS.has(ext)) return true;
  }
  const first = path.slice(1).split("/")[0] ?? "";
  return KNOWN_SPA_FIRST_SEGMENTS.has(first);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function renderCityManifest(rawManifest: string, card: Card | undefined, iconVersion?: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawManifest);
  } catch {
    return iconVersion === undefined ? rawManifest : rawManifest.replace(/"\/icon-(192|512)\.png"/g, `"/icon-$1.png?v=${iconVersion}"`);
  }
  if (!isPlainRecord(parsed)) {
    return iconVersion === undefined ? rawManifest : rawManifest.replace(/"\/icon-(192|512)\.png"/g, `"/icon-$1.png?v=${iconVersion}"`);
  }
  const obj: Record<string, unknown> = { ...parsed };
  const cityName = card?.name.trim() ?? "";
  if (cityName !== "") {
    obj.name = cityName;
    if ("short_name" in obj) obj.short_name = cityName;
    const desc = card?.about?.trim() || card?.tagline?.trim() || "";
    if ("description" in obj && desc !== "") obj.description = desc;
  }
  if (iconVersion !== undefined && Array.isArray(obj.icons)) {
    obj.icons = obj.icons.map((entry: unknown) => {
      if (!isPlainRecord(entry) || typeof entry.src !== "string" || !/^\/icon-(192|512)\.png$/.test(entry.src)) return entry;
      return { ...entry, src: entry.src.replace(/^\/icon-(192|512)\.png$/, `/icon-$1.png?v=${iconVersion}`) };
    });
  }
  return `${JSON.stringify(obj, null, 2)}\n`;
}

export const BCP47_LANG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;

export function pathOf(uri: string | null): string | undefined {
  if (uri === null || !/^\/[!-~]*$/.test(uri)) return undefined;
  const end = uri.search(/[?#]/);
  return end === -1 ? uri : uri.slice(0, end);
}

export function articleLangOf(uri: string | null): string | undefined {
  if (uri === null || !/^\/[!-~]*$/.test(uri)) return undefined;
  const queryAt = uri.indexOf("?");
  if (queryAt === -1) return undefined;
  const hashAt = uri.indexOf("#", queryAt + 1);
  const rawQuery = hashAt === -1 ? uri.slice(queryAt + 1) : uri.slice(queryAt + 1, hashAt);
  const lang = new URLSearchParams(rawQuery).get("article");
  return lang !== null && (lang === "orig" || BCP47_LANG.test(lang)) ? lang : undefined;
}

export function retiredHandleHost(hostHeader: string | null, site: string | undefined): boolean {
  if (hostHeader === null) return false;
  const host = hostHeader.trim().toLowerCase().replace(/:\d+$/, "");
  if (host === "test.zuchiangmai.com") return true;
  if (site === undefined) return false;
  try {
    return host === `test.${new URL(site).hostname.toLowerCase()}`;
  } catch {
    return false;
  }
}

export function previewCanonicalRedirect(
  rawUri: string | null,
  reqPath: string | undefined,
  canonicalPath: string | undefined,
): string | undefined {
  if (rawUri === null || reqPath === undefined || canonicalPath === undefined || !canonicalPath.startsWith("/")) {
    return undefined;
  }
  if (!/^\/[!-~]*$/.test(rawUri)) return undefined;
  const queryAt = rawUri.indexOf("?");
  const hashAt = rawUri.indexOf("#");
  const rawQuery = queryAt === -1 ? "" : hashAt === -1 || hashAt < queryAt ? rawUri.slice(queryAt + 1) : rawUri.slice(queryAt + 1, hashAt);
  const params = new URLSearchParams(rawQuery);
  const article = articleLangOf(rawUri);
  const uiLangRaw = params.get("garden-lang") ?? (params.has("article") ? null : params.get("lang"));
  const uiLang = uiLangRaw !== null && BCP47_LANG.test(uiLangRaw) ? uiLangRaw : undefined;
  const requested = article === undefined ? reqPath : `${reqPath}?article=${encodeURIComponent(article)}`;
  let dest = canonicalPath;
  if (uiLang !== undefined && !dest.includes("?")) dest = `${dest}?article=${encodeURIComponent(uiLang)}`;
  const hasUiLang = params.has("garden-lang") || (params.has("lang") && !params.has("article"));
  if (!hasUiLang && requested === dest) return undefined;
  return dest;
}

export function feedScopeOf(uri: string | null): FeedScope | null | undefined {
  if (uri === null || !/^\/[!-~]*$/.test(uri)) return undefined;
  const queryAt = uri.indexOf("?");
  if (queryAt === -1) return undefined;
  const hashAt = uri.indexOf("#", queryAt + 1);
  const rawQuery = hashAt === -1 ? uri.slice(queryAt + 1) : uri.slice(queryAt + 1, hashAt);
  const scope = new URLSearchParams(rawQuery).get("scope");
  if (scope === null || scope === "") return undefined;
  if (scope === "all" || scope === "articles" || scope === "feed") return scope;
  return null;
}

function feedJsonPathOf(feedXmlPath: string): string | undefined {
  const queryAt = feedXmlPath.indexOf("?");
  const pathname = queryAt === -1 ? feedXmlPath : feedXmlPath.slice(0, queryAt);
  const search = queryAt === -1 ? "" : feedXmlPath.slice(queryAt);
  if (!pathname.endsWith("/feed.xml")) return undefined;
  return `${pathname.slice(0, -"/feed.xml".length)}/feed.json${search}`;
}

export function headOf(card: Card | undefined, place: Place, preview?: PagePreview): Head {
  const name = card?.name.trim() ?? "";
  const tagline = name === "" ? "" : (card?.tagline?.trim() ?? "");
  const about = card?.about?.trim() ?? "";
  const title = place.path === "/" ? homeTitle(name, tagline) : name;
  const indexed = isIndexed(card, place.noindex || preview?.noindex === true);
  const lang = preview?.lang && BCP47_LANG.test(preview.lang) ? preview.lang : undefined;
  const bodyHtml = preview?.bodyHtml ? preview.bodyHtml : undefined;
  const noscriptHtml = preview?.noscript === true && bodyHtml ? bodyHtml : undefined;
  const tags: string[] = [];
  const meta = (attr: "name" | "property", key: string, content: string) =>
    tags.push(`<meta ${attr}="${key}" content="${escapeHtml(content)}">`);
  const defaultFeedPath = (p: PagePreview): string | undefined => {
    if (p.personal === false) return "/feed.xml";
    const target = p.canonicalPath ?? place.path ?? "";
    const handle = /^\/@([^/?#]+)/.exec(target)?.[1];
    return handle ? `/@${handle.toLowerCase()}/feed.xml` : undefined;
  };
  const appendPreviewExtras = (p: PagePreview) => {
    if (p.article && !p.keepHomeTitle) {
      if (p.publishedTime) meta("property", "article:published_time", p.publishedTime);
      if (p.modifiedTime) meta("property", "article:modified_time", p.modifiedTime);
    }
    meta("name", "generator", "Pol");
    if (place.site && p.alternates && p.alternates.length > 0) {
      for (const alt of p.alternates) {
        if ((alt.hreflang === "x-default" || BCP47_LANG.test(alt.hreflang)) && alt.path.startsWith("/")) {
          tags.push(`<link rel="alternate" hreflang="${escapeHtml(alt.hreflang)}" href="${escapeHtml(place.site + alt.path)}">`);
        }
      }
    }
    if (indexed && place.site) {
      if (p.markdownPath?.startsWith("/")) {
        tags.push(`<link rel="alternate" type="text/markdown" href="${escapeHtml(place.site + p.markdownPath)}">`);
      }
      if (p.rssPath?.startsWith("/")) {
        tags.push(`<link rel="alternate" type="application/rss+xml" href="${escapeHtml(place.site + p.rssPath)}">`);
      }
      if (p.markdownPath?.startsWith("/") || p.feedPath?.startsWith("/")) {
        const feedPath = p.feedPath ?? defaultFeedPath(p);
        if (feedPath?.startsWith("/")) {
          tags.push(`<link rel="alternate" type="application/atom+xml" href="${escapeHtml(place.site + feedPath)}">`);
          const feedJsonPath = feedJsonPathOf(feedPath);
          if (feedJsonPath?.startsWith("/")) {
            tags.push(`<link rel="alternate" type="application/feed+json" href="${escapeHtml(place.site + feedJsonPath)}">`);
          }
        }
      }
    }
    if (place.site && p.jsonLd && p.jsonLd.length > 0) {
      tags.push(`<script type="application/ld+json">${jsonLd({ "@context": "https://schema.org", "@graph": p.jsonLd })}</script>`);
    }
  };
  if (preview && preview.personal !== false) {
    const { author = "", title: previewTitle, description, article, image, icon } = preview;
    const canonicalPath = preview.canonicalPath ?? place.path;
    meta("name", "author", author);
    if (!indexed) meta("name", "robots", "noindex");
    meta("property", "og:site_name", author);
    meta("property", "og:type", article ? "article" : "profile");
    meta("property", "og:title", previewTitle);
    meta("name", "twitter:title", previewTitle);
    if (description) {
      meta("name", "description", description);
      meta("property", "og:description", description);
      meta("name", "twitter:description", description);
    }
    if (place.site && canonicalPath) {
      const url = place.site + canonicalPath;
      meta("property", "og:url", url);
      tags.push(`<link rel="canonical" href="${escapeHtml(url)}">`);
    }
    if (place.site && image) {
      meta("property", "og:image", place.site + image.path);
      meta("name", "twitter:image", place.site + image.path);
    }
    meta("name", "twitter:card", image?.wide && place.site ? "summary_large_image" : "summary");
    appendPreviewExtras(preview);
    return {
      title: previewTitle,
      tags,
      icon,
      indexed,
      personal: true,
      ...(lang ? { lang } : {}),
      ...(bodyHtml ? { bodyHtml } : {}),
      ...(noscriptHtml ? { noscriptHtml } : {}),
      ...(place.runtimeConfig ? { runtimeConfig: place.runtimeConfig } : {}),
    };
  }
  if (preview) {
    const keepHome = preview.keepHomeTitle === true;
    const homeHeading = homeTitle(name, tagline);
    const pageTitle = keepHome ? (name === "" ? undefined : homeHeading) : name === "" ? preview.title : `${preview.title} · ${name}`;
    const ogTitle = keepHome ? homeHeading : preview.title;
    const canonicalPath = preview.canonicalPath ?? place.path;
    if (!indexed) meta("name", "robots", "noindex");
    if (name !== "") {
      meta("property", "og:site_name", name);
      meta("name", "application-name", name);
    }
    if (tagline !== "") meta("name", "pol:tagline", tagline);
    meta("property", "og:type", !keepHome && preview.article ? "article" : "website");
    if (ogTitle !== "") {
      meta("property", "og:title", ogTitle);
      meta("name", "twitter:title", ogTitle);
    }
    if (preview.description) {
      meta("name", "description", preview.description);
      meta("property", "og:description", preview.description);
      meta("name", "twitter:description", preview.description);
    }
    if (place.site && canonicalPath) {
      const url = place.site + canonicalPath;
      meta("property", "og:url", url);
      tags.push(`<link rel="canonical" href="${escapeHtml(url)}">`);
    }
    if (preview.image) {
      if (place.site) {
        meta("property", "og:image", place.site + preview.image.path);
        meta("name", "twitter:image", place.site + preview.image.path);
      }
      meta("name", "twitter:card", preview.image.wide && place.site ? "summary_large_image" : "summary");
    } else if (place.ogImage && place.site) {
      const ogUrl = place.site + place.ogImage.path;
      meta("property", "og:image", ogUrl);
      meta("property", "og:image:width", String(place.ogImage.width));
      meta("property", "og:image:height", String(place.ogImage.height));
      meta("name", "twitter:image", ogUrl);
      meta("name", "twitter:card", "summary_large_image");
    } else {
      if (place.site && place.logo) {
        meta("property", "og:image", place.site + place.logo.path);
        meta("name", "twitter:image", place.site + place.logo.path);
      }
      meta("name", "twitter:card", "summary");
    }
    appendPreviewExtras(preview);
    const icon = place.logo?.icon === undefined ? undefined : { href: place.logo.path, type: place.logo.icon };
    return {
      title: pageTitle,
      ...(name !== "" ? { appTitle: name } : {}),
      tags,
      icon,
      indexed,
      ...(lang ? { lang } : {}),
      ...(bodyHtml ? { bodyHtml } : {}),
      ...(noscriptHtml ? { noscriptHtml } : {}),
      ...(place.runtimeConfig ? { runtimeConfig: place.runtimeConfig } : {}),
    };
  }
  if (about !== "") meta("name", "description", about);
  if (!indexed) meta("name", "robots", "noindex");
  if (name !== "") {
    meta("property", "og:site_name", name);
    meta("name", "application-name", name);
    meta("property", "og:title", title);
    meta("name", "twitter:title", title);
  }
  if (tagline !== "") meta("name", "pol:tagline", tagline);
  if (about !== "") meta("property", "og:description", about);
  meta("property", "og:type", "website");
  if (place.site !== undefined && place.path !== undefined) meta("property", "og:url", place.site + place.path);
  if (place.ogImage !== undefined && place.site !== undefined) {
    const ogUrl = place.site + place.ogImage.path;
    meta("property", "og:image", ogUrl);
    meta("property", "og:image:width", String(place.ogImage.width));
    meta("property", "og:image:height", String(place.ogImage.height));
    meta("name", "twitter:image", ogUrl);
    meta("name", "twitter:card", "summary_large_image");
  } else {
    if (place.logo !== undefined && place.site !== undefined) meta("property", "og:image", place.site + place.logo.path);
    meta("name", "twitter:card", "summary");
  }
  if (place.site !== undefined && place.path === "/") {
    const root = `${place.site}/`;
    tags.push(`<link rel="canonical" href="${escapeHtml(root)}">`);
    if (name !== "") {
      tags.push(
        `<script type="application/ld+json">${jsonLd({ "@context": "https://schema.org", "@type": "WebSite", name, url: root })}</script>`,
      );
    }
  }
  const icon = place.logo?.icon === undefined ? undefined : { href: place.logo.path, type: place.logo.icon };
  return {
    title: name === "" ? undefined : title,
    ...(name !== "" ? { appTitle: name } : {}),
    tags,
    icon,
    indexed,
    ...(place.runtimeConfig ? { runtimeConfig: place.runtimeConfig } : {}),
  };
}

const TITLE = /<title>[\s\S]*?<\/title>/i;
const HEAD_END = /<\/head>/i;
const LINK = /<link\b[^>]*>/gi;
const ATTR = (name: string): RegExp => new RegExp(`(\\s)${name}\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'>]+)`, "i");

function linkRels(tag: string): string[] {
  const rel = /\srel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag);
  const value = rel?.[1] ?? rel?.[2] ?? rel?.[3] ?? "";
  return value.toLowerCase().split(/\s+/);
}

function withIcon(page: string, icon: NonNullable<Head["icon"]>): string {
  const end = HEAD_END.exec(page)?.index ?? 0;
  const version = /\?v=([a-f0-9]{16})$/.exec(icon.href)?.[1];
  let pointed = false;
  const head = page.slice(0, end).replace(LINK, (link) => {
    const rels = linkRels(link);
    if (version && rels.includes("apple-touch-icon")) {
      return link.replace(/(\shref\s*=\s*["']?)\/icon-180\.png(?=["'\s>])/i, `$1/icon-180.png?v=${version}`);
    }
    if (pointed || !rels.includes("icon")) return link;
    pointed = true;
    const attrs = `href="${escapeHtml(icon.href)}" type="${icon.type}"`;
    const typeless = link.replace(ATTR("type"), "");
    return ATTR("href").test(typeless) ? typeless.replace(ATTR("href"), `$1${attrs}`) : typeless.replace(/^<link\b/i, `<link ${attrs}`);
  });
  return head + page.slice(end);
}

export function hasHead(page: string): boolean {
  return HEAD_END.test(page);
}

function withPersonalHead(built: string, head: Head): string {
  const end = HEAD_END.exec(built)?.index ?? 0;
  const top = built
    .slice(0, end)
    .replace(LINK, (tag) => {
      const rels = linkRels(tag);
      if (rels.includes("manifest")) return "";
      const rel = rels.find((name) => name === "icon" || name === "apple-touch-icon" || name === "apple-touch-icon-precomposed");
      if (!rel) return tag;
      if (!head.icon) return "";
      return `<link rel="${rel}" href="${escapeHtml(head.icon.href)}" type="${head.icon.type}">`;
    })
    .replace(
      /<meta\s+name=["']apple-mobile-web-app-title["'][^>]*>/i,
      () => `<meta name="apple-mobile-web-app-title" content="${escapeHtml(head.title ?? "")}">`,
    );
  return top + built.slice(end);
}

const SCRIPTLESS_CRAWLER_UA =
  /\b(?:Googlebot|Google-InspectionTool|GoogleOther|Google-Extended|Storebot-Google|bingbot|adidxbot|MicrosoftPreview|Applebot|Applebot-Extended|Baiduspider|DuckDuckBot|DuckAssistBot|YandexBot|Slurp|Sogou|Yeti|SeznamBot|AhrefsBot|SemrushBot|MJ12bot|DotBot|PetalBot|YouBot|WebForAgents|Reflectionbot|GPTBot|OAI-SearchBot|ChatGPT-User|ClaudeBot|Claude-SearchBot|Claude-User|Claude-Web|anthropic-ai|Bytespider|CCBot|PerplexityBot|Perplexity-User|Amazonbot|Meta-ExternalAgent|Meta-ExternalFetcher|FacebookBot|facebookexternalhit|Facebot|Twitterbot|Slackbot|Slack-ImgProxy|TelegramBot|Discordbot|LinkedInBot|WhatsApp|Pinterestbot|Embedly)\b/i;

export function isScriptlessCrawlerUa(userAgent: string | null | undefined): boolean {
  return Boolean(userAgent && SCRIPTLESS_CRAWLER_UA.test(userAgent));
}

function crawlerIcons(head: Head): string[] {
  if (head.personal) {
    if (!head.icon) return [];
    const href = escapeHtml(head.icon.href);
    return [
      `<link rel="apple-touch-icon" href="${href}" type="${head.icon.type}">`,
      `<link rel="icon" href="${href}" type="${head.icon.type}">`,
    ];
  }
  if (head.icon) {
    const version = /\?v=([a-f0-9]{16})$/.exec(head.icon.href)?.[1];
    const appleHref = version ? `/icon-180.png?v=${version}` : "/icon-180.png";
    return [
      `<link rel="apple-touch-icon" href="${appleHref}">`,
      `<link rel="icon" href="${escapeHtml(head.icon.href)}" type="${head.icon.type}">`,
    ];
  }
  return ['<link rel="apple-touch-icon" href="/icon-180.png">', '<link rel="icon" href="/icon-192.png">'];
}

function crawlerArticle(card: Card | undefined, preview?: PagePreview): string[] {
  if (preview) {
    const lines = [`<h1>${escapeHtml(preview.title)}</h1>`];
    const author = preview.author?.trim();
    if (author) lines.push(`<p>${escapeHtml(author)}</p>`);
    const description = preview.description.trim();
    if (description) lines.push(`<p>${escapeHtml(description)}</p>`);
    return lines;
  }
  const name = card?.name.trim();
  if (!name) return [];
  const lines = [`<h1>${escapeHtml(name)}</h1>`];
  const tagline = card?.tagline?.trim();
  if (tagline) lines.push(`<p>${escapeHtml(tagline)}</p>`);
  const about = card?.about?.trim();
  if (about) lines.push(`<p>${escapeHtml(about)}</p>`);
  return lines;
}

export function crawlerPage(card: Card | undefined, head: Head, preview?: PagePreview): string {
  const htmlLang = head.lang ?? (preview?.lang && BCP47_LANG.test(preview.lang) ? preview.lang : "en");
  const headLines = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(head.title ?? "Polis")}</title>`,
    ...crawlerIcons(head),
    ...head.tags,
  ];
  const ssrBody = head.bodyHtml ?? (preview?.bodyHtml ? preview.bodyHtml : undefined);
  const article = ssrBody
    ? `<article data-pol-ssr="1">${ssrBody}</article>`
    : (() => {
        const bodyLines = crawlerArticle(card, preview);
        return bodyLines.length === 0 ? "<article></article>" : `<article>\n        ${bodyLines.join("\n        ")}\n      </article>`;
      })();
  return [
    "<!doctype html>",
    `<html lang="${escapeHtml(htmlLang)}">`,
    "  <head>",
    ...headLines.map((line) => `    ${line}`),
    "  </head>",
    "  <body>",
    "    <main>",
    `      ${article}`,
    "    </main>",
    "  </body>",
    "</html>",
    "",
  ].join("\n");
}

const HTML_OPEN = /<html\b[^>]*>/i;

function withHtmlLang(page: string, lang: string): string {
  return page.replace(HTML_OPEN, (tag) =>
    ATTR("lang").test(tag)
      ? tag.replace(ATTR("lang"), (_, ws: string) => `${ws}lang="${escapeHtml(lang)}"`)
      : tag.replace(/^<html\b/i, () => `<html lang="${escapeHtml(lang)}"`),
  );
}

function withAppTitle(page: string, appTitle: string): string {
  const end = HEAD_END.exec(page)?.index ?? 0;
  const top = page
    .slice(0, end)
    .replace(
      /<meta\s+name=["']apple-mobile-web-app-title["'][^>]*>/i,
      () => `<meta name="apple-mobile-web-app-title" content="${escapeHtml(appTitle)}">`,
    );
  return top + page.slice(end);
}

const MAIN_APP = /<main\s+id=["']app["']\s*><\/main>/i;

function withNoscriptBody(page: string, noscriptHtml: string): string {
  const block = `<noscript><style>#landing{display:none!important}</style><article>${noscriptHtml}</article></noscript>`;
  if (MAIN_APP.test(page)) return page.replace(MAIN_APP, (m) => `${m}${block}`);
  if (/<\/body>/i.test(page)) return page.replace(/<\/body>/i, (m) => `${block}${m}`);
  return `${page}${block}`;
}

export function fillPage(built: string, head: Head): string {
  let page = head.personal ? withPersonalHead(built, head) : head.icon === undefined ? built : withIcon(built, head.icon);
  if (!head.personal && head.appTitle) page = withAppTitle(page, head.appTitle);
  if (head.lang && BCP47_LANG.test(head.lang)) page = withHtmlLang(page, head.lang);
  if (head.noscriptHtml) page = withNoscriptBody(page, head.noscriptHtml);
  const configTag = runtimeConfigTag(head.runtimeConfig);
  const tags = configTag === undefined ? head.tags : [...head.tags, configTag];
  const end = HEAD_END.exec(page);
  if (end === null) return page;
  const found = TITLE.exec(page);
  const title = found !== null && found.index < end.index ? found : null;
  if (title === null) {
    const added = [...(head.title === undefined ? [] : [`<title>${escapeHtml(head.title)}</title>`]), ...tags];
    return page.slice(0, end.index) + added.join("") + page.slice(end.index);
  }
  const element = head.title === undefined ? title[0] : `<title>${escapeHtml(head.title)}</title>`;
  const lines = tags.map((tag) => `\n    ${tag}`).join("");
  return page.slice(0, title.index) + element + lines + page.slice(title.index + title[0].length);
}

export function robotsTxt(site: string | undefined, indexed: boolean): string {
  const lines = [
    "User-agent: *",
    ...(indexed ? ["Content-Signal: search=yes, ai-input=yes, ai-train=yes"] : []),
    "Allow: /",
    "Allow: /.well-known/pol-head/",
    "Allow: /.well-known/pol-garden/public-preview/",
    "Allow: /.well-known/pol-city",
    "Allow: /.well-known/zu-recs",
    "Allow: /.well-known/rasl/",
    "Disallow: /.well-known/zu-diff",
    "Disallow: /.well-known/zu-live",
    "Disallow: /.well-known/zu-pack",
    "Disallow: /.well-known/zu-svc",
    "Disallow: /.well-known/zu-relay/",
    "Disallow: /.well-known/zu-blob/",
  ];
  if (indexed && site !== undefined) lines.push("", `Sitemap: ${site}/sitemap.xml`);
  return `${lines.join("\n")}\n`;
}

const PUBLIC_MD_ROUTE =
  /^\/(?:$|events(?:\/(?!new$|host-apply$|peek$)[^/]+)?$|feed(?:\/(?!rss\.xml$|feed\.(?:xml|json)$)[^/]+)?$|archive(?:\/(?:[ceb]\/[^/]+|c\/[^/]+\/b\/[^/]+))?$|plaza\/work\/[^/]+$|@[^/]+(?:\/[^/]+)*$)/;

export function isPublicMarkdownRoute(path: string | undefined): boolean {
  if (!path || DOT_OR_ENCODED_SLASH.test(path) || /\\|\/\//.test(path)) return false;
  if (/^\/@[^/]+\/(?:llms\.txt|feed\.(?:xml|json))$/.test(path)) return false;
  return PUBLIC_MD_ROUTE.test(path);
}

export function markdownTargetOf(reqPath: string | undefined): string | undefined {
  if (!reqPath?.endsWith(".md") || DOT_OR_ENCODED_SLASH.test(reqPath) || /\\|\/\//.test(reqPath)) return undefined;
  if (reqPath === "/index.md") return "/";
  const stem = reqPath.slice(0, -3);
  return stem !== "/" && isPublicMarkdownRoute(stem) ? stem : undefined;
}

export function prefersMarkdown(accept: string | null | undefined): boolean {
  if (!accept) return false;
  let mdQ = 0;
  let htmlQ = -1;
  let wildQ = -1;
  for (const part of accept.split(",")) {
    const segments = part.split(";").map((s) => s.trim());
    const media = (segments[0] ?? "").toLowerCase();
    if (!media) continue;
    let q = 1;
    for (let i = 1; i < segments.length; i++) {
      const param = segments[i] ?? "";
      const eq = param.indexOf("=");
      if (eq === -1) continue;
      if (param.slice(0, eq).trim().toLowerCase() !== "q") continue;
      const parsed = Number(param.slice(eq + 1).trim());
      q = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0;
    }
    if (media === "text/markdown") {
      if (q > mdQ) mdQ = q;
    } else if (media === "text/html" || media === "application/xhtml+xml") {
      if (q > htmlQ) htmlQ = q;
    } else if (media === "text/*" || media === "*/*") {
      if (q > wildQ) wildQ = q;
    }
  }
  if (mdQ <= 0) return false;
  if (htmlQ >= 0) return mdQ > htmlQ;
  if (wildQ >= 0) return mdQ >= wildQ;
  return true;
}

export function markdownTokensOf(markdown: string): string {
  return String(Math.max(1, Math.ceil(markdown.length / 4)));
}

function yamlQuote(value: string): string {
  return JSON.stringify(value.replace(/\s+/g, " ").trim());
}

export function fallbackHomeMarkdown(card: Card | undefined, site: string | undefined): string {
  const name = card?.name.trim() || "Polis";
  const tagline = card?.name.trim() ? (card?.tagline?.trim() ?? "") : "";
  const about = card?.about?.trim() ?? "";
  const url = site ? `${site}/` : "/";
  const body = [`# ${name}`];
  if (tagline) body.push(`> ${tagline}`);
  if (about) body.push(about);
  return [`---`, `title: ${yamlQuote(name)}`, `url: ${yamlQuote(url)}`, `language: "en"`, `---`, "", body.join("\n\n"), ""].join("\n");
}

export function fallbackPreviewMarkdown(card: Card | undefined, site: string | undefined, reqPath: string, preview: PagePreview): string {
  if (preview.keepHomeTitle && reqPath === "/") return fallbackHomeMarkdown(card, site);
  const title = preview.title.trim() || card?.name.trim() || "Polis";
  const canonical = preview.canonicalPath ?? reqPath;
  const url = site ? `${site}${canonical}` : canonical;
  const lang = preview.lang && BCP47_LANG.test(preview.lang) ? preview.lang : "en";
  const fm = [`---`, `title: ${yamlQuote(title)}`, `url: ${yamlQuote(url)}`, `language: ${yamlQuote(lang)}`];
  if (preview.author?.trim()) fm.push(`author: ${yamlQuote(preview.author)}`);
  fm.push(`---`);
  const body = [`# ${title}`];
  if (preview.description.trim() && preview.description.trim() !== title) body.push(preview.description.trim());
  return `${fm.join("\n")}\n\n${body.join("\n\n")}\n`;
}

export function cityLlmsTxt(card: Card | undefined, site: string | undefined): string {
  const cityTitle = card?.name.trim() ?? "";
  const name = cityTitle || "Polis";
  const tagline = cityTitle ? (card?.tagline?.trim() ?? "") : "";
  const about = card?.about?.trim() ?? "";
  const base = site ?? "";
  const lines: string[] = [`# ${name}`];
  const summary = tagline || about;
  if (summary) lines.push("", `> ${summary.replace(/\s+/g, " ").trim()}`);
  if (tagline && about && about !== tagline) lines.push("", about.replace(/\s+/g, " ").trim());
  if (base) lines.push("", `Official website: ${base}/`);
  lines.push(
    "",
    "## Overview",
    ...(base ? [`- [Website](${base}/): Canonical web home${cityTitle ? ` for ${cityTitle}` : ""}`] : []),
    `- [Home](${base}/index.md)${tagline ? `: ${tagline.replace(/\s+/g, " ").trim()}` : ""}`,
    `- [Atom Feed](${base}/feed.xml): Latest public updates`,
    `- [JSON Feed](${base}/feed.json): JSON Feed 1.1 stream of public works and events`,
    `- [Sitemap](${base}/sitemap.xml): Complete public URL index`,
    `- [Agent Map](${base}/.well-known/agent.json): Read-only machine page directory`,
  );
  return `${lines.join("\n")}\n`;
}

const MAX_FEED_OUTPUT_ITEMS = 50;

function stripIllegalXmlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) out += value[i];
  }
  return out;
}

function escapeXml(value: string): string {
  return escapeHtml(stripIllegalXmlChars(value));
}

export function emptyCityFeed(card: Card | undefined, site: string, logoPath?: string): FeedDocument {
  const title = card?.name.trim() || "Polis";
  const subtitle = card?.about?.trim() || (card?.name.trim() ? card?.tagline?.trim() : undefined);
  return {
    id: `${site}/`,
    title,
    ...(subtitle ? { subtitle } : {}),
    homePageUrl: `${site}/`,
    feedXmlUrl: `${site}/feed.xml`,
    feedJsonUrl: `${site}/feed.json`,
    ...(logoPath ? { iconUrl: `${site}${logoPath}` } : {}),
    updated: "1970-01-01T00:00:00.000Z",
    items: [],
  };
}

export function atomFeedXml(doc: FeedDocument): string {
  const authors = doc.authors ?? [];
  const lines: string[] = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <id>${escapeXml(doc.id)}</id>`,
    `  <title>${escapeXml(doc.title)}</title>`,
  ];
  if (doc.subtitle) lines.push(`  <subtitle>${escapeXml(doc.subtitle)}</subtitle>`);
  lines.push(
    `  <updated>${escapeXml(doc.updated)}</updated>`,
    `  <link rel="alternate" type="text/html" href="${escapeXml(doc.homePageUrl)}"/>`,
    `  <link rel="self" type="application/atom+xml" href="${escapeXml(doc.feedXmlUrl)}"/>`,
    `  <link rel="alternate" type="application/feed+json" href="${escapeXml(doc.feedJsonUrl)}"/>`,
  );
  if (doc.iconUrl) lines.push(`  <icon>${escapeXml(doc.iconUrl)}</icon>`);
  for (const author of authors) {
    lines.push(`  <author><name>${escapeXml(author.name)}</name>${author.url ? `<uri>${escapeXml(author.url)}</uri>` : ""}</author>`);
  }
  for (const item of doc.items.slice(0, MAX_FEED_OUTPUT_ITEMS)) {
    const langAttr = item.language && BCP47_LANG.test(item.language) ? ` xml:lang="${escapeXml(item.language)}"` : "";
    lines.push(
      `  <entry${langAttr}>`,
      `    <id>${escapeXml(item.id)}</id>`,
      `    <title>${escapeXml(item.title)}</title>`,
      `    <link rel="alternate" type="text/html" href="${escapeXml(item.url)}"/>`,
      `    <published>${escapeXml(item.published)}</published>`,
      `    <updated>${escapeXml(item.updated)}</updated>`,
    );
    for (const author of item.authors ?? []) {
      lines.push(`    <author><name>${escapeXml(author.name)}</name>${author.url ? `<uri>${escapeXml(author.url)}</uri>` : ""}</author>`);
    }
    for (const tag of item.tags ?? []) {
      if (tag.trim()) lines.push(`    <category term="${escapeXml(tag.trim())}"/>`);
    }
    if (item.summary) lines.push(`    <summary>${escapeXml(item.summary)}</summary>`);
    if (item.contentHtml) lines.push(`    <content type="html">${escapeXml(item.contentHtml)}</content>`);
    lines.push("  </entry>");
  }
  lines.push("</feed>", "");
  return lines.join("\n");
}

function rfc2822Date(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toUTCString() : new Date(0).toUTCString();
}

export function rssFeedXml(doc: FeedDocument): string {
  const selfUrl = doc.rssXmlUrl ?? doc.feedXmlUrl;
  const description = doc.subtitle?.trim() || doc.title;
  const lines: string[] = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    `    <title>${escapeXml(doc.title)}</title>`,
    `    <link>${escapeXml(doc.homePageUrl)}</link>`,
    `    <description>${escapeXml(description)}</description>`,
    `    <lastBuildDate>${escapeXml(rfc2822Date(doc.updated))}</lastBuildDate>`,
    `    <atom:link href="${escapeXml(selfUrl)}" rel="self" type="application/rss+xml"/>`,
  ];
  for (const item of doc.items.slice(0, MAX_FEED_OUTPUT_ITEMS)) {
    const desc = item.contentHtml ?? item.summary ?? item.title;
    lines.push(
      "    <item>",
      `      <guid isPermaLink="true">${escapeXml(item.url)}</guid>`,
      `      <title>${escapeXml(item.title)}</title>`,
      `      <link>${escapeXml(item.url)}</link>`,
      `      <pubDate>${escapeXml(rfc2822Date(item.published))}</pubDate>`,
      `      <description>${escapeXml(desc)}</description>`,
    );
    for (const tag of item.tags ?? []) {
      if (tag.trim()) lines.push(`      <category>${escapeXml(tag.trim())}</category>`);
    }
    lines.push("    </item>");
  }
  lines.push("  </channel>", "</rss>", "");
  return lines.join("\n");
}

export function jsonFeedText(doc: FeedDocument): string {
  const payload: Record<string, unknown> = {
    version: "https://jsonfeed.org/version/1.1",
    title: doc.title,
    home_page_url: doc.homePageUrl,
    feed_url: doc.feedJsonUrl,
    ...(doc.subtitle ? { description: doc.subtitle } : {}),
    ...(doc.iconUrl ? { icon: doc.iconUrl } : {}),
    ...(doc.authors && doc.authors.length > 0
      ? { authors: doc.authors.map((a) => ({ name: a.name, ...(a.url ? { url: a.url } : {}) })) }
      : {}),
    items: doc.items.slice(0, MAX_FEED_OUTPUT_ITEMS).map((item) => ({
      id: item.id,
      url: item.url,
      title: item.title,
      ...(item.contentHtml
        ? { content_html: item.contentHtml }
        : { content_text: item.summary && item.summary.trim() !== "" ? item.summary : item.title }),
      ...(item.summary ? { summary: item.summary } : {}),
      date_published: item.published,
      date_modified: item.updated,
      ...(item.language && BCP47_LANG.test(item.language) ? { language: item.language } : {}),
      ...(item.authors && item.authors.length > 0
        ? { authors: item.authors.map((a) => ({ name: a.name, ...(a.url ? { url: a.url } : {}) })) }
        : {}),
      ...(item.tags && item.tags.length > 0 ? { tags: [...item.tags] } : {}),
    })),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function agentMapOf(card: Card | undefined, site: string, pages?: readonly AgentMapPage[]): AgentMap {
  const name = card?.name.trim() || "Polis";
  const description = card?.about?.trim() || (card?.name.trim() ? (card?.tagline?.trim() ?? "") : "");
  const defaultPages: readonly AgentMapPage[] = [
    {
      path: "/",
      url: `${site}/`,
      title: name,
      ...(description ? { description } : {}),
      markdownUrl: `${site}/index.md`,
      actions: [],
    },
  ];
  return {
    version: 2,
    site: {
      name,
      description,
      url: `${site}/`,
      actions: [],
    },
    pages: pages && pages.length > 0 ? pages : defaultPages,
  };
}

const ISO_LASTMOD = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/;

export function clampSitemapLastmod(lastmod: string | undefined, now = Date.now()): string | undefined {
  if (!lastmod || !ISO_LASTMOD.test(lastmod)) return undefined;
  const ms = Date.parse(lastmod);
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  return ms > now ? new Date(now).toISOString() : lastmod;
}

export function latestSitemapLastmod(entries: readonly SitemapEntry[] | undefined, now = Date.now()): string | undefined {
  let latest = 0;
  let latestIso: string | undefined;
  for (const entry of entries ?? []) {
    const lastmod = clampSitemapLastmod(entry.lastmod, now);
    if (!lastmod) continue;
    const ms = Date.parse(lastmod);
    if (Number.isFinite(ms) && ms >= latest) {
      latest = ms;
      latestIso = lastmod;
    }
  }
  return latestIso;
}

export function sitemapIndexXml(site: string | undefined, indexed: boolean, sitemaps?: readonly SitemapEntry[], now = Date.now()): string {
  const rows: string[] = [];
  if (indexed && site !== undefined) {
    const byPath = new Map<string, string | undefined>();
    byPath.set("/sitemap-pages.xml", undefined);
    for (const entry of sitemaps ?? []) {
      if (!/^\/[!-~]*$/.test(entry.path)) continue;
      const lastmod = clampSitemapLastmod(entry.lastmod, now);
      if (!byPath.has(entry.path) || (byPath.get(entry.path) === undefined && lastmod !== undefined)) {
        byPath.set(entry.path, lastmod);
      }
    }
    for (const [p, lastmod] of byPath) {
      const loc = escapeHtml(`${site}${p}`);
      rows.push(
        lastmod
          ? `  <sitemap><loc>${loc}</loc><lastmod>${escapeHtml(lastmod)}</lastmod></sitemap>`
          : `  <sitemap><loc>${loc}</loc></sitemap>`,
      );
    }
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...rows,
    "</sitemapindex>",
    "",
  ].join("\n");
}

export function sitemapXml(
  site: string | undefined,
  indexed: boolean,
  entries?: readonly SitemapEntry[],
  options?: { readonly root?: boolean; readonly now?: number },
): string {
  const rows: string[] = [];
  const now = options?.now ?? Date.now();
  if (indexed && site !== undefined) {
    const byPath = new Map<string, string | undefined>();
    if (options?.root !== false) byPath.set("/", undefined);
    for (const entry of entries ?? []) {
      if (!/^\/[!-~]*$/.test(entry.path)) continue;
      const lastmod = clampSitemapLastmod(entry.lastmod, now);
      if (!byPath.has(entry.path) || (byPath.get(entry.path) === undefined && lastmod !== undefined)) {
        byPath.set(entry.path, lastmod);
      }
    }
    for (const [p, lastmod] of byPath) {
      const loc = escapeHtml(`${site}${p}`);
      rows.push(lastmod ? `  <url><loc>${loc}</loc><lastmod>${escapeHtml(lastmod)}</lastmod></url>` : `  <url><loc>${loc}</loc></url>`);
    }
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...rows,
    "</urlset>",
    "",
  ].join("\n");
}

const LOGO = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/;

export function logoOf(dataUrl: string): { readonly type: string; readonly bytes: Uint8Array<ArrayBuffer> } | undefined {
  const match = LOGO.exec(dataUrl);
  if (match === null || match[1] === undefined || match[2] === undefined) return undefined;
  return { type: match[1], bytes: Uint8Array.from(Buffer.from(match[2], "base64")) };
}
