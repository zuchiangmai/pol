// What search engines and link previews read of the city's site (zumind 0173), worked out from the city's card and
// where the site is. Pure: nothing here reads a file, the clock or the card; the row (index.ts) does, and passes them in.
//
// The head of the built page gets the city's name as its title and as og:site_name and og:title, the card's
// description (about) as its description, the card's logo as og:image, the page's address as og:url; on the city's
// home page only, a canonical link to the site's root and a schema.org WebSite (name, url), from which a search
// engine takes the site's name. A card off the public list (listed: false, 大使馆's 公开本城), or a deployment
// that says noindex (the previews), adds robots noindex. A logo a search engine takes as a site's icon (a square PNG or
// JPEG, @pol/contract/logo) is the page's icon on every page: the built page's <link rel="icon"> points to it
// (zumind 0180). Every other byte of the page stays as it was built: its scripts, its preloads, its inline style, and
// its icon when the card has no such logo.
//
// A card's tagline (zumind 0180) follows the name on the home page's title and og:title only ("name · tagline",
// @pol/contract/routes homeTitle); the site's name (og:site_name, WebSite's name) is the name alone.
//
// og:site_name is also what the page itself reads: present, the head was filled here and its title is the city's
// name, which the landing leaves (packages/landing l10n.ts) and the layout keeps while it does not know the city's
// name itself (packages/client/ui-layout client/index.ts). So og:site_name is written exactly when the title is. The
// tagline reaches the page the same way, on every page: <meta name="pol:tagline">, written with og:site_name when
// the card has a tagline, so the layout titles the home page as the host does even after a move from another page.

import type { IconType } from "@pol/contract/logo";
import { homeTitle } from "@pol/contract/routes";

/** What of the city's card (pol/city, packages/host cities.ts) the head is made from. */
export interface Card {
  readonly name: string;
  /** What follows the name on the home page's title; absent or empty, nothing does. */
  readonly tagline?: string;
  readonly about?: string;
  /** Off the public list; absent, the city is listed. */
  readonly listed?: false;
}

/** The city's logo where the host serves it. */
export interface Logo {
  /** Its address on the site, such as /.well-known/pol-head/logo?v=0123456789abcdef. */
  readonly path: string;
  /** Its media type when a search engine takes it as a site's icon (@pol/contract/logo); undefined when it does not. */
  readonly icon: IconType | undefined;
}

/** Where the page is, and what this deployment says of search engines. */
export interface Place {
  /** The site's origin, such as https://zuchiangmai.com; undefined when the host is not told it. */
  readonly site: string | undefined;
  /** The path the page was asked at, without its query, such as "/" or "/@logan"; undefined when nobody said. */
  readonly path: string | undefined;
  /** The city's logo; undefined when the card has none. */
  readonly logo: Logo | undefined;
  /** Off search engines whatever the card says. */
  readonly noindex: boolean;
}

/** What goes into the built page's head. */
export interface Head {
  /** The page's title; undefined leaves the built page's own. */
  readonly title: string | undefined;
  /** Elements added to the head, each whole. */
  readonly tags: readonly string[];
  /** Where the page's icon link points, and the picture's type; undefined leaves the built page's icon. */
  readonly icon: { readonly href: string; readonly type: IconType } | undefined;
  /** Whether search engines may index the page. */
  readonly indexed: boolean;
}

const ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Text made safe for HTML or XML, in an element or in a quoted attribute. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

/** A JSON-LD block's text: JSON, with every "<" written as the six characters \u003c, so that nothing in it can close the script. */
export function jsonLd(value: object): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

/** Whether search engines may index the site: the card is listed and the deployment does not say noindex. */
export function isIndexed(card: Card | undefined, noindex: boolean): boolean {
  return card?.listed !== false && !noindex;
}

/** The origin of a site address (the cities row's `endpoint`), or undefined when there is none or it is no URL. */
export function siteOf(endpoint: string | undefined): string | undefined {
  if (endpoint === undefined) return undefined;
  try {
    const { origin } = new URL(endpoint);
    return origin === "null" ? undefined : origin;
  } catch {
    return undefined;
  }
}

/**
 * The path of the address the page was asked at, from what nginx passes (X-Original-URI, its $request_uri): up to
 * the query. Undefined when nothing was passed, or when it is not a path of printable ASCII, as a request line is.
 */
export function pathOf(uri: string | null): string | undefined {
  if (uri === null || !/^\/[!-~]*$/.test(uri)) return undefined;
  const end = uri.search(/[?#]/);
  return end === -1 ? uri : uri.slice(0, end);
}

/** The head of the city's page, from its card and where the page is. */
export function headOf(card: Card | undefined, place: Place): Head {
  const name = card?.name.trim() ?? "";
  const tagline = name === "" ? "" : (card?.tagline?.trim() ?? "");
  const about = card?.about?.trim() ?? "";
  // The home page's title has the tagline after the name; every other page's is the name.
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

/** Whether a <link> element is the page's icon: its rel names "icon" (so does "shortcut icon"; apple-touch-icon does not). */
function isIconLink(tag: string): boolean {
  const rel = /\srel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag);
  const value = rel?.[1] ?? rel?.[2] ?? rel?.[3] ?? "";
  return value.toLowerCase().split(/\s+/).includes("icon");
}

/** The page with the first icon link of its head pointing to `icon`, of its type; every other byte as it was. */
function withIcon(page: string, icon: NonNullable<Head["icon"]>): string {
  const end = HEAD_END.exec(page)?.index ?? 0;
  for (const link of page.matchAll(LINK)) {
    if (link.index >= end) break;
    if (!isIconLink(link[0])) continue;
    const attrs = `href="${escapeHtml(icon.href)}" type="${icon.type}"`;
    const typeless = link[0].replace(ATTR("type"), "");
    const pointed = ATTR("href").test(typeless)
      ? typeless.replace(ATTR("href"), `$1${attrs}`)
      : typeless.replace(/^<link\b/i, `<link ${attrs}`);
    return page.slice(0, link.index) + pointed + page.slice(link.index + link[0].length);
  }
  return page;
}

/** Whether a page has a head to fill: the plugin refuses a page without one when it loads. */
export function hasHead(page: string): boolean {
  return HEAD_END.test(page);
}

/**
 * The built page with its head filled: the title of the head replaced, and the tags right after it (or, with no
 * title, before </head>), each on a line of its own; with an icon, the head's icon link pointing to it. Nothing else
 * of the page changes; a page with no </head> is given back as it is.
 */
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

/** /robots.txt: everything may be fetched (a page kept from crawlers is a noindex never read), and the sitemap. */
export function robotsTxt(site: string | undefined, indexed: boolean): string {
  const lines = ["User-agent: *", "Allow: /"];
  if (indexed && site !== undefined) lines.push("", `Sitemap: ${site}/sitemap.xml`);
  return `${lines.join("\n")}\n`;
}

/** /sitemap.xml: the city's home page, or no address at all when the site is off search engines. */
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

/** A card's logo is a data: URL of one of these (packages/host cities.ts, LOGO). */
const LOGO = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/;

/** The picture a card's logo holds, its media type and bytes; undefined when it is not one a card takes. */
export function logoOf(dataUrl: string): { readonly type: string; readonly bytes: Uint8Array<ArrayBuffer> } | undefined {
  const match = LOGO.exec(dataUrl);
  if (match === null || match[1] === undefined || match[2] === undefined) return undefined;
  return { type: match[1], bytes: Uint8Array.from(Buffer.from(match[2], "base64")) };
}
