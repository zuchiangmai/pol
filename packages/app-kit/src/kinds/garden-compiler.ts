import { titleSlug } from "@pol/contract/routes";
import { sha256, toHex, utf8 } from "@pol/zu";
import { decodeHTML, decodeHTMLAttribute } from "entities";
import Mustache from "mustache";
import { type DocumentNode, ELEMENT_NODE, type ElementNode, type Node, parse, renderSync, TEXT_NODE, walkSync } from "ultrahtml";
import {
  type AllocatedGardenSiteSlugs,
  allocateGardenSiteSlugs,
  buildGardenPostClass,
  type GardenPageSlugCandidate,
  type GardenSetSlugCandidate,
  type GardenWorkSlugCandidate,
  PROTECTED_GARDEN_SLUGS,
  type ResolvedGardenTag,
  resolveGardenWorkTags,
  transliterateGardenSlug,
} from "./garden-slug.ts";
import { compileManuscript, type Manuscript, type ManuscriptPara, publicationBlocks, publicationBody } from "./manuscript.ts";
import { type CardLink, resolveCardContacts, SITE_NAME } from "./site.ts";

const UTF8_ENC = new TextEncoder();
const PROTECTED_SLUG_SET: ReadonlySet<string> = new Set(PROTECTED_GARDEN_SLUGS);
const BCP47_LANG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;
const DIRECT_IMAGE_CID = /^(?:baf[ky][a-z0-9_-]{6,200}|Qm[1-9A-HJ-NP-Za-km-z]{44})$/i;
const MAX_LLMS_TXT_BYTES = 50 * 1024;
const MAX_LLMS_FULL_BYTES = 5 * 1024 * 1024;
const MAX_FEED_ITEMS = 50;
const MAX_SAME_AS_ITEMS = 24;
const EPOCH_ISO = "1970-01-01T00:00:00.000Z";

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

const EXTERNAL_PROFILE_HOST =
  /(?:^|\.)(?:github\.com|x\.com|twitter\.com|linkedin\.com|bsky\.app|substack\.com|medium\.com|youtube\.com|orcid\.org|scholar\.google\.com|t\.me|telegram\.me|instagram\.com|threads\.net|farcaster\.xyz|warpcast\.com|mastodon\.social)$/i;

const BOILERPLATE_HOST =
  /(?:^|\.)(?:fonts\.googleapis\.com|fonts\.gstatic\.com|schema\.org|w3\.org|creativecommons\.org|unpkg\.com|jsdelivr\.net|cloudflare\.com|wa\.me|whatsapp\.com)$/i;

const IGNORED_TEXT_TAGS = new Set([
  "head",
  "script",
  "style",
  "svg",
  "noscript",
  "template",
  "iframe",
  "canvas",
  "audio",
  "video",
  "object",
  "embed",
]);

/** Deterministic `1200x630` Open Graph card render specification for imageless personal site pages. */
export interface GardenOgCardSpec {
  readonly handle: string;
  readonly slug: string;
  readonly hash16: string;
  readonly path: string;
  readonly siteName: string;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly tagLabel?: string | undefined;
  readonly bg: string;
  readonly ink: string;
  readonly accent: string;
}

/** Normalized credit actor displayed on a compiled personal Garden work. */
export interface GardenCreditActor {
  readonly roleKind: "author" | "speaker" | "editor" | "other";
  readonly roleLabel: string;
  readonly name: string;
  readonly did?: string | undefined;
  readonly handle?: string | undefined;
  readonly url?: string | undefined;
  readonly entityType: "Person" | "Organization";
}

/** Single language edition input for a synced `Article` or `Recap` on a personal Garden site. */
export interface GardenWorkEditionInput {
  readonly lang: string;
  readonly isDefault: boolean;
  readonly cid: string;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly about?: string | undefined;
  readonly publishedAt: number;
  readonly updatedAt: number;
  readonly credits: readonly GardenCreditActor[];
  readonly creditText?: string | undefined;
  readonly pages?: number | undefined;
  readonly photoCids?: ReadonlyMap<string, string> | Readonly<Record<string, string>> | undefined;
  readonly slideCids?: ReadonlyMap<number, string> | undefined;
  readonly manuscript?: Manuscript | undefined;
}

/** Cover or inline figure image metadata on a personal Garden work. */
export interface GardenImageMeta {
  readonly src: string;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly mime?: string | undefined;
  readonly alt?: string | undefined;
}

/** Synced `Article` or `Recap` input compiled into a personal Garden site. */
export interface GardenWorkInput {
  readonly workRef: string;
  readonly workKind: "article" | "recap";
  readonly shortCode?: string | undefined;
  readonly archiveSlug?: string | undefined;
  readonly legacyArticleSlug?: string | undefined;
  readonly publishedAt: number;
  readonly updatedAt: number;
  readonly tieBreaker?: string | undefined;
  readonly soleOwnerAuthor: boolean;
  readonly explicitSlug?: string | undefined;
  readonly lockedSlug?: string | undefined;
  readonly prevSlugs?: readonly string[] | undefined;
  readonly ownerTags?: readonly string[] | undefined;
  readonly hidden?: boolean | undefined;
  readonly cover?: GardenImageMeta | undefined;
  readonly event?:
    | {
        readonly title: string;
        readonly path: string;
        readonly start: number;
        readonly end?: number | undefined;
        readonly tz?: string | undefined;
        readonly place?: string | undefined;
      }
    | undefined;
  readonly editions: readonly GardenWorkEditionInput[];
}

/** Evergreen `Page` (`site/page` or `pages/*.html`) compiled at flat 1-level `/@<handle>/<slug>`. */
export interface GardenEvergreenPageInput {
  readonly key: string;
  readonly title: string;
  readonly summary?: string | undefined;
  readonly markdown?: string | undefined;
  readonly html?: string | undefined;
  readonly explicitSlug?: string | undefined;
  readonly prevSlugs?: readonly string[] | undefined;
  readonly order?: number | undefined;
  readonly at?: number | undefined;
  readonly updatedAt?: number | undefined;
  readonly home?: boolean | undefined;
  readonly cover?: GardenImageMeta | undefined;
  readonly ogType?: "website" | "article" | undefined;
}

/** Ordered `Set` (`site/curation` + optional live `arc/channel` expansion) compiled at `/@<handle>/<set-slug>`. */
export interface GardenSetInput {
  readonly key: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly explicitSlug?: string | undefined;
  readonly prevSlugs?: readonly string[] | undefined;
  readonly workRefs?: readonly string[] | undefined;
  readonly externalItems?:
    | readonly {
        readonly title: string;
        readonly url?: string | undefined;
        readonly meta?: string | undefined;
      }[]
    | undefined;
  readonly order?: number | undefined;
  readonly at?: number | undefined;
  readonly updatedAt?: number | undefined;
  readonly enabled?: boolean | undefined;
}

/** Event entry displayed in the creator's events section. */
export interface GardenEventInput {
  readonly ref: string;
  readonly slug: string;
  readonly path: string;
  readonly title: string;
  readonly about?: string | undefined;
  readonly note?: string | undefined;
  readonly start: number;
  readonly end: number;
  readonly tz?: string | undefined;
  readonly place?: string | undefined;
  readonly allDay?: boolean | undefined;
  readonly ended?: boolean | undefined;
  readonly recapSlug?: string | undefined;
}

/** Static asset file entry included in a personal site's template bundle. */
export interface GardenThemeStaticAsset {
  readonly bytes: Uint8Array;
  readonly mime: string;
}

/** 4-file pure static theme bundle or existing stored `site/index` HTML tree. */
export interface GardenStaticThemeInput {
  readonly bg?: string | undefined;
  readonly ink?: string | undefined;
  readonly accent?: string | undefined;
  readonly homeTemplate?: string | undefined;
  readonly postTemplate?: string | undefined;
  readonly pageTemplate?: string | undefined;
  readonly tagTemplate?: string | undefined;
  readonly legacyStaticHtml?: string | undefined;
  readonly staticFiles?: Readonly<Record<string, GardenThemeStaticAsset>> | ReadonlyMap<string, GardenThemeStaticAsset> | undefined;
}

/** Content-addressed cached render output for one `(editionCid, designHash, siteOrigin)` tuple. */
export interface CachedRenderedEdition {
  readonly bodyHtml: string;
  readonly bodyMarkdown: string;
  readonly plainExcerpt50: string;
  readonly firstImage?: GardenImageMeta | undefined;
  readonly manuscriptTitle?: string | undefined;
  readonly manuscriptSubtitle?: string | undefined;
  readonly manuscriptLead?: string | undefined;
}

/** Cached compiled files and OG specs for one unchanged work. */
export interface CachedCompiledWorkFiles {
  readonly files: ReadonlyArray<readonly [string, CompiledStaticAsset]>;
  readonly queryVariants: ReadonlyArray<readonly [string, CompiledStaticAsset]>;
  readonly ogCards?: ReadonlyArray<readonly [string, GardenOgCardSpec]> | undefined;
}

/** Alias for `CachedCompiledWorkFiles` used by incremental host caches. */
export type CachedCompiledWorkPages = CachedCompiledWorkFiles;

/** Minimal `Map`-compatible cache contract accepted by `compilePersonalStaticSite`. */
export interface GardenCacheMap<K, V> {
  get(key: K): V | undefined;
  set(key: K, value: V): unknown;
}

/** Complete pure input to `compilePersonalStaticSite`. */
export interface CompilePersonalSiteInput {
  readonly handle: string;
  readonly did: string;
  readonly siteOrigin?: string | undefined;
  readonly cityName?: string | undefined;
  readonly unclaimedSeat?: boolean | undefined;
  readonly noindex?: boolean | undefined;
  readonly postsPerPage?: number | undefined;
  readonly profile: {
    readonly name: string;
    readonly bio?: string | undefined;
    readonly kicker?: string | undefined;
    readonly direction?: string | undefined;
    readonly lang?: string | undefined;
    readonly avatarSrc?: string | undefined;
    readonly avatarWidth?: number | undefined;
    readonly avatarHeight?: number | undefined;
    readonly cover?: GardenImageMeta | undefined;
    readonly links?: readonly CardLink[] | undefined;
  };
  readonly theme?: GardenStaticThemeInput | undefined;
  readonly pages?: readonly GardenEvergreenPageInput[] | undefined;
  readonly sets?: readonly GardenSetInput[] | undefined;
  readonly works?: readonly GardenWorkInput[] | undefined;
  readonly events?: readonly GardenEventInput[] | undefined;
  readonly editionCache?: GardenCacheMap<string, CachedRenderedEdition> | undefined;
  readonly workPageCache?: GardenCacheMap<string, CachedCompiledWorkFiles> | undefined;
  readonly ogCardCache?: GardenCacheMap<string, Uint8Array> | undefined;
  readonly loadManuscript?: ((cid: string, maxPages?: number) => Promise<Manuscript | undefined> | Manuscript | undefined) | undefined;
  readonly renderOgPng?: ((spec: GardenOgCardSpec) => Promise<Uint8Array | undefined> | Uint8Array | undefined) | undefined;
}

/** Materialized file in a compiled personal static website tree. */
export interface CompiledStaticAsset {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly etag: string;
  readonly immutable?: boolean | undefined;
}

/** Full materialized output of `compilePersonalStaticSite`. */
export interface CompiledPersonalStaticSite {
  readonly handle: string;
  readonly did: string;
  readonly unclaimedSeat: boolean;
  readonly noindex: boolean;
  readonly designHash: string;
  readonly lastmod?: string | undefined;
  readonly allocated: AllocatedGardenSiteSlugs;
  readonly files: ReadonlyMap<string, CompiledStaticAsset>;
  readonly queryVariants: ReadonlyMap<string, CompiledStaticAsset>;
  readonly redirects: ReadonlyMap<string, string>;
  readonly ogCards: ReadonlyMap<string, GardenOgCardSpec>;
  readonly publicTags: readonly ResolvedGardenTag[];
}

/** Built-in clean 4-file static theme palette preset. */
export interface DefaultGardenThemePreset {
  readonly id: string;
  readonly label: string;
  readonly bg: string;
  readonly ink: string;
  readonly accent: string;
  readonly dark: boolean;
}

/** Built-in clean 4-file static theme presets (`home.html`, `post.html`, `page.html`, `tag.html`). */
export const DEFAULT_GARDEN_THEME_STYLES: readonly DefaultGardenThemePreset[] = [
  { id: "letter", label: "Warm Stationery", bg: "#faf8f4", ink: "#1f1d1a", accent: "#2f6f55", dark: false },
  { id: "folio", label: "River Scroll", bg: "#f5f1e6", ink: "#231f1a", accent: "#a6402c", dark: false },
  { id: "atelier", label: "Field Notebook", bg: "#f7f8f5", ink: "#18201c", accent: "#1f5f8b", dark: false },
  { id: "nocturne", label: "Quiet Nocturne", bg: "#141618", ink: "#ece9e2", accent: "#d49b54", dark: true },
] as const;

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] ?? ch);
}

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

function escapeJsonLd(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

function escapeMdLabel(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/([[\]\\])/g, "\\$1");
}

function yamlScalar(value: string): string {
  return JSON.stringify(value.replace(/\s+/g, " ").trim());
}

function utf8ByteLength(text: string): number {
  return UTF8_ENC.encode(text).byteLength;
}

function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (utf8ByteLength(text) <= maxBytes) return text;
  let out = "";
  let used = 0;
  for (const ch of text) {
    const len = UTF8_ENC.encode(ch).byteLength;
    if (used + len > maxBytes) break;
    out += ch;
    used += len;
  }
  return out;
}

function isoDateOf(ms: number | undefined): string | undefined {
  return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : undefined;
}

function rfc2822DateOf(ms: number | undefined): string {
  return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? new Date(ms).toUTCString() : new Date(0).toUTCString();
}

function formatYmd(ms: number | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "";
  return new Date(ms).toISOString().slice(0, 10);
}

function cleanColor(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim() ?? "";
  return /^#[0-9a-fA-F]{3,8}$/.test(trimmed) ? trimmed : fallback;
}

function isDarkHex(hex: string): boolean {
  const raw = hex.replace(/^#/, "");
  const full = raw.length === 3 ? `${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}` : raw.length >= 6 ? raw.slice(0, 6) : "faf8f4";
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return false;
  return 0.299 * r + 0.587 * g + 0.114 * b < 128;
}

function first50WordsExcerpt(plainText: string): string {
  const cleaned = plainText.replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  const tokens = cleaned.split(" ").filter(Boolean);
  const hasCjk = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/u.test(cleaned);
  if (!hasCjk) {
    if (tokens.length <= 50) return cleaned;
    return `${tokens.slice(0, 50).join(" ")}…`;
  }
  let units = 0;
  let out = "";
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i] ?? "";
    if (/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/u.test(ch)) {
      units += 0.35;
    } else if (/\s/.test(ch)) {
      units += 1;
    }
    if (units >= 50) {
      return `${out.trimEnd()}…`;
    }
    out += ch;
  }
  return out.trim();
}

function lookupPhotoCid(
  photoCids: ReadonlyMap<string, string> | Readonly<Record<string, string>> | undefined,
  key: string,
): string | undefined {
  if (!photoCids) return undefined;
  if (photoCids instanceof Map) return photoCids.get(key);
  const mapLike = photoCids as { readonly get?: (k: string) => string | undefined };
  if (typeof mapLike.get === "function") return mapLike.get(key);
  const rec = photoCids as Readonly<Record<string, string>>;
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

function absolutizeRelativeHrefs(html: string, base: string): string {
  if (!base) return html;
  const escapedBase = escapeHtml(base);
  return html.replace(/\bhref="\/(?!\/)/g, `href="${escapedBase}/`);
}

function resolveParaImageSrc(
  p: Pick<ManuscriptPara, "cid" | "photo" | "slide">,
  photoCids: ReadonlyMap<string, string> | Readonly<Record<string, string>> | undefined,
  slideCids: ReadonlyMap<number, string> | undefined,
  base: string,
): string | undefined {
  const cid =
    p.cid ??
    (p.photo ? (lookupPhotoCid(photoCids, p.photo) ?? (DIRECT_IMAGE_CID.test(p.photo) ? p.photo : undefined)) : undefined) ??
    (p.slide ? slideCids?.get(p.slide) : undefined);
  return cid ? `${base}/.well-known/rasl/${cid}` : undefined;
}

function renderManuscriptToHtmlAndExcerpt(
  manuscript: Manuscript,
  options: {
    readonly siteOrigin: string;
    readonly photoCids?: ReadonlyMap<string, string> | Readonly<Record<string, string>> | undefined;
    readonly slideCids?: ReadonlyMap<number, string> | undefined;
  },
): {
  readonly html: string;
  readonly plainText: string;
  readonly firstImage?: GardenImageMeta | undefined;
} {
  const parts: string[] = [];
  const plainPieces: string[] = [];
  const headingFallbacks: string[] = [];
  let firstImage: GardenImageMeta | undefined;
  const base = options.siteOrigin.replace(/\/+$/, "");

  for (const block of publicationBlocks(manuscript)) {
    if (block.kind === "heading") {
      const tag = block.level === 3 ? "h3" : "h2";
      const heading = (block.text ?? "").trim();
      if (heading) {
        parts.push(`<${tag}>${escapeHtml(heading)}</${tag}>`);
        headingFallbacks.push(heading);
      }
      continue;
    }
    if (block.kind === "quote") {
      const rawText = (block.text ?? "").trim();
      if (rawText) plainPieces.push(rawText);
      const rawBody = block.html ? absolutizeRelativeHrefs(block.html, base) : escapeHtml(rawText);
      if (!rawBody) continue;
      const cite = block.cite ? `<cite>${escapeHtml(block.cite)}</cite>` : "";
      parts.push(`<blockquote><p>${rawBody}</p>${cite}</blockquote>`);
      continue;
    }
    if (block.kind === "image") {
      const resolvedSrc = resolveParaImageSrc(block, options.photoCids, options.slideCids, base);
      if (resolvedSrc) {
        const rawCaption = (block.caption ?? "").trim();
        const alt = (block.alt ?? "").trim() || rawCaption;
        if (!firstImage) {
          firstImage = {
            src: resolvedSrc,
            ...(block.w && block.w > 0 ? { width: block.w } : {}),
            ...(block.h && block.h > 0 ? { height: block.h } : {}),
            ...(block.mime ? { mime: block.mime } : {}),
            ...(alt ? { alt } : {}),
          };
        }
        parts.push(
          `<figure><img src="${escapeHtml(resolvedSrc)}" alt="${escapeHtml(alt)}" loading="lazy" />${rawCaption ? `<figcaption>${escapeHtml(rawCaption)}</figcaption>` : ""}</figure>`,
        );
        continue;
      }
      const caption = (block.caption ?? "").trim() || (block.slide ? `Slide ${block.slide}` : "");
      if (caption) parts.push(`<figure><figcaption>${escapeHtml(caption)}</figcaption></figure>`);
      continue;
    }
    const rawText = (block.text ?? "").trim();
    if (rawText) plainPieces.push(rawText);
    if (block.html && (block.html.startsWith("<ul>") || block.html.startsWith("<ol>"))) {
      parts.push(absolutizeRelativeHrefs(block.html, base));
      continue;
    }
    const body = block.html ? absolutizeRelativeHrefs(block.html, base) : escapeHtml(rawText);
    if (body) parts.push(`<p>${body}</p>`);
  }

  return {
    html: parts.join(""),
    plainText: (plainPieces.length > 0 ? plainPieces : headingFallbacks).join(" "),
    ...(firstImage ? { firstImage } : {}),
  };
}

function parseExternalProfileUrl(raw: string, siteOrigin: string | undefined, requireKnownOrRoot: boolean): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2000 || !/^https?:\/\//i.test(trimmed)) return undefined;
  try {
    const u = new URL(trimmed);
    if ((u.protocol !== "https:" && u.protocol !== "http:") || !u.hostname || u.username || u.password) return undefined;
    if (siteOrigin && u.origin === siteOrigin) return undefined;
    if (BOILERPLATE_HOST.test(u.hostname)) return undefined;
    if (!requireKnownOrRoot) return u.href;
    if (EXTERNAL_PROFILE_HOST.test(u.hostname)) return u.href;
    if (!/\.(?:css|js|mjs|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|pdf|zip|mp3|mp4)$/i.test(u.pathname)) return u.href;
    return undefined;
  } catch {
    return undefined;
  }
}

function collectSameAsUrls(
  links: readonly CardLink[] | undefined,
  htmlSameAs: readonly string[],
  siteOrigin: string | undefined,
): readonly string[] {
  const out = new Set<string>();
  for (const raw of links ?? []) {
    if (out.size >= MAX_SAME_AS_ITEMS) break;
    const url = raw.url.trim();
    const kind = raw.kind ?? "";
    const val = (raw.value ?? "").trim().replace(/^@+/, "");
    if (url) {
      const parsed = parseExternalProfileUrl(url, siteOrigin, false);
      if (parsed) out.add(parsed);
    } else if (kind === "github" && /^[A-Za-z0-9_.-]{1,64}$/.test(val)) {
      out.add(`https://github.com/${val}`);
    } else if (kind === "x" && /^[A-Za-z0-9_.-]{1,64}$/.test(val)) {
      out.add(`https://x.com/${val}`);
    }
  }
  for (const u of htmlSameAs) {
    if (out.size >= MAX_SAME_AS_ITEMS) break;
    out.add(u);
  }
  return [...out];
}

function makeCompiledAsset(path: string, content: string | Uint8Array, mime: string, immutable = false): CompiledStaticAsset {
  const bytes = typeof content === "string" ? UTF8_ENC.encode(content) : content;
  const etag = `"${toHex(sha256(bytes)).slice(0, 32)}"`;
  return {
    path,
    bytes,
    mime,
    etag,
    ...(immutable ? { immutable: true } : {}),
  };
}

function rewriteSiteAssetUrl(rawUrl: string, handle: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return trimmed;
  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("mailto:") ||
    trimmed.startsWith("tel:") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/.well-known/") ||
    trimmed.startsWith(`/@${handle}/`) ||
    trimmed === `/@${handle}`
  ) {
    return trimmed;
  }
  if (trimmed === "./" || trimmed === "./index.html" || trimmed === "../index.html" || trimmed === "/index.html") {
    return `/@${handle}`;
  }
  if (trimmed.startsWith("./")) {
    return `/@${handle}/${trimmed.slice(2)}`;
  }
  if (trimmed.startsWith("../")) {
    return `/@${handle}/${trimmed.replace(/^(?:\.\.\/)+/, "")}`;
  }
  if (
    trimmed.startsWith("/") &&
    !trimmed.startsWith("/@") &&
    !trimmed.startsWith("/events/") &&
    !trimmed.startsWith("/archive/") &&
    !trimmed.startsWith("/cdn-cgi/")
  ) {
    return `/@${handle}${trimmed}`;
  }
  return trimmed;
}

function rewriteCssAssetUrls(cssText: string, handle: string): string {
  return cssText.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, quote: string, rawPath: string) => {
    const next = rewriteSiteAssetUrl(rawPath, handle);
    return next === rawPath ? full : `url(${quote}${next}${quote})`;
  });
}

export interface ExtractedLegacyDesign {
  readonly cleanedHtml: string;
  readonly lang?: string | undefined;
  readonly headAssetsHtml: string;
  readonly bg: string;
  readonly ink: string;
  readonly accent: string;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly ogImage?: string | undefined;
  readonly ogType?: "website" | "article" | undefined;
  readonly homeMarkHtml?: string | undefined;
  readonly artHtml?: string | undefined;
  readonly plainText: string;
  readonly sameAs: readonly string[];
}

function collectPlainTextFromAst(node: Node, out: string[]): void {
  if (node.type === TEXT_NODE) {
    out.push(node.value);
    return;
  }
  if (node.type !== ELEMENT_NODE) return;
  const tag = (node.name ?? "").toLowerCase();
  if (IGNORED_TEXT_TAGS.has(tag)) return;
  if (Object.hasOwn(node.attributes, "hidden") || node.attributes["aria-hidden"] === "true") return;
  for (const child of node.children) collectPlainTextFromAst(child, out);
}

/**
 * Strips legacy `[data-portfolio-bridge]` scripts and `[data-portfolio-style]` styles from an HTML document,
 * rewrites site-local asset URLs to `/@<handle>/...`, and extracts inherited visual DNA (`@font-face`, `--lib-*` CSS tokens,
 * `[data-garden-home]` mark, `template[data-garden-art]`) for static inner-page compilation.
 */
export function stripLegacyPortfolioBridge(html: string, handle: string, siteOrigin?: string): ExtractedLegacyDesign {
  const tree = parse(html);
  let lang: string | undefined;
  let bg = "#faf8f4";
  let ink = "#1f1d1a";
  let accent = "#2f6f55";
  let homeMarkHtml: string | undefined;
  let artHtml: string | undefined;
  let rawTitle = "";
  let rawHeading = "";
  let hasPortrait = false;
  const metaMap = new Map<string, string>();
  const headAssets: string[] = [];
  const sameAs = new Set<string>();

  const parseTokensFromCss = (css: string) => {
    const bgMatch =
      /--(?:lib-bg|bg)\s*:\s*(#[0-9a-fA-F]{3,8})\b/.exec(css) ?? /\bbackground(?:-color)?\s*:\s*(#[0-9a-fA-F]{3,8})\b/.exec(css);
    const inkMatch = /--(?:lib-ink|ink)\s*:\s*(#[0-9a-fA-F]{3,8})\b/.exec(css) ?? /\bcolor\s*:\s*(#[0-9a-fA-F]{3,8})\b/.exec(css);
    const accMatch = /--(?:lib-accent|accent)\s*:\s*(#[0-9a-fA-F]{3,8})\b/.exec(css);
    if (bgMatch?.[1]) bg = cleanColor(bgMatch[1], bg);
    if (inkMatch?.[1]) ink = cleanColor(inkMatch[1], ink);
    if (accMatch?.[1]) accent = cleanColor(accMatch[1], accent);
  };

  const pruneChildren = (parent: DocumentNode | ElementNode, stripButtons: boolean) => {
    parent.children = parent.children.filter((child: Node) => {
      if (child.type !== ELEMENT_NODE) return true;
      const el = child as ElementNode;
      const tag = (el.name ?? "").toLowerCase();
      const attrs = el.attributes ?? {};
      if (Object.hasOwn(attrs, "data-portfolio-bridge") || Object.hasOwn(attrs, "data-portfolio-style")) {
        return false;
      }
      if (attrs.id === "garden-portfolio-data" || (tag === "dialog" && attrs.id === "reading")) {
        return false;
      }
      if (stripButtons && tag === "button" && Object.hasOwn(attrs, "data-garden-portfolio")) {
        return false;
      }
      if (tag === "script") {
        const text = el.children
          .filter((c) => c.type === TEXT_NODE)
          .map((c) => c.value)
          .join("");
        if (text.includes("garden:portfolio") && (text.includes("MessageChannel") || text.includes("PORTFOLIO_BRIDGE"))) {
          return false;
        }
      }
      pruneChildren(el, stripButtons);
      return true;
    });
  };

  pruneChildren(tree, false);

  walkSync(tree, (node) => {
    if (node.type !== ELEMENT_NODE) return;
    const el = node as ElementNode;
    const tag = (el.name ?? "").toLowerCase();
    const attrs = el.attributes ?? {};

    if (tag === "html" && !lang && attrs.lang) {
      const candidate = decodeHTMLAttribute(attrs.lang).trim();
      if (BCP47_LANG.test(candidate)) lang = candidate;
    }

    if (tag === "meta") {
      const metaKey = (attrs.property || attrs.name || "").toLowerCase();
      if (metaKey && attrs.content && !metaMap.has(metaKey)) {
        metaMap.set(metaKey, decodeHTMLAttribute(attrs.content).replace(/\s+/g, " ").trim());
      }
      if ((metaKey === "og:image" || metaKey === "twitter:image") && attrs.content) {
        attrs.content = rewriteSiteAssetUrl(attrs.content, handle);
      }
    }

    if (tag === "title" && !rawTitle) {
      const pieces: string[] = [];
      collectPlainTextFromAst(el, pieces);
      rawTitle = decodeHTML(pieces.join(" ")).replace(/\s+/g, " ").trim();
    } else if (tag === "h1" && !rawHeading) {
      const pieces: string[] = [];
      collectPlainTextFromAst(el, pieces);
      rawHeading =
        decodeHTMLAttribute(attrs["aria-label"] ?? "")
          .replace(/\s+/g, " ")
          .trim() || decodeHTML(pieces.join(" ")).replace(/\s+/g, " ").trim();
    }

    if (tag === "img" && attrs.src) {
      const parent = el.parent as ElementNode | undefined;
      if (
        Object.hasOwn(attrs, "data-share-image") ||
        Object.hasOwn(attrs, "data-owner") ||
        /(?:^|\s)portrait(?:$|\s)/.test(attrs.class ?? "") ||
        (parent?.type === ELEMENT_NODE && /(?:^|\s)portrait(?:$|\s)/.test(parent.attributes?.class ?? ""))
      ) {
        hasPortrait = true;
      }
    }

    if (attrs.href) {
      if ((tag === "a" || tag === "link") && sameAs.size < MAX_SAME_AS_ITEMS) {
        const isRelMe = Boolean(attrs.rel && /(?:^|\s)me(?:$|\s)/i.test(attrs.rel));
        const ext = parseExternalProfileUrl(decodeHTMLAttribute(attrs.href), siteOrigin, !isRelMe);
        if (ext) sameAs.add(ext);
      }
      attrs.href = rewriteSiteAssetUrl(attrs.href, handle);
    }
    if (attrs.src) {
      attrs.src = rewriteSiteAssetUrl(attrs.src, handle);
    }
    if (attrs.poster) {
      attrs.poster = rewriteSiteAssetUrl(attrs.poster, handle);
    }

    if (tag === "style") {
      for (const child of el.children) {
        if (child.type === TEXT_NODE) {
          child.value = rewriteCssAssetUrls(child.value, handle);
          parseTokensFromCss(child.value);
        }
      }
      headAssets.push(renderSync(el));
    } else if (tag === "link" && /(?:^|\s)stylesheet(?:$|\s)/i.test(attrs.rel ?? "") && attrs.href) {
      headAssets.push(renderSync(el));
    }

    if (Object.hasOwn(attrs, "data-garden-home") && !homeMarkHtml) {
      const cloneAttrs = { ...attrs, href: `/@${handle}` };
      const cloneEl: ElementNode = { ...el, name: tag === "a" ? "a" : "a", attributes: cloneAttrs };
      homeMarkHtml = renderSync(cloneEl);
    }

    if (tag === "template" && Object.hasOwn(attrs, "data-garden-art") && !artHtml) {
      artHtml = el.children.map((c) => renderSync(c)).join("");
    }
  });

  const plainPieces: string[] = [];
  for (const child of tree.children) collectPlainTextFromAst(child, plainPieces);
  const extractedTitle =
    metaMap.get("og:title") ||
    metaMap.get("twitter:title") ||
    (hasPortrait && rawHeading && rawTitle.startsWith(`${rawHeading} · `) ? rawHeading : rawTitle) ||
    rawHeading ||
    undefined;
  const extractedDescription =
    metaMap.get("description") || metaMap.get("og:description") || metaMap.get("twitter:description") || undefined;
  const rawOgImage = metaMap.get("og:image") || metaMap.get("twitter:image");
  const extractedOgImage = rawOgImage && !rawOgImage.startsWith("data:") ? rewriteSiteAssetUrl(rawOgImage, handle) : undefined;
  const rawOgType = (metaMap.get("og:type") ?? "").toLowerCase();
  const extractedOgType: "website" | "article" | undefined =
    rawOgType === "article" ? "article" : rawOgType === "website" ? "website" : undefined;

  return {
    cleanedHtml: renderSync(tree),
    ...(lang ? { lang } : {}),
    headAssetsHtml: headAssets.join("\n"),
    bg,
    ink,
    accent,
    ...(extractedTitle ? { title: extractedTitle } : {}),
    ...(extractedDescription ? { description: extractedDescription } : {}),
    ...(extractedOgImage ? { ogImage: extractedOgImage } : {}),
    ...(extractedOgType ? { ogType: extractedOgType } : {}),
    ...(homeMarkHtml ? { homeMarkHtml } : {}),
    ...(artHtml ? { artHtml } : {}),
    plainText: decodeHTML(plainPieces.join(" ")).replace(/\s+/g, " ").trim(),
    sameAs: [...sameAs],
  };
}

/** Builds the default clean 4-file pure static Mustache templates (`home.html`, `post.html`, `page.html`, `tag.html`). */
export function buildDefaultGardenThemeTemplates(options?: {
  readonly bg?: string | undefined;
  readonly ink?: string | undefined;
  readonly accent?: string | undefined;
  readonly inheritedHeadAssetsHtml?: string | undefined;
  readonly inheritedHomeMarkHtml?: string | undefined;
  readonly inheritedArtHtml?: string | undefined;
}): {
  readonly homeTemplate: string;
  readonly postTemplate: string;
  readonly pageTemplate: string;
  readonly tagTemplate: string;
} {
  const bg = cleanColor(options?.bg, "#faf8f4");
  const ink = cleanColor(options?.ink, "#1f1d1a");
  const accent = cleanColor(options?.accent, "#2f6f55");
  const dark = isDarkHex(bg);
  const border = dark ? "rgba(255,255,255,0.14)" : "rgba(31,29,26,0.12)";
  const muted = dark ? "rgba(236,233,226,0.7)" : "rgba(31,29,26,0.65)";
  const cardBg = dark ? "rgba(255,255,255,0.04)" : "rgba(255,255,255,0.72)";
  const extraHead = options?.inheritedHeadAssetsHtml ?? "";
  const artBanner = options?.inheritedArtHtml ? `<div class="g-art" aria-hidden="true">${options.inheritedArtHtml}</div>` : "";
  const markHeader = options?.inheritedHomeMarkHtml
    ? `<div class="g-topbar">${options.inheritedHomeMarkHtml}</div>`
    : `<div class="g-topbar"><a class="g-back" data-garden-home href="{{site.homeHref}}">← {{profile.name}}</a></div>`;

  const sharedCss = `<style>
    :root {
      color-scheme: ${dark ? "dark" : "light"};
      --lib-bg: ${bg};
      --lib-ink: ${ink};
      --lib-accent: ${accent};
    }
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--lib-bg);
      color: var(--lib-ink);
      font: 16.5px/1.78 Georgia, "Noto Serif SC", "Songti SC", serif;
      -webkit-font-smoothing: antialiased;
    }
    a { color: inherit; }
    .g-shell { max-width: 760px; margin: 0 auto; padding: 48px 26px 92px; }
    .g-topbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 28px; font: 13.5px/1.4 system-ui, -apple-system, sans-serif; }
    .g-topbar a { text-decoration: none; color: inherit; opacity: 0.84; }
    .g-topbar a:hover { opacity: 1; color: var(--lib-accent); }
    .g-hero { padding-bottom: 28px; border-bottom: 1px solid ${border}; }
    .g-hero-id { display: flex; align-items: center; gap: 18px; flex-wrap: wrap; }
    .g-avatar { width: 68px; height: 68px; border-radius: 50%; object-fit: cover; border: 1px solid ${border}; flex: none; }
    .g-kicker { font: 12.5px/1.4 system-ui, -apple-system, sans-serif; color: ${muted}; margin-bottom: 6px; letter-spacing: 0.03em; }
    h1 { margin: 0; font-size: clamp(28px, 4.6vw, 42px); line-height: 1.18; font-weight: 600; }
    .g-bio { margin: 14px 0 0; font-size: 16.5px; color: ${muted}; max-width: 56ch; }
    .g-nav, .g-links, .g-tags { display: flex; flex-wrap: wrap; gap: 10px 16px; margin-top: 16px; font: 13.5px/1.4 system-ui, -apple-system, sans-serif; }
    .g-nav a, .g-links a, .g-tags a { color: var(--lib-accent); text-decoration: none; border-bottom: 1px solid ${border}; padding-bottom: 1px; }
    .g-nav a:hover, .g-links a:hover, .g-tags a:hover { border-bottom-color: var(--lib-accent); }
    .g-intro { margin-top: 28px; }
    .g-sec { margin-top: 38px; }
    .g-sec-head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; margin-bottom: 16px; padding-bottom: 8px; border-bottom: 1px solid ${border}; }
    .g-sec-head h2 { margin: 0; font-size: 17px; font-weight: 600; font-family: system-ui, -apple-system, sans-serif; }
    .g-sec-head a { font: 13px/1.4 system-ui, -apple-system, sans-serif; color: var(--lib-accent); text-decoration: none; }
    .g-list { display: grid; gap: 14px; }
    .g-card { display: block; text-decoration: none; padding: 18px 20px; border-radius: 12px; border: 1px solid ${border}; background: ${cardBg}; }
    .g-card:hover { border-color: var(--lib-accent); }
    .g-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font: 12px/1.4 ui-monospace, "SF Mono", Menlo, monospace; color: ${muted}; margin-bottom: 6px; }
    .g-badge { display: inline-block; padding: 1px 7px; border-radius: 999px; border: 1px solid ${border}; font-size: 11px; font-family: system-ui, -apple-system, sans-serif; }
    .tag-recap .g-badge-kind { color: var(--lib-accent); border-color: var(--lib-accent); }
    .featured { border-color: var(--lib-accent); }
    .g-card h3 { margin: 0 0 6px; font-size: 18px; line-height: 1.35; }
    .g-card p { margin: 0; font-size: 14.5px; color: ${muted}; }
    .g-ev-row { display: flex; justify-content: space-between; align-items: baseline; gap: 14px; flex-wrap: wrap; padding: 12px 0; border-bottom: 1px dashed ${border}; text-decoration: none; }
    .g-ev-sub { font-size: 13.5px; color: ${muted}; }
    .g-post-head { padding-bottom: 22px; margin-bottom: 28px; border-bottom: 1px solid ${border}; }
    .g-post-sub { margin: 10px 0 0; font-size: 18px; color: ${muted}; }
    .g-byline { margin-top: 12px; font: 13.5px/1.5 system-ui, -apple-system, sans-serif; color: ${muted}; }
    .g-byline a { color: var(--lib-accent); text-decoration: none; }
    .g-cover { margin: 0 0 26px; }
    .g-cover img, .g-prose img { max-width: 100%; height: auto; border-radius: 10px; display: block; }
    .g-prose h2 { font-size: 22px; line-height: 1.3; margin: 30px 0 12px; }
    .g-prose h3 { font-size: 18.5px; line-height: 1.35; margin: 24px 0 10px; }
    .g-prose p { margin: 0 0 18px; }
    .g-prose figure { margin: 24px 0; }
    .g-prose figcaption { margin-top: 8px; font: 13px/1.5 system-ui, -apple-system, sans-serif; color: ${muted}; }
    .g-prose blockquote { margin: 20px 0; padding: 4px 0 4px 16px; border-left: 3px solid var(--lib-accent); color: ${muted}; }
    .g-prose a { color: var(--lib-accent); }
    .g-event-box, .g-series-nav, .g-pager { margin-top: 36px; padding-top: 20px; border-top: 1px solid ${border}; font: 14px/1.5 system-ui, -apple-system, sans-serif; }
    .g-series-links, .g-pager { display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
    .g-series-links a, .g-pager a, .g-event-box a { color: var(--lib-accent); text-decoration: none; }
  </style>`;

  const homeTemplate = `<!doctype html>
<html lang="{{site.lang}}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  ${extraHead}
  ${sharedCss}
</head>
<body>
  <main class="g-shell">
    ${artBanner}
    <header class="g-hero">
      <div class="g-hero-id">
        {{#profile.avatarSrc}}<img class="g-avatar" data-owner src="{{&profile.avatarSrc}}" alt="{{profile.name}}" />{{/profile.avatarSrc}}
        <div>
          {{#profile.kicker}}<div class="g-kicker">{{profile.kicker}}</div>{{/profile.kicker}}
          <h1><a data-garden-home href="{{site.homeHref}}" style="text-decoration:none">{{profile.name}}</a></h1>
        </div>
      </div>
      {{#profile.bio}}<p class="g-bio">{{profile.bio}}</p>{{/profile.bio}}
      {{#hasPages}}
      <nav class="g-nav" aria-label="Pages">
        {{#pages}}<a href="{{&href}}">{{title}}</a>{{/pages}}
        {{#sets}}<a href="{{&href}}">{{title}}</a>{{/sets}}
      </nav>
      {{/hasPages}}
      {{^hasPages}}{{#hasSets}}
      <nav class="g-nav" aria-label="Series">
        {{#sets}}<a href="{{&href}}">{{title}}</a>{{/sets}}
      </nav>
      {{/hasSets}}{{/hasPages}}
      {{#hasLinks}}
      <nav class="g-links" aria-label="Links">
        {{#links}}<a href="{{&href}}" rel="me noopener noreferrer">{{label}}</a>{{/links}}
      </nav>
      {{/hasLinks}}
    </header>

    {{#homeIntroHtml}}<section class="g-intro g-prose">{{{homeIntroHtml}}}</section>{{/homeIntroHtml}}

    {{#hasFeatured}}
    <section class="g-sec" data-section="featured">
      <div class="g-sec-head"><h2>Featured</h2></div>
      <div class="g-list">
        {{#featured}}
        <a class="g-card {{postClass}}" href="{{&href}}">
          <div class="g-meta"><span class="g-badge g-badge-kind">{{kindLabel}}</span>{{#date}}<time datetime="{{publishedIso}}">{{date}}</time>{{/date}}</div>
          <h3>{{title}}</h3>
          {{#summary}}<p>{{summary}}</p>{{/summary}}
        </a>
        {{/featured}}
      </div>
    </section>
    {{/hasFeatured}}

    {{#hasPosts}}
    <section class="g-sec" data-section="posts">
      <div class="g-sec-head">
        <h2>Writing &amp; Talks</h2>
        {{#hasPublicTags}}
        <div class="g-tags" style="margin-top:0">
          {{#publicTags}}<a href="{{&href}}">{{name}}</a>{{/publicTags}}
        </div>
        {{/hasPublicTags}}
      </div>
      <div class="g-list">
        {{#posts}}
        <a class="g-card {{postClass}}" href="{{&href}}">
          <div class="g-meta"><span class="g-badge g-badge-kind">{{kindLabel}}</span>{{#date}}<time datetime="{{publishedIso}}">{{date}}</time>{{/date}}{{#eventTitle}}<span>· {{eventTitle}}</span>{{/eventTitle}}</div>
          <h3>{{title}}</h3>
          {{#summary}}<p>{{summary}}</p>{{/summary}}
        </a>
        {{/posts}}
      </div>
      {{#pagination.hasNavigation}}
      <nav class="g-pager" aria-label="Pagination">
        <span>{{#pagination.prevHref}}<a href="{{&pagination.prevHref}}">← Newer</a>{{/pagination.prevHref}}</span>
        <span>Page {{pagination.page}} of {{pagination.totalPages}}</span>
        <span>{{#pagination.nextHref}}<a href="{{&pagination.nextHref}}">Older →</a>{{/pagination.nextHref}}</span>
      </nav>
      {{/pagination.hasNavigation}}
    </section>
    {{/hasPosts}}

    {{#hasSets}}
    <section class="g-sec" data-section="sets">
      <div class="g-sec-head"><h2>Series</h2></div>
      <div class="g-list">
        {{#sets}}
        <a class="g-card" href="{{&href}}">
          <div class="g-meta"><span>{{countLabel}}</span></div>
          <h3>{{title}}</h3>
          {{#description}}<p>{{description}}</p>{{/description}}
        </a>
        {{/sets}}
      </div>
    </section>
    {{/hasSets}}

    {{#hasEvents}}
    <section class="g-sec" data-section="events">
      <div class="g-sec-head"><h2>Events</h2></div>
      <div>
        {{#events}}
        <a class="g-ev-row" href="{{&href}}">
          <div>
            <strong>{{title}}</strong>
            {{#place}}<div class="g-ev-sub">{{place}}</div>{{/place}}
          </div>
          <time class="g-meta" datetime="{{startIso}}">{{date}}</time>
        </a>
        {{/events}}
      </div>
    </section>
    {{/hasEvents}}
  </main>
</body>
</html>`;

  const postTemplate = `<!doctype html>
<html lang="{{post.lang}}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  ${extraHead}
  ${sharedCss}
</head>
<body class="{{post.postClass}}">
  <main class="g-shell">
    ${markHeader}
    <article class="{{post.postClass}}">
      <header class="g-post-head">
        <div class="g-meta">
          <span class="g-badge g-badge-kind">{{post.kindLabel}}</span>
          {{#post.date}}<time datetime="{{post.publishedIso}}">{{post.date}}</time>{{/post.date}}
          {{#post.publicTags}}<a href="{{&href}}" style="color:var(--lib-accent);text-decoration:none">{{name}}</a>{{/post.publicTags}}
        </div>
        <h1>{{post.title}}</h1>
        {{#post.subtitle}}<p class="g-post-sub">{{post.subtitle}}</p>{{/post.subtitle}}
        {{#post.summary}}<p class="g-post-sub">{{post.summary}}</p>{{/post.summary}}
        {{#post.bylineHtml}}<div class="g-byline">{{{post.bylineHtml}}}</div>{{/post.bylineHtml}}
      </header>
      {{#post.showHeroCover}}
      <figure class="g-cover"><img src="{{&post.cover.src}}" alt="{{post.cover.alt}}" /></figure>
      {{/post.showHeroCover}}
      <div class="g-prose">{{{post.bodyHtml}}}</div>
      {{#post.event}}
      <aside class="g-event-box">
        <span>Session: </span><a href="{{&path}}">{{title}}</a>{{#date}} · <time datetime="{{startIso}}">{{date}}</time>{{/date}}
      </aside>
      {{/post.event}}
      {{#post.series}}
      <nav class="g-series-nav" aria-label="Series navigation">
        <div style="margin-bottom:10px">Part of <a href="{{&setHref}}" style="color:var(--lib-accent);text-decoration:none;font-weight:600">{{setTitle}}</a></div>
        <div class="g-series-links">
          <span>{{#prev}}<a href="{{&href}}">← {{title}}</a>{{/prev}}</span>
          <span>{{#next}}<a href="{{&href}}">{{title}} →</a>{{/next}}</span>
        </div>
      </nav>
      {{/post.series}}
    </article>
  </main>
</body>
</html>`;

  const pageTemplate = `<!doctype html>
<html lang="{{page.lang}}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  ${extraHead}
  ${sharedCss}
</head>
<body class="{{page.postClass}}">
  <main class="g-shell">
    ${markHeader}
    <article class="{{page.postClass}}">
      <header class="g-post-head">
        <h1>{{page.title}}</h1>
        {{#page.summary}}<p class="g-post-sub">{{page.summary}}</p>{{/page.summary}}
      </header>
      <div class="g-prose">{{{page.bodyHtml}}}</div>
    </article>
  </main>
</body>
</html>`;

  const tagTemplate = `<!doctype html>
<html lang="{{site.lang}}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  ${extraHead}
  ${sharedCss}
</head>
<body>
  <main class="g-shell">
    ${markHeader}
    <header class="g-post-head">
      <div class="g-meta"><span>{{collection.kicker}}</span> · <span>{{collection.countLabel}}</span></div>
      <h1>{{collection.title}}</h1>
      {{#collection.description}}<p class="g-post-sub">{{collection.description}}</p>{{/collection.description}}
    </header>
    <div class="g-list">
      {{#collection.posts}}
      <a class="g-card {{postClass}}" href="{{&href}}">
        <div class="g-meta"><span class="g-badge g-badge-kind">{{kindLabel}}</span>{{#date}}<time datetime="{{publishedIso}}">{{date}}</time>{{/date}}</div>
        <h3>{{title}}</h3>
        {{#summary}}<p>{{summary}}</p>{{/summary}}
      </a>
      {{/collection.posts}}
      {{#collection.externalItems}}
      <a class="g-card" href="{{&url}}" target="_blank" rel="noopener noreferrer">
        {{#meta}}<div class="g-meta"><span>{{meta}}</span></div>{{/meta}}
        <h3>{{title}}</h3>
      </a>
      {{/collection.externalItems}}
    </div>
    {{#pagination.hasNavigation}}
    <nav class="g-pager" aria-label="Pagination">
      <span>{{#pagination.prevHref}}<a href="{{&pagination.prevHref}}">← Newer</a>{{/pagination.prevHref}}</span>
      <span>Page {{pagination.page}} of {{pagination.totalPages}}</span>
      <span>{{#pagination.nextHref}}<a href="{{&pagination.nextHref}}">Older →</a>{{/pagination.nextHref}}</span>
    </nav>
    {{/pagination.hasNavigation}}
  </main>
</body>
</html>`;

  return { homeTemplate, postTemplate, pageTemplate, tagTemplate };
}

function injectHeadTagsIntoHtml(
  rawHtml: string,
  options: {
    readonly lang: string;
    readonly title: string;
    readonly metaTags: readonly string[];
    readonly bodyClass?: string | undefined;
    readonly unclaimedSeatHandle?: string | undefined;
  },
): string {
  const tree = parse(rawHtml);
  let htmlEl: ElementNode | undefined;
  let headEl: ElementNode | undefined;
  let bodyEl: ElementNode | undefined;

  walkSync(tree, (node) => {
    if (node.type !== ELEMENT_NODE) return;
    const el = node as ElementNode;
    const name = (el.name ?? "").toLowerCase();
    if (name === "html" && !htmlEl) htmlEl = el;
    else if (name === "head" && !headEl) headEl = el;
    else if (name === "body" && !bodyEl) bodyEl = el;
  });

  if (htmlEl && options.lang && BCP47_LANG.test(options.lang)) {
    htmlEl.attributes.lang = options.lang;
  }
  if (bodyEl && options.bodyClass) {
    const existing = (bodyEl.attributes.class ?? "").trim();
    if (!existing) {
      bodyEl.attributes.class = options.bodyClass;
    } else {
      const tokens = new Set(existing.split(/\s+/).filter(Boolean));
      for (const tok of options.bodyClass.split(/\s+/).filter(Boolean)) tokens.add(tok);
      bodyEl.attributes.class = [...tokens].join(" ");
    }
  }

  const managedNames = new Set([
    "description",
    "robots",
    "twitter:card",
    "twitter:title",
    "twitter:description",
    "twitter:image",
    "twitter:label1",
    "twitter:data1",
    "twitter:label2",
    "twitter:data2",
  ]);
  const managedProps = new Set([
    "og:site_name",
    "og:type",
    "og:title",
    "og:description",
    "og:url",
    "og:image",
    "og:image:width",
    "og:image:height",
    "article:published_time",
    "article:modified_time",
    "article:tag",
  ]);

  if (!headEl) {
    const created: DocumentNode = parse("<head></head>");
    const found = created.children.find((c: Node): c is ElementNode => c.type === ELEMENT_NODE && c.name === "head");
    if (found) {
      if (htmlEl) {
        htmlEl.children.unshift(found);
      } else {
        const headTagNames = new Set(["title", "meta", "link", "style", "base"]);
        const moved: Node[] = [];
        tree.children = tree.children.filter((child: Node) => {
          if (child.type === ELEMENT_NODE && headTagNames.has(((child as ElementNode).name ?? "").toLowerCase())) {
            moved.push(child);
            return false;
          }
          return true;
        });
        found.children.push(...moved);
        tree.children.unshift(found);
      }
      headEl = found;
    }
  }

  if (headEl) {
    let hasCharset = false;
    let hasViewport = false;
    headEl.children = headEl.children.filter((child) => {
      if (child.type !== ELEMENT_NODE) return true;
      const el = child as ElementNode;
      const tag = (el.name ?? "").toLowerCase();
      const attrs = el.attributes ?? {};
      if (tag === "title") return false;
      if (tag === "meta") {
        if (attrs.charset) hasCharset = true;
        if ((attrs.name ?? "").toLowerCase() === "viewport") hasViewport = true;
        const nm = (attrs.name ?? "").toLowerCase();
        const pr = (attrs.property ?? "").toLowerCase();
        if (managedNames.has(nm) || managedProps.has(pr)) return false;
      }
      if (tag === "link") {
        const rel = (attrs.rel ?? "").toLowerCase();
        if (rel === "canonical" || rel === "prev" || rel === "next") return false;
        if (rel === "alternate" && (attrs.hreflang || attrs.type === "application/rss+xml" || attrs.type === "application/feed+json")) {
          return false;
        }
      }
      if (tag === "script" && (attrs.type ?? "").toLowerCase() === "application/ld+json") {
        return false;
      }
      return true;
    });

    const claimScript = options.unclaimedSeatHandle
      ? `<script>(function(){if(window!==window.top||location.hash.length<=1)return;try{var t=decodeURIComponent(location.hash.slice(1));if(/^[a-z]+(?:[-_][a-z0-9]+)*$/.test(t)&&!/^[0-9a-f]{32}(?:[0-9a-f]{32})?$/.test(t))return;if(/^(?:[^.]+\\.[A-Za-z0-9_-]{22,64}|[A-Za-z0-9_-]{22}|[A-Za-z0-9_-]{43}|[0-9a-f]{32}|[0-9a-f]{64})$/i.test(t))location.replace("/passport/claim/@${options.unclaimedSeatHandle}"+location.hash);}catch(_){}})();</script>`
      : "";

    const injectedLines: string[] = [];
    if (!hasCharset) injectedLines.push('<meta charset="utf-8">');
    if (!hasViewport) injectedLines.push('<meta name="viewport" content="width=device-width, initial-scale=1">');
    if (claimScript) injectedLines.push(claimScript);
    injectedLines.push(`<title>${escapeHtml(options.title)}</title>`);
    injectedLines.push(...options.metaTags);

    const frag: DocumentNode = parse(injectedLines.join("\n"));
    headEl.children.push(...frag.children);
  }

  return renderSync(tree);
}

interface CompiledWorkPostCard {
  readonly workRef: string;
  readonly slug: string;
  readonly href: string;
  readonly mdPath: string;
  readonly workKind: "article" | "recap";
  readonly kindLabel: string;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly summary?: string | undefined;
  readonly excerpt50: string;
  readonly date: string;
  readonly publishedAt: number;
  readonly updatedAt: number;
  readonly publishedIso: string;
  readonly updatedIso: string;
  readonly tags: readonly ResolvedGardenTag[];
  readonly publicTags: readonly { readonly name: string; readonly slug: string; readonly href: string }[];
  readonly postClass: string;
  readonly featured: boolean;
  readonly hasImage: boolean;
  readonly cover?: GardenImageMeta | undefined;
  readonly eventTitle?: string | undefined;
  readonly eventPath?: string | undefined;
  readonly soleOwnerAuthor: boolean;
  readonly canonicalUrl: string;
  readonly bodyHtml: string;
  readonly bodyMarkdown: string;
  readonly authorLabel: string;
  readonly authors: readonly GardenCreditActor[];
  readonly lang: string;
  readonly editionHrefs?: Readonly<Record<string, string>> | undefined;
}

const LEGACY_STATIC_ENHANCER_CSS = `<style data-garden-static="1">:where([data-garden-tools]){display:flex;flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:1.25em;padding:1.1em 4%}:where([data-garden-tools]) [data-garden-home]{margin-inline-end:auto;color:inherit;text-decoration:none}:where([data-garden-tools]) :is(button,a[data-view]){color:inherit;appearance:none;background:none;font:inherit;border:none;padding:0;min-height:44px;display:inline-flex;align-items:center;text-decoration:none;cursor:pointer}.loc{display:inline-flex;align-items:center;position:relative;vertical-align:middle;line-height:1.3;color:var(--lib-ink,var(--ink,#1f1d1a));font:500 15px var(--lib-font,system-ui,-apple-system,sans-serif);text-align:left;z-index:12}.loc button.loc-trigger{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:44px;padding:0;background:none;border:0;cursor:pointer;text-decoration:none;white-space:nowrap;letter-spacing:0;font:500 14px var(--lib-font,system-ui,-apple-system,sans-serif);color:inherit}.loc-trigger svg{flex:none;width:17px;height:17px}.loc button.loc-trigger:hover,.loc-trigger[aria-expanded=true]{color:var(--lib-accent,var(--tint,#2f6f55));text-decoration:none}.loc .loc-choices{position:absolute;right:-9px;top:calc(100% + 6px);z-index:15;display:grid;width:180px;border-radius:var(--event-radius,13px);box-shadow:0 10px 42px #0002,0 2px 4px #0001;padding:6px;background:var(--lib-bg,var(--paper,#faf8f4));color:var(--lib-ink,var(--ink,#1f1d1a));border:1px solid var(--lib-rule,color-mix(in srgb,var(--lib-ink,var(--ink,#1f1d1a)) 22%,transparent));overflow:hidden}.loc .loc-choices[hidden]{display:none!important}.loc .loc-choices button{padding:0 14px;display:flex;gap:12px;justify-content:space-between;align-items:center;min-height:46px;text-align:left;font-size:15px;line-height:1.5;text-decoration:none;letter-spacing:0;background:none;border:0;color:inherit;cursor:pointer;white-space:nowrap;border-radius:var(--event-radius,7px)}.loc .loc-choices button:is(:hover,:focus-visible){background:color-mix(in srgb,var(--lib-accent,var(--tint,#2f6f55)) 8%,var(--lib-bg,var(--paper,#faf8f4)));text-decoration:none}.loc .loc-choices button[aria-checked=true]{color:var(--lib-accent,var(--tint,#2f6f55));font-weight:600}header:has(.loc){z-index:20}:where([data-garden-agenda],[data-garden-articles]){font-family:var(--lib-font,system-ui,-apple-system,sans-serif);margin:clamp(44px,7vw,88px) 6%;color:var(--lib-ink,var(--ink,#1f1d1a))}:where([data-garden-agenda],[data-garden-articles]) [data-collection-title]{font:var(--lib-weight,500) clamp(30px,4.5vw,64px)/1.2 var(--lib-head,inherit);letter-spacing:var(--lib-kern,-.03em);margin:0 0 .65em}:where([data-garden-articles-head]){display:flex;justify-content:space-between;align-items:baseline;gap:16px;flex-wrap:wrap}:where([data-garden-article-links]){display:flex;gap:14px;font-size:14px}:where([data-garden-article-links]) a{color:var(--lib-accent,var(--tint,#2f6f55));text-decoration:none}:where([data-garden-portfolio] [data-output])>a[data-open]{display:grid;grid-template-columns:minmax(96px,.22fr) minmax(0,1fr) auto;align-items:center;text-align:left;gap:clamp(14px,2.4vw,40px);min-height:68px;width:100%;padding:1.4em 0;color:inherit;text-decoration:none;font:500 14px/1.5 var(--lib-font,system-ui,-apple-system,sans-serif);border-top:1px solid var(--lib-rule,color-mix(in srgb,var(--lib-ink,var(--ink,#1f1d1a)) 22%,transparent))}:where([data-garden-portfolio] [data-output])>a[data-open] [data-title]{font:var(--lib-weight,500) clamp(20px,2vw,32px)/1.28 var(--lib-head,inherit)}:where([data-garden-portfolio] [data-output])>a[data-open] [data-summary]{grid-column:2/-1;margin:.35em 0 0;opacity:.78;font-weight:400}:where([data-garden-portfolio] [data-output])>a[data-open] :is([data-action],.open){color:var(--lib-accent,var(--tint,#2f6f55));display:inline-flex;align-items:center;gap:10px}@media(max-width:760px){:where([data-garden-portfolio] [data-output])>a[data-open]{grid-template-columns:1fr auto;gap:8px 12px}:where([data-garden-portfolio] [data-output])>a[data-open] [data-title]{grid-row:2;grid-column:1/-1}:where([data-garden-portfolio] [data-output])>a[data-open] [data-summary]{grid-row:3;grid-column:1/-1}}</style>`;

function eventShortKeyOf(slug: string): string {
  const dash = slug.lastIndexOf("-");
  const tail = dash >= 0 ? slug.slice(dash + 1) : slug;
  return tail || slug;
}

function buildLegacyStaticEnhancerScript(
  handle: string,
  posts: readonly CompiledWorkPostCard[],
  events: readonly GardenEventInput[],
): string {
  const hrefMap: Record<string, string> = {};
  const langMap: Record<string, Record<string, string>> = {};
  for (const p of posts) {
    if (p.editionHrefs && Object.keys(p.editionHrefs).length > 0) {
      langMap[p.href] = { ...p.editionHrefs };
    }
  }
  const payloadArticles = posts
    .filter((p) => p.workKind === "article")
    .map((p) => {
      const id = `article/${p.slug}`;
      hrefMap[id] = p.href;
      hrefMap[p.href] = p.href;
      return {
        id,
        href: p.href,
        kind: "article",
        title: p.title,
        at: p.publishedAt,
        lang: p.lang,
        ...(p.summary ? { lead: p.summary, summary: p.summary } : {}),
        primaryPath: p.href,
        primaryHandle: handle,
      };
    });

  const payloadEvents = events.map((ev) => {
    const code = eventShortKeyOf(ev.slug);
    const id = `event/${code}`;
    const href = ev.recapSlug ? `/@${handle}/${ev.recapSlug}` : ev.path;
    hrefMap[id] = href;
    hrefMap[code] = href;
    hrefMap[ev.path] = href;
    const recapCard = ev.recapSlug ? posts.find((p) => p.slug === ev.recapSlug) : undefined;
    const evArticles = recapCard
      ? [
          {
            id: `article/${recapCard.slug}`,
            href: recapCard.href,
            kind: "article",
            editorial: true,
            title: recapCard.title,
            at: recapCard.publishedAt,
            lang: recapCard.lang,
            primaryPath: recapCard.href,
            primaryHandle: handle,
          },
        ]
      : [];
    for (const a of evArticles) hrefMap[a.id] = a.href;
    return {
      id,
      href,
      title: ev.title,
      at: ev.start,
      end: ev.end,
      zone: ev.tz ?? "UTC",
      place: ev.place ?? "",
      about: ev.about ?? "",
      allDay: ev.allDay === true,
      ended: ev.ended !== false,
      canAttend: false,
      articles: evArticles,
    };
  });

  const jsonPayload = escapeJsonLd({
    events: payloadEvents,
    articles: payloadArticles,
    hrefs: hrefMap,
    langs: langMap,
    eventsAnchor: "#garden-events",
  });
  return `<script data-garden-static="1">(()=>{const D=${jsonPayload};const L=["en","zh-Hans","th"];const q=/(?:^|[?&])(?:garden-lang|lang)=(en|zh(?:-hans|-hant)?|th)(?:&|$)/i.exec(location.search)?.[1];const init=(q||document.documentElement.lang||navigator.language||"en").split(/[-_]/)[0].toLowerCase();let idx=init==="zh"?1:init==="th"?2:0;const tr=(a,b,c)=>[a,b,c][idx]||a;const withLang=(u)=>{if(!u)return u;const b=u.split("?")[0];return D.langs?.[b]?.[L[idx]]||b;};const open=(id)=>{const key=String(id||"");const to=D.hrefs[key]||D.hrefs[key.split("?")[0]]||(key.startsWith("/")?key:"");if(to)location.assign(withLang(to));};function renderLoc(){document.documentElement.lang=L[idx];for(const el of document.querySelectorAll("[data-locale]")){el.innerHTML='<span class="loc"><button type="button" aria-haspopup="menu" class="loc-trigger" aria-expanded="false" aria-label="'+tr("Language, English","语言，简体中文","ภาษา ไทย")+'"><svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.35" aria-hidden="true"><circle cx="10" cy="10" r="8"/><ellipse cx="10" cy="10" rx="3.4" ry="8"/><path d="M2 10h16"/></svg><span>'+tr("EN","中文","ไทย")+'</span></button><span class="loc-choices" role="menu" hidden>'+["English","简体中文","ไทย"].map((t,i)=>'<button type="button" data-lang-index="'+i+'" lang="'+L[i]+'" role="menuitemradio" aria-checked="'+(i===idx)+'">'+t+'<span aria-hidden="true">'+(i===idx?"✓":"")+"</span></button>").join("")+"</span></span>";}for(const el of document.querySelectorAll("[data-i]")){try{const v=JSON.parse(el.dataset.i);if(Array.isArray(v))el.textContent=v[idx]||v[0]||"";}catch{}}for(const a of document.querySelectorAll("a[data-open]")){const raw=a.dataset.baseHref||(a.dataset.baseHref=a.getAttribute("href")||"");if(raw)a.setAttribute("href",withLang(raw));}window.dispatchEvent(new CustomEvent("garden:portfolio",{detail:{events:D.events,articles:D.articles,locale:L[idx],open}}));}function closeMenu(ex){for(const r of document.querySelectorAll(".loc")){if(r===ex)continue;const m=r.querySelector(".loc-choices"),b=r.querySelector(".loc-trigger");if(m)m.hidden=true;if(b)b.setAttribute("aria-expanded","false");}}document.addEventListener("click",(e)=>{const t=e.target&&e.target.closest?e.target:null;if(!t)return;const loc=t.closest(".loc");if(loc){const b=loc.querySelector(".loc-trigger"),m=loc.querySelector(".loc-choices");if(t.closest(".loc-trigger")&&m&&b){closeMenu(loc);m.hidden=!m.hidden;b.setAttribute("aria-expanded",String(!m.hidden));return;}const opt=t.closest("[data-lang-index]");if(opt){closeMenu();idx=Number(opt.dataset.langIndex)||0;renderLoc();return;}}else{closeMenu();}const op=t.closest("button[data-open]");if(op&&!e.defaultPrevented){const id=op.dataset.open||op.dataset.href;if(id){e.preventDefault();open(id);return;}}const cal=t.closest("button[data-calendar],button.full-calendar");if(cal&&!e.defaultPrevented){const sec=cal.closest("[data-garden-portfolio]");if(sec){for(const c of sec.querySelectorAll("[data-output] > [hidden]"))c.hidden=false;sec.style.setProperty("--show-all","1");const st=document.createElement("style");st.textContent="[data-garden-portfolio]>[data-output]>:nth-child(n+4){display:grid!important}";document.head.append(st);cal.remove();}}});document.addEventListener("keydown",(e)=>{if(e.key==="Escape")closeMenu();},true);renderLoc();})();</script>`;
}

function renderRowFromTemplateAst(
  templateEl: ElementNode,
  values: {
    readonly itemId: string;
    readonly href: string;
    readonly title: string;
    readonly summary?: string | undefined;
    readonly dateText: string;
    readonly isoText: string;
    readonly actionText: string;
    readonly statusText: string;
    readonly postClass?: string | undefined;
  },
): Node[] {
  const cloned = parse(templateEl.children.map((c) => renderSync(c)).join(""));
  walkSync(cloned, (node) => {
    if (node.type !== ELEMENT_NODE) return;
    const el = node as ElementNode;
    const tag = (el.name ?? "").toLowerCase();
    const attrs = el.attributes ?? {};
    if (Object.hasOwn(attrs, "data-title")) {
      el.children = parse(escapeHtml(values.title)).children;
    }
    if (Object.hasOwn(attrs, "data-summary") || Object.hasOwn(attrs, "data-lead")) {
      el.children = values.summary ? parse(escapeHtml(values.summary)).children : [];
    }
    if (tag === "time" && Object.hasOwn(attrs, "data-date")) {
      attrs.datetime = values.isoText;
      el.children = parse(escapeHtml(values.dateText)).children;
    } else if (Object.hasOwn(attrs, "data-date")) {
      el.children = parse(escapeHtml(values.dateText)).children;
    }
    if (Object.hasOwn(attrs, "data-action")) {
      el.children = parse(escapeHtml(values.actionText)).children;
    }
    if (Object.hasOwn(attrs, "data-status")) {
      el.children = parse(escapeHtml(values.statusText)).children;
    }
    if (Object.hasOwn(attrs, "data-open") && (tag === "button" || tag === "a")) {
      el.name = "a";
      delete attrs.type;
      attrs["data-open"] = values.itemId;
      attrs.href = values.href;
      if (values.postClass) {
        attrs.class = [attrs.class ?? "", values.postClass].filter(Boolean).join(" ").trim();
      }
    }
  });
  return cloned.children;
}

function hideSubpagePortfolioButtons(html: string): string {
  if (!html.includes("data-garden-portfolio")) return html;
  const tree = parse(html);
  walkSync(tree, (node) => {
    if (node.type === ELEMENT_NODE && Object.hasOwn(node.attributes, "data-garden-portfolio")) {
      node.attributes.hidden = "";
    }
  });
  return renderSync(tree);
}

function populateLegacyHomeCollections(
  cleanedHtml: string,
  handle: string,
  posts: readonly CompiledWorkPostCard[],
  events: readonly GardenEventInput[],
  hasMorePostsHref: string | undefined,
): string {
  const needsStaticLocaleOrPortfolio =
    cleanedHtml.includes("data-garden-portfolio") ||
    cleanedHtml.includes("data-locale") ||
    cleanedHtml.includes("data-i=") ||
    cleanedHtml.includes("garden:portfolio");
  if (!needsStaticLocaleOrPortfolio) {
    return cleanedHtml;
  }

  const tree = parse(cleanedHtml);
  const byId = new Map<string, ElementNode>();
  let articlesSectionEl: ElementNode | undefined;
  let eventsSectionEl: ElementNode | undefined;
  let hasPortfolioArticlesButton = false;
  let mainEl: ElementNode | undefined;
  let bodyEl: ElementNode | undefined;
  let headEl: ElementNode | undefined;

  walkSync(tree, (node) => {
    if (node.type !== ELEMENT_NODE) return;
    const el = node as ElementNode;
    const tag = (el.name ?? "").toLowerCase();
    const attrs = el.attributes ?? {};
    if (attrs.id && !byId.has(attrs.id)) byId.set(attrs.id, el);
    if (tag === "head" && !headEl) headEl = el;
    if (tag === "body" && !bodyEl) bodyEl = el;
    if (tag === "main" && !mainEl) mainEl = el;
    const kind = attrs["data-garden-portfolio"];
    if (kind === "articles") {
      if (tag === "button") hasPortfolioArticlesButton = true;
      else if (!articlesSectionEl) articlesSectionEl = el;
    } else if (kind === "events" && tag !== "button" && !eventsSectionEl) {
      eventsSectionEl = el;
    }
  });

  if (posts.length > 0 && !articlesSectionEl && (hasPortfolioArticlesButton || eventsSectionEl)) {
    const autoSectionDoc = parse(
      '<section id="garden-articles" data-garden-articles data-garden-portfolio="articles" data-limit="6"><div data-garden-articles-head><h2 data-collection-title><span data-i="[&quot;Writing&quot;,&quot;文章&quot;,&quot;บทความ&quot;]">Writing</span></h2><div data-garden-article-links></div></div><div data-output></div></section>',
    );
    const createdSec = autoSectionDoc.children.find((c: Node): c is ElementNode => c.type === ELEMENT_NODE);
    if (createdSec) {
      let inserted = false;
      if (eventsSectionEl?.parent && "children" in eventsSectionEl.parent) {
        const siblings = (eventsSectionEl.parent as DocumentNode | ElementNode).children;
        const idx = siblings.indexOf(eventsSectionEl);
        if (idx >= 0) {
          siblings.splice(idx, 0, createdSec);
          inserted = true;
        }
      }
      if (!inserted) {
        const targetParent = mainEl ?? bodyEl ?? tree;
        const footerIdx = targetParent.children.findIndex(
          (c: Node) => c.type === ELEMENT_NODE && ((c as ElementNode).name ?? "").toLowerCase() === "footer",
        );
        targetParent.children.splice(footerIdx >= 0 ? footerIdx : targetParent.children.length, 0, createdSec);
      }
      articlesSectionEl = createdSec;
    }
  }

  if (articlesSectionEl && posts.length > 0 && !articlesSectionEl.attributes.id) {
    articlesSectionEl.attributes.id = "garden-articles";
  }
  if (eventsSectionEl && events.length > 0 && !eventsSectionEl.attributes.id) {
    eventsSectionEl.attributes.id = "garden-events";
  }
  const articlesAnchorId = articlesSectionEl?.attributes.id || "garden-articles";
  const eventsAnchorId = eventsSectionEl?.attributes.id || "garden-events";

  walkSync(tree, (node) => {
    if (node.type !== ELEMENT_NODE) return;
    const el = node as ElementNode;
    const tag = (el.name ?? "").toLowerCase();
    const kind = el.attributes?.["data-garden-portfolio"];
    if (kind !== "articles" && kind !== "events") return;

    if (tag === "button") {
      const hasItems = kind === "articles" ? posts.length > 0 : events.length > 0;
      if (!hasItems) {
        el.attributes.hidden = "";
        return;
      }
      el.name = "a";
      delete el.attributes.type;
      delete el.attributes.hidden;
      el.attributes["data-view"] = kind;
      el.attributes.href = `#${kind === "articles" ? articlesAnchorId : eventsAnchorId}`;
      const existingPieces: string[] = [];
      collectPlainTextFromAst(el, existingPieces);
      if (!existingPieces.join("").trim()) {
        if (el.attributes["data-i"]) {
          try {
            const parsed: unknown = JSON.parse(decodeHTMLAttribute(el.attributes["data-i"]));
            if (Array.isArray(parsed) && typeof parsed[0] === "string" && parsed[0].trim()) {
              el.children = parse(escapeHtml(parsed[0].trim())).children;
            }
          } catch {}
        }
        if (el.children.length === 0) {
          el.children =
            kind === "articles"
              ? parse('<span data-i="[&quot;Articles&quot;,&quot;文章&quot;,&quot;บทความ&quot;]">Articles</span>').children
              : parse('<span data-i="[&quot;Events&quot;,&quot;活动&quot;,&quot;กิจกรรม&quot;]">Events</span>').children;
        }
      }
      return;
    }

    if (kind === "articles") {
      if (posts.length === 0) {
        el.attributes.hidden = "";
        return;
      }
      delete el.attributes.hidden;
      const limitRaw = Number.parseInt(el.attributes["data-limit"] ?? "", 10);
      const shown = Number.isFinite(limitRaw) && limitRaw > 0 ? posts.slice(0, limitRaw) : posts;
      const templateEl = el.children.find(
        (c: Node): c is ElementNode => c.type === ELEMENT_NODE && (c.name ?? "").toLowerCase() === "template",
      );

      let outputNodes: Node[];
      if (templateEl) {
        outputNodes = shown.flatMap((p) =>
          renderRowFromTemplateAst(templateEl, {
            itemId: `article/${p.slug}`,
            href: p.href,
            title: p.title,
            summary: p.summary,
            dateText: p.date,
            isoText: p.publishedIso,
            actionText: p.workKind === "recap" ? "Read recap" : "Read article",
            statusText: p.kindLabel,
            postClass: p.postClass,
          }),
        );
      } else {
        const cardsHtml = shown
          .map(
            (p) =>
              `<a class="card ${escapeHtml(p.postClass)}" data-open="article/${escapeHtml(p.slug)}" href="${escapeHtml(p.href)}"><time data-date datetime="${escapeHtml(p.publishedIso)}">${escapeHtml(p.date)}</time><span data-title>${escapeHtml(p.title)}</span>${p.summary ? `<p data-summary>${escapeHtml(p.summary)}</p>` : ""}<span class="open"><span data-action>${p.workKind === "recap" ? "Read recap" : "Read article"}</span></span></a>`,
          )
          .join("");
        outputNodes = parse(cardsHtml).children;
      }

      const labelledBy = el.attributes["aria-labelledby"]?.trim();
      if (labelledBy) {
        const headingEl = byId.get(labelledBy);
        if (headingEl && headingEl.children.length === 0) {
          headingEl.children = parse('<span data-i="[&quot;Writing&quot;,&quot;文章&quot;,&quot;บทความ&quot;]">Writing</span>').children;
        }
      }

      let replacedOutput = false;
      walkSync(el, (sub) => {
        if (sub.type !== ELEMENT_NODE) return;
        const subEl = sub as ElementNode;
        if (Object.hasOwn(subEl.attributes, "data-collection-title") && subEl.children.length === 0) {
          subEl.children = parse('<span data-i="[&quot;Writing&quot;,&quot;文章&quot;,&quot;บทความ&quot;]">Writing</span>').children;
        }
        if (Object.hasOwn(subEl.attributes, "data-garden-article-links")) {
          const linksParts = [`<a href="/@${escapeHtml(handle)}/feed.xml">RSS</a>`];
          if (hasMorePostsHref && posts.length > shown.length) {
            linksParts.unshift(`<a href="${escapeHtml(hasMorePostsHref)}">All (${posts.length}) →</a>`);
          }
          subEl.children = parse(linksParts.join(" ")).children;
        }
        if (Object.hasOwn(subEl.attributes, "data-output")) {
          subEl.children = outputNodes;
          replacedOutput = true;
        }
      });
      if (!replacedOutput) {
        const wrap = parse("<div data-output></div>");
        const outDiv = wrap.children.find((c: Node): c is ElementNode => c.type === ELEMENT_NODE);
        if (outDiv) {
          outDiv.children = outputNodes;
          el.children.push(outDiv);
        }
      }
      return;
    }

    if (events.length === 0) {
      el.attributes.hidden = "";
      return;
    }
    delete el.attributes.hidden;
    const evLimitRaw = Number.parseInt(el.attributes["data-limit"] ?? "", 10);
    const shownEvents = Number.isFinite(evLimitRaw) && evLimitRaw > 0 ? events.slice(0, evLimitRaw) : events;
    const templateEl = el.children.find(
      (c: Node): c is ElementNode => c.type === ELEMENT_NODE && (c.name ?? "").toLowerCase() === "template",
    );

    let evOutputNodes: Node[];
    if (templateEl) {
      evOutputNodes = shownEvents.flatMap((ev) => {
        const href = ev.recapSlug ? `/@${handle}/${ev.recapSlug}` : ev.path;
        const code = eventShortKeyOf(ev.slug);
        return renderRowFromTemplateAst(templateEl, {
          itemId: `event/${code}`,
          href,
          title: ev.title,
          summary: ev.about,
          dateText: formatYmd(ev.start),
          isoText: isoDateOf(ev.start) ?? EPOCH_ISO,
          actionText: ev.recapSlug ? "Read recap" : ev.place || "Details",
          statusText: ev.ended === false ? "Upcoming" : "Past event",
        });
      });
    } else {
      const rowsHtml = shownEvents
        .map((ev) => {
          const href = ev.recapSlug ? `/@${handle}/${ev.recapSlug}` : ev.path;
          const code = eventShortKeyOf(ev.slug);
          const date = formatYmd(ev.start);
          const action = ev.recapSlug ? "Read recap" : ev.place || "Details";
          return `<a class="ev-row date" data-open="event/${escapeHtml(code)}" href="${escapeHtml(href)}"><time data-date datetime="${escapeHtml(isoDateOf(ev.start) ?? EPOCH_ISO)}">${escapeHtml(date)}</time><strong class="subject" data-title>${escapeHtml(ev.title)}</strong><span class="entry step open"><span data-action>${escapeHtml(action)}</span></span></a>`;
        })
        .join("");
      evOutputNodes = parse(rowsHtml).children;
    }

    const evLabelledBy = el.attributes["aria-labelledby"]?.trim();
    if (evLabelledBy) {
      const headingEl = byId.get(evLabelledBy);
      if (headingEl && headingEl.children.length === 0) {
        headingEl.children = parse('<span data-i="[&quot;Events&quot;,&quot;活动&quot;,&quot;กิจกรรม&quot;]">Events</span>').children;
      }
    }

    let replacedEvOutput = false;
    walkSync(el, (sub) => {
      if (sub.type !== ELEMENT_NODE) return;
      const subEl = sub as ElementNode;
      if (Object.hasOwn(subEl.attributes, "data-collection-title") && subEl.children.length === 0) {
        subEl.children = parse('<span data-i="[&quot;Events&quot;,&quot;活动&quot;,&quot;กิจกรรม&quot;]">Events</span>').children;
      }
      if (Object.hasOwn(subEl.attributes, "data-output")) {
        subEl.children = evOutputNodes;
        replacedEvOutput = true;
      }
    });
    if (!replacedEvOutput) {
      const wrap = parse("<div data-output></div>");
      const outDiv = wrap.children.find((c: Node): c is ElementNode => c.type === ELEMENT_NODE);
      if (outDiv) {
        outDiv.children = evOutputNodes;
        el.children.push(outDiv);
      }
    }
  });

  if (headEl) {
    headEl.children.push(...parse(LEGACY_STATIC_ENHANCER_CSS).children);
  } else {
    tree.children.unshift(...parse(LEGACY_STATIC_ENHANCER_CSS).children);
  }
  const enhancerNodes = parse(buildLegacyStaticEnhancerScript(handle, posts, events)).children;
  if (bodyEl) {
    bodyEl.children.push(...enhancerNodes);
  } else {
    tree.children.push(...enhancerNodes);
  }

  return renderSync(tree);
}

function renderCreditsBylineHtml(credits: readonly GardenCreditActor[], creditText?: string): string {
  const parts: string[] = [];
  for (const c of credits) {
    const label = escapeHtml(c.name);
    const linked = c.handle
      ? `<a href="/@${escapeHtml(c.handle)}">${label}</a>`
      : c.url
        ? `<a href="${escapeHtml(c.url)}" rel="noopener noreferrer">${label}</a>`
        : label;
    parts.push(`<span>${escapeHtml(c.roleLabel)}: ${linked}</span>`);
  }
  if (creditText?.trim()) parts.push(`<span>${escapeHtml(creditText.trim())}</span>`);
  return parts.join(" · ");
}

function renderCreditsBylineMarkdown(credits: readonly GardenCreditActor[], origin: string, creditText?: string): string {
  const parts: string[] = [];
  for (const c of credits) {
    const label = escapeMdLabel(c.name);
    const linked = c.handle ? `[${label}](${origin}/@${c.handle}.md)` : c.url ? `[${label}](${c.url})` : label;
    parts.push(`${c.roleLabel}: ${linked}`);
  }
  if (creditText?.trim()) parts.push(creditText.trim().replace(/\s+/g, " "));
  return parts.join(" · ");
}

function buildMarkdownTwinText(options: {
  readonly handle: string;
  readonly origin: string;
  readonly title: string;
  readonly url: string;
  readonly language: string;
  readonly description?: string | undefined;
  readonly publishedIso?: string | undefined;
  readonly updatedIso?: string | undefined;
  readonly authors?: readonly string[] | undefined;
  readonly publicTags?: readonly string[] | undefined;
  readonly bodySections: readonly string[];
}): string {
  const fm: string[] = [
    "---",
    `title: ${yamlScalar(options.title)}`,
    `url: ${yamlScalar(options.url)}`,
    `language: ${yamlScalar(options.language || "en")}`,
  ];
  if (options.description?.trim()) {
    fm.push(`description: ${yamlScalar(options.description)}`);
  }
  if (options.publishedIso) {
    fm.push(`published: ${yamlScalar(options.publishedIso)}`);
  }
  if (options.updatedIso) {
    fm.push(`updated: ${yamlScalar(options.updatedIso)}`);
  }
  if (options.authors && options.authors.length > 0) {
    fm.push("authors:");
    for (const a of options.authors) {
      if (a.trim()) fm.push(`  - ${yamlScalar(a)}`);
    }
  }
  if (options.publicTags && options.publicTags.length > 0) {
    fm.push("tags:");
    for (const tag of options.publicTags) {
      if (tag.trim()) fm.push(`  - ${yamlScalar(tag)}`);
    }
  }
  fm.push("---");

  const indexBanner = [
    "> ## Content Index",
    `> Fetch the complete index of pages and posts at: ${options.origin}/@${options.handle}/llms.txt`,
  ].join("\n");

  const body = [indexBanner, `# ${options.title.replace(/\s+/g, " ").trim()}`, ...options.bodySections.filter((s) => s.trim() !== "")];
  return `${fm.join("\n")}\n\n${body.join("\n\n")}\n`;
}

function buildRssFeedXml(options: {
  readonly handle: string;
  readonly origin: string;
  readonly title: string;
  readonly description: string;
  readonly homeUrl: string;
  readonly selfXmlUrl: string;
  readonly updatedMs: number;
  readonly posts: readonly CompiledWorkPostCard[];
}): string {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:atom="http://www.w3.org/2005/Atom" version="2.0">',
    "  <channel>",
    `    <title>${escapeXml(options.title)}</title>`,
    `    <description>${escapeXml(options.description || options.title)}</description>`,
    `    <link>${escapeXml(options.homeUrl)}</link>`,
    `    <atom:link href="${escapeXml(options.selfXmlUrl)}" rel="self" type="application/rss+xml"/>`,
    `    <lastBuildDate>${escapeXml(rfc2822DateOf(options.updatedMs))}</lastBuildDate>`,
  ];
  for (const post of options.posts.slice(0, MAX_FEED_ITEMS)) {
    const itemUrl = `${options.origin}${post.href}`;
    const guid = `urn:pol:work:${options.handle}:${post.workRef}`;
    const summary = post.summary || post.excerpt50 || post.title;
    const cdataSafeHtml = post.bodyHtml.replaceAll("]]>", "]]]]><![CDATA[>");
    lines.push(
      "    <item>",
      `      <title>${escapeXml(post.title)}</title>`,
      `      <description>${escapeXml(summary)}</description>`,
      `      <link>${escapeXml(itemUrl)}</link>`,
      `      <guid isPermaLink="false">${escapeXml(guid)}</guid>`,
    );
    for (const tag of post.publicTags) {
      lines.push(`      <category>${escapeXml(tag.name)}</category>`);
    }
    if (post.authorLabel) {
      lines.push(`      <dc:creator>${escapeXml(post.authorLabel)}</dc:creator>`);
    }
    lines.push(
      `      <pubDate>${escapeXml(rfc2822DateOf(post.publishedAt))}</pubDate>`,
      `      <content:encoded><![CDATA[${cdataSafeHtml}]]></content:encoded>`,
      "    </item>",
    );
  }
  lines.push("  </channel>", "</rss>", "");
  return lines.join("\n");
}

function buildJsonFeed(options: {
  readonly handle: string;
  readonly origin: string;
  readonly title: string;
  readonly description: string;
  readonly homeUrl: string;
  readonly selfJsonUrl: string;
  readonly avatarUrl?: string | undefined;
  readonly posts: readonly CompiledWorkPostCard[];
}): string {
  const doc = {
    version: "https://jsonfeed.org/version/1.1",
    title: options.title,
    home_page_url: options.homeUrl,
    feed_url: options.selfJsonUrl,
    ...(options.description ? { description: options.description } : {}),
    ...(options.avatarUrl ? { icon: options.avatarUrl } : {}),
    items: options.posts.slice(0, MAX_FEED_ITEMS).map((post) => ({
      id: `urn:pol:work:${options.handle}:${post.workRef}`,
      url: `${options.origin}${post.href}`,
      title: post.title,
      content_html: post.bodyHtml,
      ...(post.summary || post.excerpt50 ? { summary: post.summary || post.excerpt50 } : {}),
      date_published: post.publishedIso,
      date_modified: post.updatedIso,
      language: post.lang,
      ...(post.authors.length > 0
        ? {
            authors: post.authors.map((a) => ({
              name: a.name,
              ...(a.handle ? { url: `${options.origin}/@${a.handle}` } : a.url ? { url: a.url } : {}),
            })),
          }
        : {}),
      ...(post.publicTags.length > 0 ? { tags: post.publicTags.map((t) => t.name) } : {}),
    })),
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/** Computes a deterministic input hash over all inputs feeding a personal Garden site's incremental rebuild. */
export function computeGardenSiteInputHash(fingerprintParts: readonly unknown[]): string {
  return toHex(sha256(utf8(JSON.stringify(fingerprintParts))));
}

/**
 * Pure static personal website compiler shared by Host, Studio preview, and `garden-creator-site` CLI.
 * Produces a complete, link-consistent static file tree at `/@<handle>/*` with flat 1-level `/@<handle>/<slug>` routes,
 * Ghost 6 SEO + AEO outputs, Garden `tag` & `Set` curation, and content-addressed `(editionCid, designHash)` caching.
 */
export async function compilePersonalStaticSite(input: CompilePersonalSiteInput): Promise<CompiledPersonalStaticSite> {
  const handle = input.handle.trim().toLowerCase();
  if (!SITE_NAME.test(handle)) {
    throw new Error(`Invalid Garden handle: ${input.handle}`);
  }
  const origin = (input.siteOrigin ?? "").trim().replace(/\/+$/, "");
  const basePrefix = `/@${handle}`;
  const homeUrl = `${origin}${basePrefix}`;
  const postsPerPage = Math.max(1, Math.min(100, Math.trunc(input.postsPerPage ?? 20)));
  const noindex = input.noindex === true;
  const unclaimedSeat = input.unclaimedSeat === true;

  const staticAssetEntries = new Map<string, GardenThemeStaticAsset>();
  const rawStaticFiles = input.theme?.staticFiles;
  if (rawStaticFiles instanceof Map) {
    for (const [k, v] of rawStaticFiles) {
      const norm = k.startsWith("/") ? k : `/${k}`;
      staticAssetEntries.set(norm, v);
    }
  } else if (rawStaticFiles) {
    for (const [k, v] of Object.entries(rawStaticFiles)) {
      const norm = k.startsWith("/") ? k : `/${k}`;
      staticAssetEntries.set(norm, v);
    }
  }

  const legacyExtracted = input.theme?.legacyStaticHtml
    ? stripLegacyPortfolioBridge(input.theme.legacyStaticHtml, handle, origin || undefined)
    : undefined;

  const bg = cleanColor(input.theme?.bg, legacyExtracted?.bg ?? "#faf8f4");
  const ink = cleanColor(input.theme?.ink, legacyExtracted?.ink ?? "#1f1d1a");
  const accent = cleanColor(input.theme?.accent, legacyExtracted?.accent ?? "#2f6f55");

  const defaults = buildDefaultGardenThemeTemplates({
    bg,
    ink,
    accent,
    inheritedHeadAssetsHtml: legacyExtracted?.headAssetsHtml,
    inheritedHomeMarkHtml: legacyExtracted?.homeMarkHtml,
    inheritedArtHtml: legacyExtracted?.artHtml,
  });

  const homeTemplate = input.theme?.homeTemplate ?? defaults.homeTemplate;
  const postTemplate = input.theme?.postTemplate ?? defaults.postTemplate;
  const pageTemplate = input.theme?.pageTemplate ?? input.theme?.postTemplate ?? defaults.pageTemplate;
  const tagTemplate = input.theme?.tagTemplate ?? defaults.tagTemplate;

  const designHash = toHex(
    sha256(
      utf8(
        JSON.stringify([
          bg,
          ink,
          accent,
          postTemplate,
          pageTemplate,
          tagTemplate,
          legacyExtracted?.headAssetsHtml ?? "",
          legacyExtracted?.homeMarkHtml ?? "",
        ]),
      ),
    ),
  ).slice(0, 24);

  const homeTemplateLang = (() => {
    if (!input.theme?.homeTemplate) return undefined;
    const m = /<html\b[^>]*\blang\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(input.theme.homeTemplate);
    const candidate = (m?.[1] ?? m?.[2] ?? "").trim();
    return candidate && BCP47_LANG.test(candidate) ? candidate : undefined;
  })();
  const explicitSiteLang =
    (input.profile.lang && BCP47_LANG.test(input.profile.lang) ? input.profile.lang : undefined) ??
    homeTemplateLang ??
    legacyExtracted?.lang;
  const siteLang = explicitSiteLang ?? "en";

  const pickSiteDefaultEdition = (editions: readonly GardenWorkEditionInput[]): GardenWorkEditionInput => {
    const first = editions[0];
    if (!first) throw new Error("Expected at least one work edition");
    if (explicitSiteLang) {
      const wantLower = explicitSiteLang.toLowerCase();
      const exact = editions.find((e) => e.lang.toLowerCase() === wantLower);
      if (exact) return exact;
      const wantPrimary = wantLower.split("-")[0] ?? wantLower;
      const primary = editions.find((e) => (e.lang.toLowerCase().split("-")[0] ?? "") === wantPrimary);
      if (primary) return primary;
    }
    return editions.find((e) => e.isDefault) ?? first;
  };
  const siteTitle = input.profile.name.trim() || legacyExtracted?.title || `@${handle}`;
  const explicitBio = input.profile.bio?.trim() || legacyExtracted?.description || undefined;
  const resolvedContacts = resolveCardContacts(input.profile.links);
  const openLinks = resolvedContacts
    .filter((c): c is Extract<typeof c, { readonly mode: "open" | "email" }> => c.mode === "open" || c.mode === "email")
    .map((c) => ({ label: c.label, href: c.href }));
  const sameAs = collectSameAsUrls(input.profile.links, legacyExtracted?.sameAs ?? [], origin || undefined);

  const homePages = (input.pages ?? []).filter((p) => p.home === true);
  const evergreenPages: GardenEvergreenPageInput[] = (input.pages ?? []).filter((p) => p.home !== true);
  const enabledSets = (input.sets ?? []).filter((s) => s.enabled !== false);
  const visibleWorks = (input.works ?? []).filter((w) => w.hidden !== true && w.editions.length > 0);

  const existingPageSlugs = new Set<string>();
  for (const p of evergreenPages) {
    const s = (p.explicitSlug?.trim().toLowerCase() || transliterateGardenSlug(p.title || p.key)).toLowerCase();
    if (s) existingPageSlugs.add(s);
  }
  const promotedStaticAssetPaths = new Set<string>();
  for (const [assetPath, asset] of staticAssetEntries) {
    const clean = assetPath.replace(/^\/+|\/+$/g, "");
    if (!clean || /^index\.html?$/i.test(clean) || /(?:^|\/)404\.html?$/i.test(clean)) continue;
    const isHtmlAsset = /\.(?:html?)$/i.test(clean) || asset.mime.toLowerCase().startsWith("text/html");
    if (!isHtmlAsset) continue;
    const m = /^([a-z0-9]+(?:-[a-z0-9]+)*)(?:\.html?|\/index\.html?)$/i.exec(clean);
    if (!m?.[1]) continue;
    const subSlug = m[1].toLowerCase();
    if (PROTECTED_SLUG_SET.has(subSlug) || existingPageSlugs.has(subSlug)) continue;
    const rawHtml = new TextDecoder().decode(asset.bytes);
    const parsedSub = stripLegacyPortfolioBridge(rawHtml, handle, origin || undefined);
    evergreenPages.push({
      key: `static:${subSlug}`,
      title: parsedSub.title || subSlug,
      ...(parsedSub.description ? { summary: parsedSub.description } : {}),
      html: rawHtml,
      explicitSlug: subSlug,
      ...(parsedSub.ogImage ? { cover: { src: parsedSub.ogImage } } : {}),
      ...(parsedSub.ogType ? { ogType: parsedSub.ogType } : {}),
    });
    existingPageSlugs.add(subSlug);
    promotedStaticAssetPaths.add(assetPath);
  }

  const staticReservedSlugs = new Set<string>();
  for (const assetPath of staticAssetEntries.keys()) {
    if (promotedStaticAssetPaths.has(assetPath)) continue;
    const clean = assetPath.replace(/^\/+|\/+$/g, "");
    if (!clean || clean.toLowerCase() === "index.html" || clean.toLowerCase() === "404.html") continue;
    const lowerClean = clean.toLowerCase();
    staticReservedSlugs.add(lowerClean);
    if (/\/index\.html?$/i.test(lowerClean)) {
      const strippedDir = lowerClean.replace(/\/index\.html?$/i, "");
      if (strippedDir) staticReservedSlugs.add(strippedDir);
    } else if (/\.(?:html?)$/i.test(lowerClean)) {
      const strippedHtml = lowerClean.replace(/\.(?:html?)$/i, "");
      if (strippedHtml) staticReservedSlugs.add(strippedHtml);
    }
    const parts = clean.split("/");
    if (parts.length === 1 && !parts[0]?.includes(".")) staticReservedSlugs.add(parts[0]!.toLowerCase());
    if (parts.length === 1 && /\.(?:html?)$/i.test(parts[0] ?? "")) {
      const stem = parts[0]!.replace(/\.(?:html?)$/i, "").toLowerCase();
      if (stem) staticReservedSlugs.add(stem);
    }
    if (parts.length === 2 && /^index\.html?$/i.test(parts[1] ?? "") && parts[0]) staticReservedSlugs.add(parts[0].toLowerCase());
  }

  const pageCandidates: GardenPageSlugCandidate[] = evergreenPages.map((p) => ({
    key: p.key,
    title: p.title,
    explicitSlug: p.explicitSlug,
    prevSlugs: p.prevSlugs,
    order: p.order,
    at: p.at,
  }));

  const setCandidates: GardenSetSlugCandidate[] = enabledSets.map((s) => ({
    key: s.key,
    title: s.title,
    explicitSlug: s.explicitSlug,
    prevSlugs: s.prevSlugs,
    order: s.order,
    at: s.at,
  }));

  const preTagsByWork = new Map<string, readonly ResolvedGardenTag[]>();
  const preRenderedByWork = new Map<string, readonly { readonly ed: GardenWorkEditionInput; readonly rendered: CachedRenderedEdition }[]>();
  let hasPublicArticleTag = false;

  const renderCachedEdition = async (_work: GardenWorkInput, ed: GardenWorkEditionInput): Promise<CachedRenderedEdition> => {
    const cacheKey = `${ed.cid}\0${designHash}\0${origin}`;
    const hit = input.editionCache?.get(cacheKey);
    if (hit) return hit;

    const manuscript = ed.manuscript ?? (input.loadManuscript ? await input.loadManuscript(ed.cid, ed.pages) : undefined);
    let rendered: CachedRenderedEdition;
    if (manuscript) {
      const { html, plainText, firstImage } = renderManuscriptToHtmlAndExcerpt(manuscript, {
        siteOrigin: origin,
        photoCids: ed.photoCids,
        slideCids: ed.slideCids,
      });
      const md = publicationBody(manuscript, {
        baseUrl: origin,
        resolveImageSrc: (p) => resolveParaImageSrc(p, ed.photoCids, ed.slideCids, origin),
      });
      const combinedPlain = [manuscript.lead ?? ed.about ?? "", plainText].filter(Boolean).join(" ");
      rendered = {
        bodyHtml: html,
        bodyMarkdown: md,
        plainExcerpt50: first50WordsExcerpt(combinedPlain),
        ...(firstImage ? { firstImage } : {}),
        ...(manuscript.title?.trim() ? { manuscriptTitle: manuscript.title.trim() } : {}),
        ...(manuscript.subtitle?.trim() ? { manuscriptSubtitle: manuscript.subtitle.trim() } : {}),
        ...(manuscript.lead?.trim() ? { manuscriptLead: manuscript.lead.trim() } : {}),
      };
    } else {
      const fallbackText = ed.about?.trim() ?? "";
      rendered = {
        bodyHtml: fallbackText ? `<p>${escapeHtml(fallbackText)}</p>` : "",
        bodyMarkdown: fallbackText,
        plainExcerpt50: first50WordsExcerpt(fallbackText || ed.title),
      };
    }
    input.editionCache?.set(cacheKey, rendered);
    return rendered;
  };

  for (const w of visibleWorks) {
    const tags = resolveGardenWorkTags(w.workKind, w.ownerTags);
    preTagsByWork.set(w.workRef, tags);
    if (tags.some((t) => !t.internal && t.slug === "article")) hasPublicArticleTag = true;
    const editionsRendered: { readonly ed: GardenWorkEditionInput; readonly rendered: CachedRenderedEdition }[] = [];
    for (const ed of w.editions) {
      const rendered = await renderCachedEdition(w, ed);
      editionsRendered.push({ ed, rendered });
    }
    preRenderedByWork.set(w.workRef, editionsRendered);
  }

  const pickEditionTitle = (workKind: "article" | "recap", edTitle: string, msTitle?: string): string =>
    workKind === "recap" ? msTitle || edTitle.trim() : edTitle.trim() || msTitle || "";

  const workCandidates: GardenWorkSlugCandidate[] = visibleWorks.map((w) => {
    const defEd = pickSiteDefaultEdition(w.editions);
    const renderedList = preRenderedByWork.get(w.workRef) ?? [];
    const defRendered = renderedList.find((x) => x.ed === defEd)?.rendered;
    return {
      workRef: w.workRef,
      publishedAt: w.publishedAt,
      tieBreaker: w.tieBreaker ?? w.workRef,
      shortCode: w.shortCode,
      legacyArticleSlug: w.legacyArticleSlug ?? w.archiveSlug,
      explicitSlug: w.explicitSlug,
      lockedSlug: w.lockedSlug,
      prevSlugs: w.prevSlugs,
      defaultTitle: pickEditionTitle(w.workKind, defEd.title, defRendered?.manuscriptTitle),
      editions: renderedList.map(({ ed, rendered }) => ({
        lang: ed.lang,
        title: pickEditionTitle(w.workKind, ed.title, rendered.manuscriptTitle),
      })),
    };
  });

  const allocated = allocateGardenSiteSlugs({
    handle,
    staticReservedSlugs,
    pages: pageCandidates,
    sets: setCandidates,
    works: workCandidates,
    hasPublicArticleTag,
  });

  const files = new Map<string, CompiledStaticAsset>();
  const queryVariants = new Map<string, CompiledStaticAsset>();
  const redirects = new Map<string, string>(allocated.redirects);
  const ogCards = new Map<string, GardenOgCardSpec>();

  for (const [assetPath, asset] of staticAssetEntries) {
    if (assetPath === "/index.html" || promotedStaticAssetPaths.has(assetPath)) continue;
    const isCustomHtml =
      assetPath !== "/404.html" &&
      !assetPath.endsWith("/404.html") &&
      (assetPath.endsWith(".html") || assetPath.endsWith(".htm") || asset.mime.toLowerCase().startsWith("text/html"));
    if (isCustomHtml) {
      const rawHtml = new TextDecoder().decode(asset.bytes);
      const cleaned = stripLegacyPortfolioBridge(rawHtml, handle, origin || undefined);
      const safeSubpageHtml = hideSubpagePortfolioButtons(cleaned.cleanedHtml);
      files.set(assetPath, makeCompiledAsset(assetPath, UTF8_ENC.encode(safeSubpageHtml), "text/html; charset=utf-8"));
    } else {
      files.set(assetPath, makeCompiledAsset(assetPath, asset.bytes, asset.mime));
    }
  }

  const ensureOgImage = async (options: {
    readonly slug: string;
    readonly title: string;
    readonly subtitle?: string | undefined;
    readonly tagLabel?: string | undefined;
    readonly realImage?: GardenImageMeta | undefined;
  }): Promise<{ readonly url: string; readonly width?: number; readonly height?: number; readonly isReal: boolean }> => {
    if (options.realImage?.src) {
      const rawSrc = options.realImage.src;
      const fullUrl =
        rawSrc.startsWith("http://") || rawSrc.startsWith("https://") || rawSrc.startsWith("data:")
          ? rawSrc
          : `${origin}${rewriteSiteAssetUrl(rawSrc, handle)}`;
      return {
        url: fullUrl,
        ...(options.realImage.width ? { width: options.realImage.width } : {}),
        ...(options.realImage.height ? { height: options.realImage.height } : {}),
        isReal: true,
      };
    }
    const safeSlug = transliterateGardenSlug(options.slug, 48) || "home";
    const hash16 = toHex(
      sha256(utf8(JSON.stringify([handle, safeSlug, options.title, options.subtitle ?? "", options.tagLabel ?? "", bg, ink, accent]))),
    ).slice(0, 16);
    const relPath = `/_og/${safeSlug}-${hash16}.png`;
    const publicUrl = `${origin}${basePrefix}${relPath}`;
    const spec: GardenOgCardSpec = {
      handle,
      slug: safeSlug,
      hash16,
      path: `${basePrefix}${relPath}`,
      siteName: siteTitle,
      title: options.title,
      subtitle: options.subtitle,
      tagLabel: options.tagLabel,
      bg,
      ink,
      accent,
    };
    ogCards.set(relPath, spec);
    if (!files.has(relPath) && (input.renderOgPng || input.ogCardCache?.get(hash16) !== undefined)) {
      let pngBytes = input.ogCardCache?.get(hash16);
      if (!pngBytes && input.renderOgPng) {
        pngBytes = await input.renderOgPng(spec);
        if (pngBytes && input.ogCardCache) {
          input.ogCardCache.set(hash16, pngBytes);
        }
      }
      if (pngBytes) {
        files.set(relPath, makeCompiledAsset(relPath, pngBytes, "image/png", true));
      }
    }
    return { url: publicUrl, width: 1200, height: 630, isReal: false };
  };

  const seriesMemberships = new Map<
    string,
    {
      readonly setKey: string;
      readonly setSlug: string;
      readonly setTitle: string;
      readonly orderedWorkRefs: readonly string[];
    }
  >();
  for (const s of enabledSets) {
    const setSlug = allocated.setSlugs.get(s.key);
    if (!setSlug) continue;
    const validRefs = (s.workRefs ?? []).filter((r) => allocated.workSlugs.has(r));
    for (const ref of validRefs) {
      if (!seriesMemberships.has(ref)) {
        seriesMemberships.set(ref, {
          setKey: s.key,
          setSlug,
          setTitle: s.title,
          orderedWorkRefs: validRefs,
        });
      }
    }
  }

  const orderedWorksDesc = [...visibleWorks].sort(
    (a, b) => b.publishedAt - a.publishedAt || (a.workRef < b.workRef ? -1 : a.workRef > b.workRef ? 1 : 0),
  );

  const compiledPostCards: CompiledWorkPostCard[] = [];
  const postCardByWorkRef = new Map<string, CompiledWorkPostCard>();
  const allPublicTagsBySlug = new Map<string, ResolvedGardenTag>();
  let latestSiteModMs = 0;

  interface PreparedWorkRender {
    readonly work: GardenWorkInput;
    readonly slug: string;
    readonly tags: readonly ResolvedGardenTag[];
    readonly publicTagLinks: readonly { readonly name: string; readonly slug: string; readonly href: string }[];
    readonly defaultEd: GardenWorkEditionInput;
    readonly editionsRendered: readonly {
      readonly ed: GardenWorkEditionInput;
      readonly rendered: CachedRenderedEdition;
    }[];
    readonly card: CompiledWorkPostCard;
  }
  const preparedWorks: PreparedWorkRender[] = [];

  for (const work of orderedWorksDesc) {
    const slug = allocated.workSlugs.get(work.workRef);
    if (!slug) continue;
    const tags = preTagsByWork.get(work.workRef) ?? resolveGardenWorkTags(work.workKind, work.ownerTags);
    for (const tag of tags) {
      if (!tag.internal && !allPublicTagsBySlug.has(tag.slug)) {
        allPublicTagsBySlug.set(tag.slug, tag);
      }
    }
    const publicTagLinks = tags
      .filter((t) => !t.internal)
      .map((t) => ({ name: t.name, slug: t.slug, href: `${basePrefix}/tag/${t.slug}` }));

    const defaultEd = pickSiteDefaultEdition(work.editions);
    const preList = preRenderedByWork.get(work.workRef);
    const editionsRendered: { readonly ed: GardenWorkEditionInput; readonly rendered: CachedRenderedEdition }[] = preList
      ? [...preList]
      : [];
    if (!preList) {
      for (const ed of work.editions) {
        const rendered = await renderCachedEdition(work, ed);
        editionsRendered.push({ ed, rendered });
      }
    }
    const defRendered = editionsRendered.find((x) => x.ed === defaultEd)?.rendered ?? editionsRendered[0]!.rendered;

    const effectiveCover = work.cover ?? defRendered.firstImage;
    const hasImage = Boolean(effectiveCover?.src);
    const postClass = buildGardenPostClass({ tags, hasImage });
    const featured = tags.some((t) => t.slug === "featured");
    const explicitSummary = defaultEd.about?.trim() || defRendered.manuscriptLead || undefined;
    const title = pickEditionTitle(work.workKind, defaultEd.title, defRendered.manuscriptTitle) || "Untitled";
    const subtitle =
      (work.workKind === "recap"
        ? defRendered.manuscriptSubtitle || defaultEd.subtitle?.trim()
        : defaultEd.subtitle?.trim() || defRendered.manuscriptSubtitle) || undefined;
    const publishedIso = isoDateOf(work.publishedAt) ?? EPOCH_ISO;
    const updatedIso = isoDateOf(Math.max(work.publishedAt, work.updatedAt)) ?? publishedIso;
    if (work.updatedAt > latestSiteModMs) latestSiteModMs = work.updatedAt;
    if (work.publishedAt > latestSiteModMs) latestSiteModMs = work.publishedAt;

    const enEntry =
      editionsRendered.find(({ ed }) => ed.lang === "en" || ed.lang.toLowerCase().startsWith("en-")) ??
      editionsRendered.find((x) => x.ed === defaultEd);
    const resolvedArchiveSlug = (() => {
      if (!work.archiveSlug) return undefined;
      if (work.shortCode && work.archiveSlug === work.shortCode && enEntry?.rendered.manuscriptTitle) {
        const ascii = titleSlug(enEntry.rendered.manuscriptTitle);
        if (ascii) return `${ascii}-${work.shortCode}`;
      }
      return work.archiveSlug;
    })();

    const postHref = `${basePrefix}/${slug}`;
    const canonicalPath = work.soleOwnerAuthor || !resolvedArchiveSlug ? postHref : `/archive/b/${resolvedArchiveSlug}`;
    const canonicalUrl = `${origin}${canonicalPath}`;

    const authors = defaultEd.credits.filter((c) => c.roleKind !== "editor");
    const effectiveAuthors = authors.length > 0 ? authors : defaultEd.credits;
    const authorLabel =
      effectiveAuthors
        .map((a) => a.name)
        .filter(Boolean)
        .join(", ") || siteTitle;

    const editionHrefs: Record<string, string> = {};
    for (const { ed: other } of editionsRendered) {
      const oLang = BCP47_LANG.test(other.lang) ? other.lang : siteLang;
      editionHrefs[oLang] = other === defaultEd ? postHref : `${postHref}?article=${encodeURIComponent(oLang)}`;
    }

    const card: CompiledWorkPostCard = {
      workRef: work.workRef,
      slug,
      href: postHref,
      mdPath: `${postHref}.md`,
      workKind: work.workKind,
      kindLabel: work.workKind === "recap" ? "Recap" : "Article",
      title,
      ...(subtitle ? { subtitle } : {}),
      ...(explicitSummary ? { summary: explicitSummary } : {}),
      excerpt50: explicitSummary || defRendered.plainExcerpt50,
      date: formatYmd(work.publishedAt),
      publishedAt: work.publishedAt,
      updatedAt: Math.max(work.publishedAt, work.updatedAt),
      publishedIso,
      updatedIso,
      tags,
      publicTags: publicTagLinks,
      postClass,
      featured,
      hasImage,
      ...(effectiveCover ? { cover: effectiveCover } : {}),
      ...(work.event ? { eventTitle: work.event.title, eventPath: work.event.path } : {}),
      soleOwnerAuthor: work.soleOwnerAuthor,
      canonicalUrl,
      bodyHtml: defRendered.bodyHtml,
      bodyMarkdown: defRendered.bodyMarkdown,
      authorLabel,
      authors: effectiveAuthors,
      lang: BCP47_LANG.test(defaultEd.lang) ? defaultEd.lang : siteLang,
      ...(Object.keys(editionHrefs).length > 1 ? { editionHrefs } : {}),
    };

    compiledPostCards.push(card);
    postCardByWorkRef.set(work.workRef, card);
    preparedWorks.push({
      work,
      slug,
      tags,
      publicTagLinks,
      defaultEd,
      editionsRendered,
      card,
    });
  }

  for (const prep of preparedWorks) {
    const { work, slug, publicTagLinks, defaultEd, editionsRendered, card } = prep;
    const membership = seriesMemberships.get(work.workRef);
    let seriesContext:
      | {
          readonly setSlug: string;
          readonly setTitle: string;
          readonly setHref: string;
          readonly prev?: { readonly title: string; readonly href: string } | undefined;
          readonly next?: { readonly title: string; readonly href: string } | undefined;
        }
      | undefined;
    if (membership) {
      const idx = membership.orderedWorkRefs.indexOf(work.workRef);
      const prevRef = idx > 0 ? membership.orderedWorkRefs[idx - 1] : undefined;
      const nextRef = idx >= 0 && idx + 1 < membership.orderedWorkRefs.length ? membership.orderedWorkRefs[idx + 1] : undefined;
      const prevCard = prevRef ? postCardByWorkRef.get(prevRef) : undefined;
      const nextCard = nextRef ? postCardByWorkRef.get(nextRef) : undefined;
      seriesContext = {
        setSlug: membership.setSlug,
        setTitle: membership.setTitle,
        setHref: `${basePrefix}/${membership.setSlug}`,
        ...(prevCard ? { prev: { title: prevCard.title, href: prevCard.href } } : {}),
        ...(nextCard ? { next: { title: nextCard.title, href: nextCard.href } } : {}),
      };
    }

    const workCacheKey = input.workPageCache
      ? JSON.stringify([
          designHash,
          origin,
          noindex,
          unclaimedSeat,
          siteTitle,
          siteLang,
          work.workRef,
          slug,
          work.soleOwnerAuthor,
          work.archiveSlug ?? "",
          work.publishedAt,
          work.updatedAt,
          work.cover?.src ?? "",
          work.event?.path ?? "",
          work.event?.title ?? "",
          card.postClass,
          seriesContext ?? null,
          editionsRendered.map(({ ed }) => [
            ed.lang,
            ed.cid,
            ed.title,
            ed.subtitle ?? "",
            ed.about ?? "",
            ed.updatedAt,
            ed.credits,
            ed.creditText ?? "",
          ]),
        ])
      : undefined;
    const cachedWorkPages = workCacheKey ? input.workPageCache?.get(workCacheKey) : undefined;
    if (cachedWorkPages) {
      for (const [k, v] of cachedWorkPages.files) files.set(k, v);
      for (const [k, v] of cachedWorkPages.queryVariants) queryVariants.set(k, v);
      for (const [k, v] of cachedWorkPages.ogCards ?? []) ogCards.set(k, v);
      continue;
    }

    const workFilesOut: Array<readonly [string, CompiledStaticAsset]> = [];
    const workQueryOut: Array<readonly [string, CompiledStaticAsset]> = [];
    const workOgOut: Array<readonly [string, GardenOgCardSpec]> = [];
    const hasMultipleEditions = editionsRendered.length > 1;
    for (const { ed, rendered } of editionsRendered) {
      const isDefault = ed === defaultEd;
      const edLang = BCP47_LANG.test(ed.lang) ? ed.lang : siteLang;
      const edTitle = pickEditionTitle(work.workKind, ed.title, rendered.manuscriptTitle) || card.title;
      const edSubtitle =
        (work.workKind === "recap"
          ? rendered.manuscriptSubtitle || ed.subtitle?.trim()
          : ed.subtitle?.trim() || rendered.manuscriptSubtitle) || undefined;
      const explicitSummary = ed.about?.trim() || rendered.manuscriptLead || undefined;
      const fallbackDesc = explicitSummary || rendered.plainExcerpt50 || edTitle;
      const edCover = work.cover ?? rendered.firstImage;
      const showHeroCover = Boolean(work.cover?.src && (!rendered.firstImage || rendered.firstImage.src !== work.cover.src));
      const ogSlug = isDefault ? slug : `${slug}-${edLang}`;
      const ogImg = await ensureOgImage({
        slug: ogSlug,
        title: edTitle,
        subtitle: card.authorLabel,
        tagLabel: publicTagLinks[0]?.name ?? card.kindLabel,
        realImage: edCover,
      });
      if (!ogImg.isReal) {
        for (const [ok, ov] of ogCards) {
          if (ov.slug === (transliterateGardenSlug(ogSlug, 48) || "home") && !workOgOut.some(([ek]) => ek === ok)) {
            workOgOut.push([ok, ov]);
          }
        }
      }

      const selfPath = isDefault ? `${basePrefix}/${slug}` : `${basePrefix}/${slug}?article=${encodeURIComponent(edLang)}`;
      const baseCanonicalPath = card.canonicalUrl.startsWith(origin) ? card.canonicalUrl.slice(origin.length) : card.canonicalUrl;
      const edCanonicalPath = isDefault ? baseCanonicalPath : `${baseCanonicalPath}?article=${encodeURIComponent(edLang)}`;
      const edCanonicalUrl = `${origin}${edCanonicalPath}`;
      const edSelfUrl = `${origin}${selfPath}`;

      const alternates = editionsRendered.map(({ ed: other }) => {
        const oLang = BCP47_LANG.test(other.lang) ? other.lang : siteLang;
        const oDefault = other === defaultEd;
        const oHref = oDefault ? `${basePrefix}/${slug}` : `${basePrefix}/${slug}?article=${encodeURIComponent(oLang)}`;
        return {
          lang: oLang,
          label: oLang,
          href: oHref,
          fullUrl: `${origin}${oHref}`,
          current: other === ed,
        };
      });

      const bylineHtml = renderCreditsBylineHtml(ed.credits, ed.creditText);
      const bylineMd = renderCreditsBylineMarkdown(ed.credits, origin, ed.creditText);
      const edAuthors = ed.credits.filter((c) => c.roleKind !== "editor");
      const edEditors = ed.credits.filter((c) => c.roleKind === "editor");
      const writtenBy =
        (edAuthors.length > 0 ? edAuthors : ed.credits)
          .map((c) => c.name)
          .filter(Boolean)
          .join(", ") || siteTitle;

      const postDisplayTags = publicTagLinks.filter(
        (t) => t.slug !== work.workKind && t.name.toLowerCase() !== card.kindLabel.toLowerCase(),
      );

      const templateView = {
        site: {
          handle,
          title: siteTitle,
          homeHref: basePrefix,
          lang: siteLang,
        },
        profile: {
          name: siteTitle,
          bio: explicitBio ?? "",
          kicker: input.profile.kicker ?? "",
          avatarSrc: input.profile.avatarSrc,
        },
        article: {
          title: edTitle,
          subtitle: edSubtitle,
          summary: explicitSummary,
          date: formatYmd(ed.publishedAt || work.publishedAt),
          bodyHtml: rendered.bodyHtml,
          slug,
          href: selfPath,
          postClass: card.postClass,
        },
        post: {
          slug,
          href: selfPath,
          lang: edLang,
          workKind: work.workKind,
          kindLabel: card.kindLabel,
          title: edTitle,
          subtitle: edSubtitle,
          summary: explicitSummary,
          date: formatYmd(ed.publishedAt || work.publishedAt),
          publishedIso: isoDateOf(ed.publishedAt || work.publishedAt) ?? card.publishedIso,
          updatedIso: isoDateOf(Math.max(ed.publishedAt || work.publishedAt, ed.updatedAt || work.updatedAt)) ?? card.updatedIso,
          postClass: card.postClass,
          publicTags: postDisplayTags,
          bylineHtml,
          showHeroCover,
          cover: edCover ? { src: rewriteSiteAssetUrl(edCover.src, handle), alt: edCover.alt ?? edTitle } : undefined,
          bodyHtml: rendered.bodyHtml,
          event: work.event
            ? {
                title: work.event.title,
                path: work.event.path,
                date: formatYmd(work.event.start),
                startIso: isoDateOf(work.event.start) ?? EPOCH_ISO,
              }
            : undefined,
          series: seriesContext,
        },
      };

      const rawRenderedHtml = Mustache.render(postTemplate, templateView).replace(/\bhref="\.\.\/index\.html"/g, `href="${basePrefix}"`);

      const articleJsonLd: Record<string, unknown> = {
        "@context": "https://schema.org",
        "@type": "Article",
        headline: edTitle,
        description: fallbackDesc,
        url: edCanonicalUrl,
        mainEntityOfPage: edCanonicalUrl,
        inLanguage: edLang,
        datePublished: isoDateOf(ed.publishedAt || work.publishedAt) ?? card.publishedIso,
        dateModified: isoDateOf(Math.max(ed.publishedAt || work.publishedAt, ed.updatedAt || work.updatedAt)) ?? card.updatedIso,
        image: [ogImg.url],
        isPartOf: seriesContext
          ? {
              "@type": "Series",
              "@id": `${origin}${seriesContext.setHref}#series`,
              name: seriesContext.setTitle,
              url: `${origin}${seriesContext.setHref}`,
            }
          : { "@id": `${homeUrl}#website` },
        publisher: { "@id": `${homeUrl}#person` },
        ...(edAuthors.length > 0
          ? {
              author: edAuthors.map((a) => ({
                "@type": a.entityType,
                ...(a.handle && a.entityType === "Person" ? { "@id": `${origin}/@${a.handle}#person` } : {}),
                name: a.name,
                ...(a.did ? { identifier: a.did } : {}),
                ...(a.handle ? { url: `${origin}/@${a.handle}` } : a.url ? { url: a.url } : {}),
              })),
            }
          : {
              author: [{ "@type": "Person", "@id": `${homeUrl}#person`, name: siteTitle, identifier: input.did, url: homeUrl }],
            }),
        ...(edEditors.length > 0
          ? {
              editor: edEditors.map((a) => ({
                "@type": a.entityType,
                ...(a.handle && a.entityType === "Person" ? { "@id": `${origin}/@${a.handle}#person` } : {}),
                name: a.name,
                ...(a.did ? { identifier: a.did } : {}),
                ...(a.handle ? { url: `${origin}/@${a.handle}` } : a.url ? { url: a.url } : {}),
              })),
            }
          : {}),
        ...(publicTagLinks.length > 0 ? { keywords: publicTagLinks.map((t) => t.name).join(", ") } : {}),
        ...(work.event
          ? {
              about: {
                "@type": "Event",
                name: work.event.title,
                startDate: isoDateOf(work.event.start) ?? EPOCH_ISO,
                url: `${origin}${work.event.path}`,
                ...(work.event.place ? { location: { "@type": "Place", name: work.event.place } } : {}),
              },
            }
          : {}),
      };

      const metaTags: string[] = [
        `<meta name="robots" content="${noindex ? "noindex" : "max-image-preview:large"}">`,
        ...(explicitSummary ? [`<meta name="description" content="${escapeHtml(explicitSummary)}">`] : []),
        `<link rel="canonical" href="${escapeHtml(edCanonicalUrl)}">`,
        `<link rel="alternate" type="application/rss+xml" title="${escapeHtml(siteTitle)}" href="${escapeHtml(`${homeUrl}/feed.xml`)}">`,
        `<link rel="alternate" type="application/feed+json" title="${escapeHtml(siteTitle)}" href="${escapeHtml(`${homeUrl}/feed.json`)}">`,
      ];
      if (hasMultipleEditions) {
        for (const alt of alternates) {
          metaTags.push(`<link rel="alternate" hreflang="${escapeHtml(alt.lang)}" href="${escapeHtml(alt.fullUrl)}">`);
        }
        const defUrl = `${origin}${basePrefix}/${slug}`;
        metaTags.push(`<link rel="alternate" hreflang="x-default" href="${escapeHtml(defUrl)}">`);
      }
      metaTags.push(
        `<meta property="og:site_name" content="${escapeHtml(siteTitle)}">`,
        '<meta property="og:type" content="article">',
        `<meta property="og:title" content="${escapeHtml(edTitle)}">`,
        `<meta property="og:description" content="${escapeHtml(fallbackDesc)}">`,
        `<meta property="og:url" content="${escapeHtml(edCanonicalUrl)}">`,
        `<meta property="og:image" content="${escapeHtml(ogImg.url)}">`,
        ...(ogImg.width ? [`<meta property="og:image:width" content="${ogImg.width}">`] : []),
        ...(ogImg.height ? [`<meta property="og:image:height" content="${ogImg.height}">`] : []),
        `<meta property="article:published_time" content="${escapeHtml(isoDateOf(ed.publishedAt || work.publishedAt) ?? card.publishedIso)}">`,
        `<meta property="article:modified_time" content="${escapeHtml(isoDateOf(Math.max(ed.publishedAt || work.publishedAt, ed.updatedAt || work.updatedAt)) ?? card.updatedIso)}">`,
        ...publicTagLinks.map((t) => `<meta property="article:tag" content="${escapeHtml(t.name)}">`),
        '<meta name="twitter:card" content="summary_large_image">',
        `<meta name="twitter:title" content="${escapeHtml(edTitle)}">`,
        `<meta name="twitter:description" content="${escapeHtml(fallbackDesc)}">`,
        `<meta name="twitter:image" content="${escapeHtml(ogImg.url)}">`,
        '<meta name="twitter:label1" content="Written by">',
        `<meta name="twitter:data1" content="${escapeHtml(writtenBy)}">`,
        ...(publicTagLinks.length > 0
          ? [
              '<meta name="twitter:label2" content="Filed under">',
              `<meta name="twitter:data2" content="${escapeHtml(publicTagLinks.map((t) => t.name).join(", "))}">`,
            ]
          : []),
        `<script type="application/ld+json">${escapeJsonLd(articleJsonLd)}</script>`,
      );

      const finalHtml = injectHeadTagsIntoHtml(rawRenderedHtml, {
        lang: edLang,
        title: edTitle,
        metaTags,
        bodyClass: card.postClass,
        ...(unclaimedSeat ? { unclaimedSeatHandle: handle } : {}),
      });

      const mdSections: string[] = [];
      if (edSubtitle) mdSections.push(`*${edSubtitle}*`);
      if (bylineMd) mdSections.push(bylineMd);
      if (explicitSummary) mdSections.push(explicitSummary);
      if (rendered.bodyMarkdown) mdSections.push(rendered.bodyMarkdown);
      if (work.event) {
        mdSections.push(`Session: [${escapeMdLabel(work.event.title)}](${origin}${work.event.path})`);
      }
      if (seriesContext) {
        const navBits = [
          `Part of [${escapeMdLabel(seriesContext.setTitle)}](${origin}${seriesContext.setHref}.md)`,
          ...(seriesContext.prev ? [`Previous: [${escapeMdLabel(seriesContext.prev.title)}](${origin}${seriesContext.prev.href}.md)`] : []),
          ...(seriesContext.next ? [`Next: [${escapeMdLabel(seriesContext.next.title)}](${origin}${seriesContext.next.href}.md)`] : []),
        ];
        mdSections.push(navBits.join(" · "));
      }

      const mdTwin = buildMarkdownTwinText({
        handle,
        origin,
        title: edTitle,
        url: edSelfUrl,
        language: edLang,
        description: explicitSummary,
        publishedIso: isoDateOf(ed.publishedAt || work.publishedAt) ?? card.publishedIso,
        updatedIso: isoDateOf(Math.max(ed.publishedAt || work.publishedAt, ed.updatedAt || work.updatedAt)) ?? card.updatedIso,
        authors: (edAuthors.length > 0 ? edAuthors : ed.credits).map((a) => a.name),
        publicTags: publicTagLinks.map((t) => t.name),
        bodySections: mdSections,
      });

      if (isDefault) {
        const htmlAsset = makeCompiledAsset(`/${slug}/index.html`, finalHtml, "text/html; charset=utf-8");
        const mdAsset = makeCompiledAsset(`/${slug}.md`, mdTwin, "text/markdown; charset=utf-8");
        files.set(`/${slug}/index.html`, htmlAsset);
        files.set(`/${slug}.md`, mdAsset);
        workFilesOut.push([`/${slug}/index.html`, htmlAsset], [`/${slug}.md`, mdAsset]);
      }
      const qHtml = makeCompiledAsset(`/${slug}/index.html`, finalHtml, "text/html; charset=utf-8");
      const qMd = makeCompiledAsset(`/${slug}.md`, mdTwin, "text/markdown; charset=utf-8");
      queryVariants.set(`/${slug}?article=${edLang}`, qHtml);
      queryVariants.set(`/${slug}.md?article=${edLang}`, qMd);
      workQueryOut.push([`/${slug}?article=${edLang}`, qHtml], [`/${slug}.md?article=${edLang}`, qMd]);
    }
    if (workCacheKey && input.workPageCache) {
      input.workPageCache.set(workCacheKey, { files: workFilesOut, queryVariants: workQueryOut, ogCards: workOgOut });
    }
  }

  const compiledPages: Array<{
    readonly key: string;
    readonly slug: string;
    readonly title: string;
    readonly summary?: string | undefined;
    readonly href: string;
    readonly mdPath: string;
    readonly bodyMarkdown: string;
    readonly lastmod?: string | undefined;
  }> = [];

  for (const page of evergreenPages) {
    const slug = allocated.pageSlugs.get(page.key);
    if (!slug) continue;
    const pageTitle = page.title.trim() || slug;
    const explicitSummary = page.summary?.trim() || undefined;
    let bodyHtml = page.html ?? "";
    let bodyMd = page.markdown?.trim() ?? "";
    let plainExcerpt = "";
    if (!bodyHtml && bodyMd) {
      const ms = compileManuscript(`# ${pageTitle}\n\n${bodyMd}`);
      if (ms) {
        const rendered = renderManuscriptToHtmlAndExcerpt(ms, { siteOrigin: origin });
        bodyHtml = rendered.html;
        plainExcerpt = first50WordsExcerpt(rendered.plainText);
      } else {
        bodyHtml = `<p>${escapeHtml(bodyMd)}</p>`;
        plainExcerpt = first50WordsExcerpt(bodyMd);
      }
    } else if (bodyHtml) {
      const parsedPage = stripLegacyPortfolioBridge(bodyHtml, handle, origin || undefined);
      bodyHtml = parsedPage.cleanedHtml;
      plainExcerpt = first50WordsExcerpt(parsedPage.plainText);
      if (!bodyMd) bodyMd = parsedPage.plainText;
    }

    const fallbackDesc = explicitSummary || plainExcerpt || pageTitle;
    const pagePostClass = buildGardenPostClass({ isPage: true, hasImage: Boolean(page.cover?.src) });
    const ogImg = await ensureOgImage({
      slug,
      title: pageTitle,
      subtitle: siteTitle,
      realImage: page.cover,
    });
    const pageHref = `${basePrefix}/${slug}`;
    const pageUrl = `${origin}${pageHref}`;
    const modMs = page.updatedAt ?? page.at;
    if (modMs && modMs > latestSiteModMs) latestSiteModMs = modMs;

    const isFullDoc = /<html\b/i.test(bodyHtml);
    const rawPageHtml = isFullDoc
      ? bodyHtml
      : Mustache.render(pageTemplate, {
          site: { handle, title: siteTitle, homeHref: basePrefix, lang: siteLang },
          profile: { name: siteTitle, bio: explicitBio ?? "", kicker: input.profile.kicker ?? "", avatarSrc: input.profile.avatarSrc },
          article: { title: pageTitle, summary: explicitSummary, bodyHtml, slug, href: pageHref, postClass: pagePostClass },
          page: {
            slug,
            href: pageHref,
            lang: siteLang,
            title: pageTitle,
            summary: explicitSummary,
            postClass: pagePostClass,
            bodyHtml,
          },
          post: {
            slug,
            href: pageHref,
            lang: siteLang,
            kindLabel: "Page",
            title: pageTitle,
            summary: explicitSummary,
            postClass: pagePostClass,
            bodyHtml,
          },
        });

    const pageJsonLd = {
      "@context": "https://schema.org",
      "@type": "WebPage",
      name: pageTitle,
      description: fallbackDesc,
      url: pageUrl,
      inLanguage: siteLang,
      isPartOf: { "@id": `${homeUrl}#website` },
      author: { "@id": `${homeUrl}#person` },
    };

    const pageMetaTags: string[] = [
      `<meta name="robots" content="${noindex ? "noindex" : "max-image-preview:large"}">`,
      ...(explicitSummary ? [`<meta name="description" content="${escapeHtml(explicitSummary)}">`] : []),
      `<link rel="canonical" href="${escapeHtml(pageUrl)}">`,
      `<meta property="og:site_name" content="${escapeHtml(siteTitle)}">`,
      `<meta property="og:type" content="${page.ogType === "article" ? "article" : "website"}">`,
      `<meta property="og:title" content="${escapeHtml(pageTitle)}">`,
      `<meta property="og:description" content="${escapeHtml(fallbackDesc)}">`,
      `<meta property="og:url" content="${escapeHtml(pageUrl)}">`,
      `<meta property="og:image" content="${escapeHtml(ogImg.url)}">`,
      ...(ogImg.width ? [`<meta property="og:image:width" content="${ogImg.width}">`] : []),
      ...(ogImg.height ? [`<meta property="og:image:height" content="${ogImg.height}">`] : []),
      '<meta name="twitter:card" content="summary_large_image">',
      `<meta name="twitter:title" content="${escapeHtml(pageTitle)}">`,
      `<meta name="twitter:description" content="${escapeHtml(fallbackDesc)}">`,
      `<meta name="twitter:image" content="${escapeHtml(ogImg.url)}">`,
      `<script type="application/ld+json">${escapeJsonLd(pageJsonLd)}</script>`,
    ];

    const finalPageHtml = injectHeadTagsIntoHtml(rawPageHtml, {
      lang: siteLang,
      title: pageTitle,
      metaTags: pageMetaTags,
      bodyClass: pagePostClass,
      ...(unclaimedSeat ? { unclaimedSeatHandle: handle } : {}),
    });

    const pageMd = buildMarkdownTwinText({
      handle,
      origin,
      title: pageTitle,
      url: pageUrl,
      language: siteLang,
      description: explicitSummary,
      updatedIso: isoDateOf(modMs),
      authors: [siteTitle],
      bodySections: [explicitSummary ?? "", bodyMd],
    });

    files.set(`/${slug}/index.html`, makeCompiledAsset(`/${slug}/index.html`, finalPageHtml, "text/html; charset=utf-8"));
    files.set(`/${slug}.md`, makeCompiledAsset(`/${slug}.md`, pageMd, "text/markdown; charset=utf-8"));
    compiledPages.push({
      key: page.key,
      slug,
      title: pageTitle,
      summary: explicitSummary,
      href: pageHref,
      mdPath: `${pageHref}.md`,
      bodyMarkdown: bodyMd,
      lastmod: isoDateOf(modMs),
    });
  }

  const compiledSets: Array<{
    readonly key: string;
    readonly slug: string;
    readonly title: string;
    readonly description?: string | undefined;
    readonly href: string;
    readonly mdPath: string;
    readonly countLabel: string;
    readonly posts: readonly CompiledWorkPostCard[];
    readonly lastmod?: string | undefined;
  }> = [];

  for (const s of enabledSets) {
    const setSlug = allocated.setSlugs.get(s.key);
    if (!setSlug) continue;
    const memberPosts = (s.workRefs ?? [])
      .map((ref) => postCardByWorkRef.get(ref))
      .filter((c): c is CompiledWorkPostCard => c !== undefined);
    const extItems = s.externalItems ?? [];
    const totalCount = memberPosts.length + extItems.length;
    const countLabel = `${totalCount} ${totalCount === 1 ? "part" : "parts"}`;
    const setHref = `${basePrefix}/${setSlug}`;
    const setUrl = `${origin}${setHref}`;
    const explicitDesc = s.description?.trim() || undefined;
    const fallbackDesc = explicitDesc || `${s.title} — ${countLabel} by ${siteTitle}.`;
    const ogImg = await ensureOgImage({
      slug: setSlug,
      title: s.title,
      subtitle: siteTitle,
      tagLabel: "Series",
      realImage: memberPosts.find((p) => p.cover?.src)?.cover,
    });
    const modMs = Math.max(s.updatedAt ?? s.at ?? 0, ...memberPosts.map((p) => p.updatedAt));
    if (modMs > latestSiteModMs) latestSiteModMs = modMs;

    const rawSetHtml = Mustache.render(tagTemplate, {
      site: { handle, title: siteTitle, homeHref: basePrefix, lang: siteLang },
      profile: { name: siteTitle, bio: explicitBio ?? "", kicker: input.profile.kicker ?? "", avatarSrc: input.profile.avatarSrc },
      collection: {
        kind: "set",
        kicker: "Series",
        slug: setSlug,
        title: s.title,
        description: explicitDesc,
        countLabel,
        posts: memberPosts,
        externalItems: extItems,
      },
      pagination: { page: 1, totalPages: 1, hasNavigation: false },
    });

    const seriesJsonLd = {
      "@context": "https://schema.org",
      "@type": "Series",
      "@id": `${setUrl}#series`,
      name: s.title,
      description: fallbackDesc,
      url: setUrl,
      isPartOf: { "@id": `${homeUrl}#website` },
      author: { "@id": `${homeUrl}#person` },
      ...(memberPosts.length > 0
        ? {
            hasPart: memberPosts.map((p, idx) => ({
              "@type": "Article",
              position: idx + 1,
              headline: p.title,
              url: p.canonicalUrl,
            })),
          }
        : {}),
    };

    const setTitleTag = `${s.title} - ${siteTitle}`;
    const setMetaTags: string[] = [
      `<meta name="robots" content="${noindex ? "noindex" : "max-image-preview:large"}">`,
      ...(explicitDesc ? [`<meta name="description" content="${escapeHtml(explicitDesc)}">`] : []),
      `<link rel="canonical" href="${escapeHtml(setUrl)}">`,
      `<meta property="og:site_name" content="${escapeHtml(siteTitle)}">`,
      '<meta property="og:type" content="website">',
      `<meta property="og:title" content="${escapeHtml(setTitleTag)}">`,
      `<meta property="og:description" content="${escapeHtml(fallbackDesc)}">`,
      `<meta property="og:url" content="${escapeHtml(setUrl)}">`,
      `<meta property="og:image" content="${escapeHtml(ogImg.url)}">`,
      ...(ogImg.width ? [`<meta property="og:image:width" content="${ogImg.width}">`] : []),
      ...(ogImg.height ? [`<meta property="og:image:height" content="${ogImg.height}">`] : []),
      '<meta name="twitter:card" content="summary_large_image">',
      `<meta name="twitter:title" content="${escapeHtml(setTitleTag)}">`,
      `<meta name="twitter:description" content="${escapeHtml(fallbackDesc)}">`,
      `<meta name="twitter:image" content="${escapeHtml(ogImg.url)}">`,
      `<script type="application/ld+json">${escapeJsonLd(seriesJsonLd)}</script>`,
    ];

    const finalSetHtml = injectHeadTagsIntoHtml(rawSetHtml, {
      lang: siteLang,
      title: setTitleTag,
      metaTags: setMetaTags,
      ...(unclaimedSeat ? { unclaimedSeatHandle: handle } : {}),
    });

    const setMdLines = [
      ...(explicitDesc ? [explicitDesc] : []),
      ...memberPosts.map((p, i) => `${i + 1}. [${escapeMdLabel(p.title)}](${origin}${p.mdPath})${p.summary ? `: ${p.summary}` : ""}`),
      ...extItems.map((it) => (it.url ? `- [${escapeMdLabel(it.title)}](${it.url})` : `- ${it.title}`)),
    ];
    const setMd = buildMarkdownTwinText({
      handle,
      origin,
      title: s.title,
      url: setUrl,
      language: siteLang,
      description: explicitDesc,
      updatedIso: isoDateOf(modMs),
      authors: [siteTitle],
      bodySections: [setMdLines.join("\n")],
    });

    files.set(`/${setSlug}/index.html`, makeCompiledAsset(`/${setSlug}/index.html`, finalSetHtml, "text/html; charset=utf-8"));
    files.set(`/${setSlug}.md`, makeCompiledAsset(`/${setSlug}.md`, setMd, "text/markdown; charset=utf-8"));
    compiledSets.push({
      key: s.key,
      slug: setSlug,
      title: s.title,
      description: explicitDesc,
      href: setHref,
      mdPath: `${setHref}.md`,
      countLabel,
      posts: memberPosts,
      lastmod: isoDateOf(modMs),
    });
  }

  const publicTags = [...allPublicTagsBySlug.values()];
  for (const tag of publicTags) {
    const tagPosts = compiledPostCards.filter((p) => p.publicTags.some((t) => t.slug === tag.slug));
    if (tagPosts.length === 0) continue;
    redirects.set(`${basePrefix}/tag/${tag.slug}/page/1`, `${basePrefix}/tag/${tag.slug}`);

    const totalTagPages = Math.max(1, Math.ceil(tagPosts.length / postsPerPage));
    const tagHref = `${basePrefix}/tag/${tag.slug}`;
    const tagUrl = `${origin}${tagHref}`;
    const countLabel = `${tagPosts.length} ${tagPosts.length === 1 ? "post" : "posts"}`;
    const fallbackDesc = `${tag.name} — ${countLabel} on ${siteTitle}.`;
    const tagModMs = Math.max(...tagPosts.map((p) => p.updatedAt));

    for (let pageNum = 1; pageNum <= totalTagPages; pageNum++) {
      const slice = tagPosts.slice((pageNum - 1) * postsPerPage, pageNum * postsPerPage);
      const prevHref = pageNum === 2 ? tagHref : pageNum > 2 ? `${tagHref}/page/${pageNum - 1}` : undefined;
      const nextHref = pageNum < totalTagPages ? `${tagHref}/page/${pageNum + 1}` : undefined;

      const rawTagHtml = Mustache.render(tagTemplate, {
        site: { handle, title: siteTitle, homeHref: basePrefix, lang: siteLang },
        profile: { name: siteTitle, bio: explicitBio ?? "", kicker: input.profile.kicker ?? "", avatarSrc: input.profile.avatarSrc },
        collection: {
          kind: "tag",
          kicker: "Tag",
          slug: tag.slug,
          title: tag.name,
          countLabel,
          posts: slice,
          externalItems: [],
        },
        pagination: {
          page: pageNum,
          totalPages: totalTagPages,
          hasNavigation: totalTagPages > 1,
          ...(prevHref ? { prevHref } : {}),
          ...(nextHref ? { nextHref } : {}),
        },
      });

      const selfTagPageUrl = pageNum === 1 ? tagUrl : `${tagUrl}/page/${pageNum}`;
      const tagTitleText = pageNum === 1 ? `${tag.name} - ${siteTitle}` : `${tag.name} - ${siteTitle} (Page ${pageNum})`;
      const tagMeta: string[] = [
        `<meta name="robots" content="${noindex ? "noindex" : "max-image-preview:large"}">`,
        `<link rel="canonical" href="${escapeHtml(selfTagPageUrl)}">`,
        ...(prevHref ? [`<link rel="prev" href="${escapeHtml(`${origin}${prevHref}`)}">`] : []),
        ...(nextHref ? [`<link rel="next" href="${escapeHtml(`${origin}${nextHref}`)}">`] : []),
        `<link rel="alternate" type="application/rss+xml" title="${escapeHtml(`${tag.name} - ${siteTitle}`)}" href="${escapeHtml(`${tagUrl}/feed.xml`)}">`,
        `<link rel="alternate" type="application/feed+json" title="${escapeHtml(`${tag.name} - ${siteTitle}`)}" href="${escapeHtml(`${tagUrl}/feed.json`)}">`,
      ];

      if (pageNum === 1) {
        const ogImg = await ensureOgImage({
          slug: `tag-${tag.slug}`,
          title: tag.name,
          subtitle: siteTitle,
          tagLabel: "Tag",
          realImage: tagPosts.find((p) => p.cover?.src)?.cover,
        });
        const tagSeriesJsonLd = {
          "@context": "https://schema.org",
          "@type": "Series",
          "@id": `${tagUrl}#series`,
          name: tag.name,
          description: fallbackDesc,
          url: tagUrl,
          isPartOf: { "@id": `${homeUrl}#website` },
          author: { "@id": `${homeUrl}#person` },
          hasPart: tagPosts.slice(0, 25).map((p, idx) => ({
            "@type": "Article",
            position: idx + 1,
            headline: p.title,
            url: p.canonicalUrl,
          })),
        };
        tagMeta.push(
          `<meta property="og:site_name" content="${escapeHtml(siteTitle)}">`,
          '<meta property="og:type" content="website">',
          `<meta property="og:title" content="${escapeHtml(tagTitleText)}">`,
          `<meta property="og:description" content="${escapeHtml(fallbackDesc)}">`,
          `<meta property="og:url" content="${escapeHtml(tagUrl)}">`,
          `<meta property="og:image" content="${escapeHtml(ogImg.url)}">`,
          ...(ogImg.width ? [`<meta property="og:image:width" content="${ogImg.width}">`] : []),
          ...(ogImg.height ? [`<meta property="og:image:height" content="${ogImg.height}">`] : []),
          '<meta name="twitter:card" content="summary_large_image">',
          `<meta name="twitter:title" content="${escapeHtml(tagTitleText)}">`,
          `<meta name="twitter:description" content="${escapeHtml(fallbackDesc)}">`,
          `<meta name="twitter:image" content="${escapeHtml(ogImg.url)}">`,
          `<script type="application/ld+json">${escapeJsonLd(tagSeriesJsonLd)}</script>`,
        );
      }

      const finalTagHtml = injectHeadTagsIntoHtml(rawTagHtml, {
        lang: siteLang,
        title: tagTitleText,
        metaTags: tagMeta,
        ...(unclaimedSeat ? { unclaimedSeatHandle: handle } : {}),
      });
      const fileKey = pageNum === 1 ? `/tag/${tag.slug}/index.html` : `/tag/${tag.slug}/page/${pageNum}/index.html`;
      files.set(fileKey, makeCompiledAsset(fileKey, finalTagHtml, "text/html; charset=utf-8"));
    }

    const tagMd = buildMarkdownTwinText({
      handle,
      origin,
      title: `${tag.name} - ${siteTitle}`,
      url: tagUrl,
      language: siteLang,
      updatedIso: isoDateOf(tagModMs),
      authors: [siteTitle],
      publicTags: [tag.name],
      bodySections: [
        tagPosts.map((p) => `- [${escapeMdLabel(p.title)}](${origin}${p.mdPath})${p.summary ? `: ${p.summary}` : ""}`).join("\n"),
      ],
    });
    files.set(`/tag/${tag.slug}.md`, makeCompiledAsset(`/tag/${tag.slug}.md`, tagMd, "text/markdown; charset=utf-8"));

    const tagRss = buildRssFeedXml({
      handle,
      origin,
      title: `${tag.name} - ${siteTitle}`,
      description: fallbackDesc,
      homeUrl: tagUrl,
      selfXmlUrl: `${tagUrl}/feed.xml`,
      updatedMs: tagModMs,
      posts: tagPosts,
    });
    const tagJson = buildJsonFeed({
      handle,
      origin,
      title: `${tag.name} - ${siteTitle}`,
      description: fallbackDesc,
      homeUrl: tagUrl,
      selfJsonUrl: `${tagUrl}/feed.json`,
      posts: tagPosts,
    });
    files.set(`/tag/${tag.slug}/feed.xml`, makeCompiledAsset(`/tag/${tag.slug}/feed.xml`, tagRss, "application/rss+xml; charset=utf-8"));
    files.set(
      `/tag/${tag.slug}/feed.json`,
      makeCompiledAsset(`/tag/${tag.slug}/feed.json`, tagJson, "application/feed+json; charset=utf-8"),
    );
    queryVariants.set(
      `/feed.xml?tag=${tag.slug}`,
      makeCompiledAsset(`/tag/${tag.slug}/feed.xml`, tagRss, "application/rss+xml; charset=utf-8"),
    );
    queryVariants.set(
      `/feed.json?tag=${tag.slug}`,
      makeCompiledAsset(`/tag/${tag.slug}/feed.json`, tagJson, "application/feed+json; charset=utf-8"),
    );
  }

  let homeIntroHtml = "";
  let homeIntroMd = "";
  if (homePages.length > 0) {
    const hp = homePages[0]!;
    if (hp.html) {
      homeIntroHtml = stripLegacyPortfolioBridge(hp.html, handle, origin || undefined).cleanedHtml;
    } else if (hp.markdown?.trim()) {
      homeIntroMd = hp.markdown.trim();
      const ms = compileManuscript(`# ${hp.title || siteTitle}\n\n${homeIntroMd}`);
      homeIntroHtml = ms ? renderManuscriptToHtmlAndExcerpt(ms, { siteOrigin: origin }).html : `<p>${escapeHtml(homeIntroMd)}</p>`;
    }
  }

  const featuredPosts = compiledPostCards.filter((p) => p.featured);
  const articlePosts = compiledPostCards.filter((p) => p.workKind === "article");
  const recapPosts = compiledPostCards.filter((p) => p.workKind === "recap");
  const recapSlugByEventPath = new Map<string, string>();
  for (const card of recapPosts) {
    if (card.eventPath && !recapSlugByEventPath.has(card.eventPath)) {
      recapSlugByEventPath.set(card.eventPath, card.slug);
    }
  }
  const orderedEvents = [...(input.events ?? [])]
    .map((ev) => {
      const autoRecapSlug = ev.recapSlug ?? recapSlugByEventPath.get(ev.path);
      return autoRecapSlug && autoRecapSlug !== ev.recapSlug ? { ...ev, recapSlug: autoRecapSlug } : ev;
    })
    .sort((a, b) => b.start - a.start);
  const totalHomePages = Math.max(1, Math.ceil(compiledPostCards.length / postsPerPage));

  const homeRealImage: GardenImageMeta | undefined = input.profile.cover?.src
    ? input.profile.cover
    : legacyExtracted?.ogImage
      ? { src: legacyExtracted.ogImage }
      : staticAssetEntries.has("/cover.webp")
        ? { src: `${basePrefix}/cover.webp` }
        : staticAssetEntries.has("/cover.jpg")
          ? { src: `${basePrefix}/cover.jpg` }
          : staticAssetEntries.has("/cover.png")
            ? { src: `${basePrefix}/cover.png` }
            : input.profile.avatarSrc && !input.profile.avatarSrc.startsWith("data:image/svg")
              ? {
                  src: input.profile.avatarSrc,
                  ...(input.profile.avatarWidth ? { width: input.profile.avatarWidth } : {}),
                  ...(input.profile.avatarHeight ? { height: input.profile.avatarHeight } : {}),
                }
              : undefined;

  const homeOgImg = await ensureOgImage({
    slug: "home",
    title: siteTitle,
    subtitle: explicitBio ?? input.profile.kicker,
    realImage: homeRealImage,
  });

  const homeFallbackDesc =
    explicitBio ||
    first50WordsExcerpt(homeIntroMd || legacyExtracted?.plainText || compiledPostCards[0]?.excerpt50 || "") ||
    `${siteTitle} (@${handle})`;

  for (let pageNum = 1; pageNum <= totalHomePages; pageNum++) {
    const pagePosts = compiledPostCards.slice((pageNum - 1) * postsPerPage, pageNum * postsPerPage);
    const prevHref = pageNum === 2 ? basePrefix : pageNum > 2 ? `${basePrefix}/page/${pageNum - 1}` : undefined;
    const nextHref = pageNum < totalHomePages ? `${basePrefix}/page/${pageNum + 1}` : undefined;

    const useLegacyHome = pageNum === 1 && legacyExtracted !== undefined && !input.theme?.homeTemplate;
    const rawHomeHtml = useLegacyHome
      ? populateLegacyHomeCollections(
          legacyExtracted.cleanedHtml,
          handle,
          compiledPostCards,
          orderedEvents,
          totalHomePages > 1 ? `${basePrefix}/page/2` : hasPublicArticleTag ? `${basePrefix}/tag/article` : undefined,
        )
      : Mustache.render(pageNum === 1 ? homeTemplate : tagTemplate, {
          site: { handle, title: siteTitle, homeHref: basePrefix, lang: siteLang },
          profile: {
            name: siteTitle,
            bio: explicitBio ?? "",
            tagline: explicitBio ?? "",
            kicker: input.profile.kicker ?? "",
            avatarSrc: input.profile.avatarSrc ? rewriteSiteAssetUrl(input.profile.avatarSrc, handle) : undefined,
          },
          hasAvatar: Boolean(input.profile.avatarSrc),
          avatarUrl: input.profile.avatarSrc ? rewriteSiteAssetUrl(input.profile.avatarSrc, handle) : "",
          coverFocal: { x: 50, y: 50 },
          hasLinks: openLinks.length > 0,
          links: openLinks.map((l) => ({ label: l.label, href: l.href, url: l.href })),
          homeIntroHtml: pageNum === 1 ? homeIntroHtml : "",
          hasPages: compiledPages.length > 0,
          pages: compiledPages,
          hasSets: pageNum === 1 && compiledSets.length > 0,
          sets: compiledSets,
          hasFeatured: pageNum === 1 && featuredPosts.length > 0,
          featured: featuredPosts,
          hasPosts: pagePosts.length > 0,
          posts: pagePosts,
          hasArticles: articlePosts.length > 0,
          articles: articlePosts,
          hasRecaps: recapPosts.length > 0,
          recaps: recapPosts,
          hasPublicTags: publicTags.length > 0,
          publicTags: publicTags.map((t) => ({ name: t.name, slug: t.slug, href: `${basePrefix}/tag/${t.slug}` })),
          hasEvents: pageNum === 1 && orderedEvents.length > 0,
          events: orderedEvents.map((ev) => ({
            ...ev,
            href: ev.recapSlug ? `${basePrefix}/${ev.recapSlug}` : ev.path,
            date: formatYmd(ev.start),
            startIso: isoDateOf(ev.start) ?? EPOCH_ISO,
          })),
          collection: {
            kind: "page",
            kicker: siteTitle,
            slug: `page-${pageNum}`,
            title: `${siteTitle} — Page ${pageNum}`,
            countLabel: `${compiledPostCards.length} posts`,
            posts: pagePosts,
            externalItems: [],
          },
          pagination: {
            page: pageNum,
            totalPages: totalHomePages,
            hasNavigation: totalHomePages > 1,
            ...(prevHref ? { prevHref } : {}),
            ...(nextHref ? { nextHref } : {}),
          },
        });

    const selfPageUrl = pageNum === 1 ? homeUrl : `${homeUrl}/page/${pageNum}`;
    const homeTitleText = pageNum === 1 ? siteTitle : `${siteTitle} (Page ${pageNum})`;
    const homeMeta: string[] = [
      `<meta name="robots" content="${noindex ? "noindex" : "max-image-preview:large"}">`,
      ...(pageNum === 1 && explicitBio ? [`<meta name="description" content="${escapeHtml(explicitBio)}">`] : []),
      `<link rel="canonical" href="${escapeHtml(selfPageUrl)}">`,
      ...(prevHref ? [`<link rel="prev" href="${escapeHtml(`${origin}${prevHref}`)}">`] : []),
      ...(nextHref ? [`<link rel="next" href="${escapeHtml(`${origin}${nextHref}`)}">`] : []),
      `<link rel="alternate" type="application/rss+xml" title="${escapeHtml(siteTitle)}" href="${escapeHtml(`${homeUrl}/feed.xml`)}">`,
      `<link rel="alternate" type="application/feed+json" title="${escapeHtml(siteTitle)}" href="${escapeHtml(`${homeUrl}/feed.json`)}">`,
    ];

    if (pageNum === 1) {
      const homeJsonLd = {
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "WebSite",
            "@id": `${homeUrl}#website`,
            url: homeUrl,
            name: siteTitle,
            ...(explicitBio ? { description: explicitBio } : {}),
            inLanguage: siteLang,
            publisher: { "@id": `${homeUrl}#person` },
          },
          {
            "@type": "ProfilePage",
            "@id": `${homeUrl}#profilepage`,
            url: homeUrl,
            name: siteTitle,
            isPartOf: { "@id": `${homeUrl}#website` },
            mainEntity: { "@id": `${homeUrl}#person` },
          },
          {
            "@type": "Person",
            "@id": `${homeUrl}#person`,
            name: siteTitle,
            url: homeUrl,
            identifier: input.did,
            ...(explicitBio ? { description: explicitBio } : {}),
            image: homeOgImg.url,
            ...(sameAs.length > 0 ? { sameAs } : {}),
          },
        ],
      };

      homeMeta.push(
        `<meta property="og:site_name" content="${escapeHtml(siteTitle)}">`,
        '<meta property="og:type" content="profile">',
        `<meta property="og:title" content="${escapeHtml(siteTitle)}">`,
        `<meta property="og:description" content="${escapeHtml(homeFallbackDesc)}">`,
        `<meta property="og:url" content="${escapeHtml(homeUrl)}">`,
        `<meta property="og:image" content="${escapeHtml(homeOgImg.url)}">`,
        ...(homeOgImg.width ? [`<meta property="og:image:width" content="${homeOgImg.width}">`] : []),
        ...(homeOgImg.height ? [`<meta property="og:image:height" content="${homeOgImg.height}">`] : []),
        '<meta name="twitter:card" content="summary_large_image">',
        `<meta name="twitter:title" content="${escapeHtml(siteTitle)}">`,
        `<meta name="twitter:description" content="${escapeHtml(homeFallbackDesc)}">`,
        `<meta name="twitter:image" content="${escapeHtml(homeOgImg.url)}">`,
        `<script type="application/ld+json">${escapeJsonLd(homeJsonLd)}</script>`,
      );
    }

    const finalHomeHtml = injectHeadTagsIntoHtml(rawHomeHtml, {
      lang: siteLang,
      title: homeTitleText,
      metaTags: homeMeta,
      ...(unclaimedSeat ? { unclaimedSeatHandle: handle } : {}),
    });

    const homePath = pageNum === 1 ? "/index.html" : `/page/${pageNum}/index.html`;
    files.set(homePath, makeCompiledAsset(homePath, finalHomeHtml, "text/html; charset=utf-8"));
  }

  const homeMdSections: string[] = [];
  if (explicitBio) homeMdSections.push(explicitBio);
  if (homeIntroMd) homeMdSections.push(homeIntroMd);
  if (openLinks.length > 0) {
    homeMdSections.push(`## Links\n\n${openLinks.map((l) => `- [${escapeMdLabel(l.label)}](${l.href})`).join("\n")}`);
  }
  if (compiledPages.length > 0 || compiledSets.length > 0) {
    const items = [
      ...compiledPages.map((p) => `- [${escapeMdLabel(p.title)}](${origin}${p.mdPath})`),
      ...compiledSets.map((s) => `- [${escapeMdLabel(s.title)}](${origin}${s.mdPath}) (${s.countLabel})`),
    ];
    homeMdSections.push(`## Pages\n\n${items.join("\n")}`);
  }
  if (articlePosts.length > 0) {
    homeMdSections.push(
      `## Posts\n\n${articlePosts.map((p) => `- [${escapeMdLabel(p.title)}](${origin}${p.mdPath})${p.summary ? `: ${p.summary}` : ""}`).join("\n")}`,
    );
  }
  if (recapPosts.length > 0) {
    homeMdSections.push(
      `## Talks & Recaps\n\n${recapPosts.map((p) => `- [${escapeMdLabel(p.title)}](${origin}${p.mdPath})${p.summary ? `: ${p.summary}` : ""}`).join("\n")}`,
    );
  }
  if (orderedEvents.length > 0) {
    homeMdSections.push(
      `## Events\n\n${orderedEvents.map((ev) => `- [${escapeMdLabel(ev.title)}](${origin}${ev.path}) (${formatYmd(ev.start)})`).join("\n")}`,
    );
  }
  const homeMd = buildMarkdownTwinText({
    handle,
    origin,
    title: siteTitle,
    url: homeUrl,
    language: siteLang,
    description: explicitBio,
    updatedIso: isoDateOf(latestSiteModMs),
    authors: [siteTitle],
    bodySections: homeMdSections,
  });
  files.set("/index.md", makeCompiledAsset("/index.md", homeMd, "text/markdown; charset=utf-8"));

  const llmsHeaderLines: string[] = [
    `# ${siteTitle} (@${handle})`,
    "",
    `> ${(explicitBio || homeFallbackDesc).replace(/\s+/g, " ").trim()}`,
  ];
  const llmsSections: string[] = [];
  if (compiledPages.length > 0 || compiledSets.length > 0) {
    const rows = [
      ...compiledPages.map((p) => `- [${escapeMdLabel(p.title)}](${origin}${p.mdPath})${p.summary ? `: ${p.summary}` : ""}`),
      ...compiledSets.map((s) => `- [${escapeMdLabel(s.title)}](${origin}${s.mdPath}): ${s.description ?? s.countLabel}`),
    ];
    llmsSections.push(`## Pages\n\n${rows.join("\n")}`);
  }
  if (articlePosts.length > 0) {
    const rows = articlePosts.map(
      (p) => `- [${escapeMdLabel(p.title)}](${origin}${p.mdPath})${p.summary ? `: ${p.summary.replace(/\s+/g, " ").slice(0, 180)}` : ""}`,
    );
    llmsSections.push(`## Posts\n\n${rows.join("\n")}`);
  }
  if (recapPosts.length > 0) {
    const rows = recapPosts.map(
      (p) => `- [${escapeMdLabel(p.title)}](${origin}${p.mdPath})${p.summary ? `: ${p.summary.replace(/\s+/g, " ").slice(0, 180)}` : ""}`,
    );
    llmsSections.push(`## Talks & Recaps\n\n${rows.join("\n")}`);
  }
  const optionalRows: string[] = [
    `- [Full Markdown Corpus](${homeUrl}/llms-full.txt): Complete articles, recaps, and pages`,
    `- [RSS Feed](${homeUrl}/feed.xml): Latest posts and recaps`,
    `- [JSON Feed](${homeUrl}/feed.json): JSON Feed 1.1 stream`,
    `- [Sitemap](${homeUrl}/sitemap.xml): Public self-canonical URLs`,
    ...publicTags.map((t) => `- [Tag: ${escapeMdLabel(t.name)}](${homeUrl}/tag/${t.slug}.md)`),
    ...orderedEvents.slice(0, 20).map((ev) => `- [Event: ${escapeMdLabel(ev.title)}](${origin}${ev.path}): ${formatYmd(ev.start)}`),
  ];
  llmsSections.push(`## Optional\n\n${optionalRows.join("\n")}`);

  let llmsTxt = `${llmsHeaderLines.join("\n")}\n\n${llmsSections.join("\n\n")}\n`;
  if (utf8ByteLength(llmsTxt) > MAX_LLMS_TXT_BYTES) {
    const trimmedLines: string[] = [];
    let used = 0;
    for (const line of llmsTxt.split("\n")) {
      const nextBytes = utf8ByteLength(`${line}\n`);
      if (used + nextBytes > MAX_LLMS_TXT_BYTES - 2) break;
      trimmedLines.push(line);
      used += nextBytes;
    }
    llmsTxt = `${trimmedLines.join("\n")}\n`;
  }
  files.set("/llms.txt", makeCompiledAsset("/llms.txt", llmsTxt, "text/plain; charset=utf-8"));

  let llmsFull = llmsTxt;
  let llmsFullBytes = utf8ByteLength(llmsFull);
  const appendFullBlock = (heading: string, url: string, publishedIso: string | undefined, bodyMd: string): boolean => {
    if (!bodyMd.trim()) return true;
    const block = `\n---\n\n# ${heading}\n\nURL: ${url}${publishedIso ? `\nPublished: ${publishedIso}` : ""}\n\n${bodyMd.trim()}\n`;
    const len = utf8ByteLength(block);
    if (llmsFullBytes + len > MAX_LLMS_FULL_BYTES) return false;
    llmsFull += block;
    llmsFullBytes += len;
    return true;
  };
  for (const p of compiledPages) {
    if (!appendFullBlock(p.title, `${origin}${p.mdPath}`, p.lastmod, p.bodyMarkdown)) break;
  }
  for (const p of compiledPostCards) {
    if (!appendFullBlock(p.title, `${origin}${p.mdPath}`, p.publishedIso, p.bodyMarkdown)) break;
  }
  if (utf8ByteLength(llmsFull) > MAX_LLMS_FULL_BYTES) {
    llmsFull = `${truncateUtf8Bytes(llmsFull, MAX_LLMS_FULL_BYTES - 1)}\n`;
  }
  files.set("/llms-full.txt", makeCompiledAsset("/llms-full.txt", llmsFull, "text/plain; charset=utf-8"));

  const mainRss = buildRssFeedXml({
    handle,
    origin,
    title: siteTitle,
    description: homeFallbackDesc,
    homeUrl,
    selfXmlUrl: `${homeUrl}/feed.xml`,
    updatedMs: latestSiteModMs,
    posts: compiledPostCards,
  });
  const mainJson = buildJsonFeed({
    handle,
    origin,
    title: siteTitle,
    description: homeFallbackDesc,
    homeUrl,
    selfJsonUrl: `${homeUrl}/feed.json`,
    avatarUrl: homeRealImage ? homeOgImg.url : undefined,
    posts: compiledPostCards,
  });
  files.set("/feed.xml", makeCompiledAsset("/feed.xml", mainRss, "application/rss+xml; charset=utf-8"));
  files.set("/feed.json", makeCompiledAsset("/feed.json", mainJson, "application/feed+json; charset=utf-8"));

  const articlesOnlyRss = buildRssFeedXml({
    handle,
    origin,
    title: `${siteTitle} — Articles`,
    description: homeFallbackDesc,
    homeUrl,
    selfXmlUrl: `${homeUrl}/feed.xml?scope=articles`,
    updatedMs: latestSiteModMs,
    posts: articlePosts,
  });
  const articlesOnlyJson = buildJsonFeed({
    handle,
    origin,
    title: `${siteTitle} — Articles`,
    description: homeFallbackDesc,
    homeUrl,
    selfJsonUrl: `${homeUrl}/feed.json?scope=articles`,
    avatarUrl: homeRealImage ? homeOgImg.url : undefined,
    posts: articlePosts,
  });
  queryVariants.set("/feed.xml?scope=articles", makeCompiledAsset("/feed.xml", articlesOnlyRss, "application/rss+xml; charset=utf-8"));
  queryVariants.set("/feed.json?scope=articles", makeCompiledAsset("/feed.json", articlesOnlyJson, "application/feed+json; charset=utf-8"));

  const sitemapRows: string[] = [];
  if (!noindex) {
    const pushUrl = (loc: string, lastmod: string | undefined, imageLoc?: string | undefined) => {
      const parts = ["  <url>", `    <loc>${escapeXml(loc)}</loc>`];
      if (lastmod) parts.push(`    <lastmod>${escapeXml(lastmod)}</lastmod>`);
      if (imageLoc && (imageLoc.startsWith("http://") || imageLoc.startsWith("https://"))) {
        parts.push(`    <image:image><image:loc>${escapeXml(imageLoc)}</image:loc></image:image>`);
      }
      parts.push("  </url>");
      sitemapRows.push(parts.join("\n"));
    };

    const siteLastModIso = isoDateOf(latestSiteModMs);
    pushUrl(homeUrl, siteLastModIso, homeRealImage ? homeOgImg.url : undefined);
    for (const p of compiledPages) {
      pushUrl(`${origin}${p.href}`, p.lastmod ?? siteLastModIso);
    }
    for (const s of compiledSets) {
      pushUrl(`${origin}${s.href}`, s.lastmod ?? siteLastModIso);
    }
    for (const post of compiledPostCards) {
      if (post.canonicalUrl !== `${origin}${post.href}`) continue;
      const realCoverUrl = post.cover?.src
        ? post.cover.src.startsWith("http://") || post.cover.src.startsWith("https://")
          ? post.cover.src
          : `${origin}${rewriteSiteAssetUrl(post.cover.src, handle)}`
        : undefined;
      pushUrl(`${origin}${post.href}`, post.updatedIso, realCoverUrl);
    }
    for (const tag of publicTags) {
      const tagPosts = compiledPostCards.filter((p) => p.publicTags.some((t) => t.slug === tag.slug));
      if (tagPosts.length === 0) continue;
      const tagModIso = isoDateOf(Math.max(...tagPosts.map((p) => p.updatedAt)));
      pushUrl(`${homeUrl}/tag/${tag.slug}`, tagModIso);
    }
  }
  const sitemapXmlText = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">',
    ...sitemapRows,
    "</urlset>",
    "",
  ].join("\n");
  files.set("/sitemap.xml", makeCompiledAsset("/sitemap.xml", sitemapXmlText, "application/xml; charset=utf-8"));

  return {
    handle,
    did: input.did,
    unclaimedSeat,
    noindex,
    designHash,
    ...(latestSiteModMs > 0 ? { lastmod: isoDateOf(latestSiteModMs) } : {}),
    allocated,
    files,
    queryVariants,
    redirects,
    ogCards,
    publicTags,
  };
}
