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

export function pathOf(uri: string | null): string | undefined {
  if (uri === null || !/^\/[!-~]*$/.test(uri)) return undefined;
  const end = uri.search(/[?#]/);
  return end === -1 ? uri : uri.slice(0, end);
}

export function headOf(card: Card | undefined, place: Place): Head {
  const name = card?.name.trim() ?? "";
  const tagline = name === "" ? "" : (card?.tagline?.trim() ?? "");
  const about = card?.about?.trim() ?? "";
  const title = place.path === "/" ? homeTitle(name, tagline) : name;
  const indexed = isIndexed(card, place.noindex);
  const tags: string[] = [];
  const meta = (attr: "name" | "property", key: string, content: string) =>
    tags.push(`<meta ${attr}="${key}" content="${escapeHtml(content)}">`);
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

export function fillPage(built: string, head: Head): string {
  const page = head.icon === undefined ? built : withIcon(built, head.icon);
  const end = HEAD_END.exec(page);
  if (end === null) return page;
  const found = TITLE.exec(page);
  const title = found !== null && found.index < end.index ? found : null;
  if (title === null) {
    const added = [...(head.title === undefined ? [] : [`<title>${escapeHtml(head.title)}</title>`]), ...head.tags];
    return page.slice(0, end.index) + added.join("") + page.slice(end.index);
  }
  const element = head.title === undefined ? title[0] : `<title>${escapeHtml(head.title)}</title>`;
  const lines = head.tags.map((tag) => `\n    ${tag}`).join("");
  return page.slice(0, title.index) + element + lines + page.slice(title.index + title[0].length);
}

export function robotsTxt(site: string | undefined, indexed: boolean): string {
  const lines = ["User-agent: *", "Allow: /"];
  if (indexed && site !== undefined) lines.push("", `Sitemap: ${site}/sitemap.xml`);
  return `${lines.join("\n")}\n`;
}

export function sitemapXml(site: string | undefined, indexed: boolean): string {
  const urls = indexed && site !== undefined ? [`${site}/`] : [];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls.map((url) => `  <url><loc>${escapeHtml(url)}</loc></url>`),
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
