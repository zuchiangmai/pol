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

export interface PagePreview {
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
  readonly jsonLd?: readonly Record<string, unknown>[];
}

declare module "cordis" {
  interface Events {
    "head/preview"(path: string, options?: { readonly lang?: string }): Promise<PagePreview | undefined>;
    "head/sitemap"(): Promise<readonly SitemapEntry[] | undefined>;
  }
}

export interface Place {
  readonly site: string | undefined;
  readonly path: string | undefined;
  readonly logo: Logo | undefined;
  readonly noindex: boolean;
}

export interface Head {
  readonly title: string | undefined;
  readonly tags: readonly string[];
  readonly icon: { readonly href: string; readonly type: IconType } | undefined;
  readonly indexed: boolean;
  readonly personal?: boolean;
  readonly lang?: string;
  readonly bodyHtml?: string;
}

const ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

export function jsonLd(value: object): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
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
  return lang !== null && BCP47_LANG.test(lang) ? lang : undefined;
}

export function headOf(card: Card | undefined, place: Place, preview?: PagePreview): Head {
  const name = card?.name.trim() ?? "";
  const tagline = name === "" ? "" : (card?.tagline?.trim() ?? "");
  const about = card?.about?.trim() ?? "";
  const title = place.path === "/" ? homeTitle(name, tagline) : name;
  const indexed = isIndexed(card, place.noindex || preview?.noindex === true);
  const lang = preview?.lang && BCP47_LANG.test(preview.lang) ? preview.lang : undefined;
  const bodyHtml = preview?.bodyHtml ? preview.bodyHtml : undefined;
  const tags: string[] = [];
  const meta = (attr: "name" | "property", key: string, content: string) =>
    tags.push(`<meta ${attr}="${key}" content="${escapeHtml(content)}">`);
  const appendPreviewExtras = (p: PagePreview) => {
    meta("name", "generator", "Pol");
    if (place.site && p.alternates && p.alternates.length > 0) {
      for (const alt of p.alternates) {
        if ((alt.hreflang === "x-default" || BCP47_LANG.test(alt.hreflang)) && alt.path.startsWith("/")) {
          tags.push(`<link rel="alternate" hreflang="${escapeHtml(alt.hreflang)}" href="${escapeHtml(place.site + alt.path)}">`);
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
    };
  }
  if (preview) {
    const keepHome = preview.keepHomeTitle === true;
    const homeHeading = homeTitle(name, tagline);
    const pageTitle = keepHome ? (name === "" ? undefined : homeHeading) : name === "" ? preview.title : `${preview.title} · ${name}`;
    const ogTitle = keepHome ? homeHeading : preview.title;
    const canonicalPath = preview.canonicalPath ?? place.path;
    if (!indexed) meta("name", "robots", "noindex");
    if (name !== "") meta("property", "og:site_name", name);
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
    const img = preview.image ?? (place.logo ? { path: place.logo.path, wide: false } : undefined);
    if (place.site && img) {
      meta("property", "og:image", place.site + img.path);
      meta("name", "twitter:image", place.site + img.path);
    }
    meta("name", "twitter:card", preview.image?.wide && place.site ? "summary_large_image" : "summary");
    appendPreviewExtras(preview);
    const icon = place.logo?.icon === undefined ? undefined : { href: place.logo.path, type: place.logo.icon };
    return { title: pageTitle, tags, icon, indexed, ...(lang ? { lang } : {}), ...(bodyHtml ? { bodyHtml } : {}) };
  }
  if (about !== "") meta("name", "description", about);
  if (!indexed) meta("name", "robots", "noindex");
  if (name !== "") {
    meta("property", "og:site_name", name);
    meta("property", "og:title", title);
  }
  if (tagline !== "") meta("name", "pol:tagline", tagline);
  if (about !== "") meta("property", "og:description", about);
  meta("property", "og:type", "website");
  if (place.site !== undefined && place.path !== undefined) meta("property", "og:url", place.site + place.path);
  if (place.logo !== undefined && place.site !== undefined) meta("property", "og:image", place.site + place.logo.path);
  meta("name", "twitter:card", "summary");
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
  return { title: name === "" ? undefined : title, tags, icon, indexed };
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
  /\b(?:Reflectionbot|GPTBot|OAI-SearchBot|ChatGPT-User|ClaudeBot|Claude-Web|anthropic-ai|Bytespider|CCBot|PerplexityBot|Perplexity-User|Amazonbot|Meta-ExternalAgent|Meta-ExternalFetcher|FacebookBot|facebookexternalhit|Facebot|Twitterbot|Slackbot|Slack-ImgProxy|TelegramBot|Discordbot|LinkedInBot|WhatsApp|Pinterestbot|Embedly)\b/i;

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

const SSR_STYLE =
  '<style data-pol-ssr="1">[data-pol-ssr="1"]{max-width:44rem;margin:0 auto;padding:24px 20px 64px;color:#14202B;font:16px/1.65 system-ui,-apple-system,sans-serif;overflow-wrap:anywhere}[data-pol-ssr="1"] a{color:#23614F}[data-pol-ssr="1"] nav ol,[data-pol-ssr="1"] nav ul{display:flex;flex-wrap:wrap;gap:8px;list-style:none;padding:0;margin:0 0 16px;font-size:14px}[data-pol-ssr="1"] figure{margin:20px 0}[data-pol-ssr="1"] img{max-width:100%;height:auto;border-radius:8px}[data-pol-ssr="1"] blockquote{margin:16px 0;padding-left:14px;border-left:3px solid #23614F}@media(prefers-color-scheme:dark){html:not([data-theme="light"]) [data-pol-ssr="1"]{color:#E6EDF3}html:not([data-theme="light"]) [data-pol-ssr="1"] a{color:#87D6BB}html:not([data-theme="light"]) [data-pol-ssr="1"] blockquote{border-left-color:#87D6BB}}[data-pol-ready="1"] [data-pol-ssr="1"]{display:none}</style>';
const APP_MAIN = /(<main\b[^>]*\sid\s*=\s*(?:"app"|'app'|app(?=\s|>))[^>]*>)\s*(<\/main>)/i;
const HTML_OPEN = /<html\b[^>]*>/i;

function withHtmlLang(page: string, lang: string): string {
  return page.replace(HTML_OPEN, (tag) =>
    ATTR("lang").test(tag)
      ? tag.replace(ATTR("lang"), (_, ws: string) => `${ws}lang="${escapeHtml(lang)}"`)
      : tag.replace(/^<html\b/i, () => `<html lang="${escapeHtml(lang)}"`),
  );
}

export function fillPage(built: string, head: Head): string {
  let page = head.personal ? withPersonalHead(built, head) : head.icon === undefined ? built : withIcon(built, head.icon);
  if (head.lang && BCP47_LANG.test(head.lang)) page = withHtmlLang(page, head.lang);
  const end = HEAD_END.exec(page);
  if (end === null) return page;
  const hasBody = head.bodyHtml !== undefined && head.bodyHtml !== "";
  const tags = hasBody ? [...head.tags, SSR_STYLE] : head.tags;
  const found = TITLE.exec(page);
  const title = found !== null && found.index < end.index ? found : null;
  let filled: string;
  if (title === null) {
    const added = [...(head.title === undefined ? [] : [`<title>${escapeHtml(head.title)}</title>`]), ...tags];
    filled = page.slice(0, end.index) + added.join("") + page.slice(end.index);
  } else {
    const element = head.title === undefined ? title[0] : `<title>${escapeHtml(head.title)}</title>`;
    const lines = tags.map((tag) => `\n    ${tag}`).join("");
    filled = page.slice(0, title.index) + element + lines + page.slice(title.index + title[0].length);
  }
  if (hasBody) {
    filled = filled.replace(
      APP_MAIN,
      (_, open: string, close: string) => `${open}<article data-pol-ssr="1">${head.bodyHtml}</article>${close}`,
    );
  }
  return filled;
}

export function robotsTxt(site: string | undefined, indexed: boolean): string {
  const lines = [
    "User-agent: *",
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

const ISO_LASTMOD = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/;

export function sitemapXml(site: string | undefined, indexed: boolean, entries?: readonly SitemapEntry[]): string {
  const rows: string[] = [];
  if (indexed && site !== undefined) {
    const byPath = new Map<string, string | undefined>();
    byPath.set("/", undefined);
    for (const entry of entries ?? []) {
      if (!/^\/[!-~]*$/.test(entry.path)) continue;
      const lastmod = entry.lastmod && ISO_LASTMOD.test(entry.lastmod) ? entry.lastmod : undefined;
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
