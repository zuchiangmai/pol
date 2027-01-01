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
import { archiveSlugTitleOf } from "./public-articles.ts";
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
const THEME_TEMPLATE_PATHS = [
  "/home.html",
  "/post.html",
  "/page.html",
  "/tag.html",
  "/templates/home.html",
  "/templates/post.html",
  "/templates/page.html",
  "/templates/tag.html",
] as const;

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

type ArticlesWords = readonly [index: string, article: string, recap: string];
const ARTICLES_WORDS_EN: ArticlesWords = ["Articles", "Article", "Recap"];
const ARTICLES_WORDS: Readonly<Record<string, ArticlesWords>> = {
  en: ARTICLES_WORDS_EN,
  zh: ["文章", "文章", "回顾稿"],
  "zh-hant": ["文章", "文章", "回顧稿"],
  th: ["บทความ", "บทความ", "บทสรุป"],
  vi: ["Bài viết", "Bài viết", "Tóm lược"],
  id: ["Artikel", "Artikel", "Rangkuman"],
  ja: ["記事", "記事", "レポート"],
  ko: ["글", "글", "요약"],
  ru: ["Статьи", "Статья", "Обзор"],
  es: ["Artículos", "Artículo", "Resumen"],
  pt: ["Artigos", "Artigo", "Resumo"],
  de: ["Artikel", "Artikel", "Rückblick"],
  fr: ["Articles", "Article", "Compte rendu"],
  hi: ["लेख", "लेख", "सारांश"],
};

const COLLECTION_POSTS_SECTION = /\{\{#\s*collection\.posts\s*\}\}[\s\S]*?\{\{\/\s*collection\.posts\s*\}\}/;
const ARTICLES_LIST_TEMPLATE = `<style>
    .g-articles { box-sizing: border-box; width: 100%; grid-column: 1 / -1; container-type: inline-size; }
    .g-articles .g-article { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 7fr); gap: clamp(20px, 4.4cqi, 52px); align-items: center; padding: 32px 0; color: inherit; text-decoration: none; }
    .g-articles .g-article + .g-article { border-top: 1px solid var(--lib-rule, color-mix(in srgb, currentColor 18%, transparent)); }
    .g-articles .g-article.no-cover { grid-template-columns: minmax(0, 1fr); }
    .g-articles img { display: block; width: 100%; height: auto; margin: 0; }
    .g-articles .g-article-text { display: grid; gap: 10px; min-width: 0; }
    .g-articles .g-article-meta { font-family: var(--lib-font, inherit); font-size: 13px; line-height: 1.6; color: var(--lib-accent, inherit); }
    .g-articles h2 { margin: 0; font-family: var(--lib-head, inherit); font-weight: var(--lib-weight, 600); font-size: clamp(21px, 2.7cqi, 32px); line-height: 1.36; letter-spacing: 0; text-wrap: pretty; }
    .g-articles p { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; max-width: 44em; margin: 0; font-size: 16px; line-height: 1.7; opacity: 0.82; }
    .g-articles .g-article:hover h2 { color: var(--lib-accent, inherit); }
    @container (max-width: 600px) {
      .g-articles .g-article { grid-template-columns: minmax(0, 1fr); gap: 16px; padding: 24px 0 28px; }
      .g-articles p { font-size: 15px; }
    }
  </style>
  <div class="g-articles">
    {{#collection.posts}}
    <a class="g-article{{^hasCover}} no-cover{{/hasCover}}" href="{{&href}}">
      {{#hasCover}}<img src="{{&coverUrl}}" alt="" loading="lazy" decoding="async"{{#cover.width}} width="{{cover.width}}"{{/cover.width}}{{#cover.height}} height="{{cover.height}}"{{/cover.height}} />{{/hasCover}}
      <div class="g-article-text">
        <span class="g-article-meta">{{typeLabel}} · <time datetime="{{publishedIso}}">{{date}}</time></span>
        <h2 lang="{{lang}}">{{title}}</h2>
        {{#summary}}<p lang="{{lang}}">{{summary}}</p>{{/summary}}
      </div>
    </a>
    {{/collection.posts}}
  </div>`;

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
  readonly dateLabel?: string | undefined;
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
  readonly now?: number | undefined;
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

function isoLastmodOf(ms: number | undefined, now: number): string | undefined {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return undefined;
  return new Date(Math.min(ms, now)).toISOString();
}

function rfc2822DateOf(ms: number | undefined): string {
  return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? new Date(ms).toUTCString() : new Date(0).toUTCString();
}

function formatYmd(ms: number | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "";
  return new Date(ms).toISOString().slice(0, 10);
}

const localDays = new Map<string, Intl.DateTimeFormat | undefined>();

function eventDay({ start, tz }: Pick<GardenEventInput, "start" | "tz">): string {
  if (!tz || formatYmd(start) === "") return formatYmd(start);
  if (!localDays.has(tz)) {
    let format: Intl.DateTimeFormat | undefined;
    try {
      format = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    } catch {}
    localDays.set(tz, format);
  }
  const parts = localDays.get(tz)?.formatToParts(start);
  const part = (type: "year" | "month" | "day") => parts?.find((one) => one.type === type)?.value ?? "";
  return parts ? `${part("year")}-${part("month")}-${part("day")}` : formatYmd(start);
}

function articlesWordsIn(lang: string): ArticlesWords {
  for (let tag = lang.toLowerCase(); tag; tag = tag.slice(0, Math.max(0, tag.lastIndexOf("-")))) {
    const words = ARTICLES_WORDS[tag];
    if (words) return words;
  }
  return ARTICLES_WORDS_EN;
}

function longDateFormat(lang: string): Intl.DateTimeFormat {
  const options = { dateStyle: "long", calendar: "gregory", timeZone: "UTC" } as const;
  try {
    return new Intl.DateTimeFormat(lang, options);
  } catch {
    return new Intl.DateTimeFormat("en", options);
  }
}

function matchEditionLang<T>(entries: readonly T[], lang: string, langOf: (entry: T) => string): T | undefined {
  const want = lang.toLowerCase();
  const primary = want.split("-")[0];
  return entries.find((e) => langOf(e).toLowerCase() === want) ?? entries.find((e) => langOf(e).toLowerCase().split("-")[0] === primary);
}

function oneEditionPerLang(work: GardenWorkInput): GardenWorkInput {
  const shown = new Map<string, GardenWorkEditionInput>();
  for (const edition of work.editions) {
    const lang = edition.lang.toLowerCase();
    if (edition.isDefault || !shown.has(lang)) shown.set(lang, edition);
  }
  return shown.size === work.editions.length ? work : { ...work, editions: [...shown.values()] };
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
  return /^(?:[/?&%]|[a-z][a-z0-9+.-]*:)/i.test(trimmed) ? trimmed : `/@${handle}/${trimmed}`;
}

function rewriteLocalUrls(node: ElementNode, handle: string): void {
  const attrs = node.attributes;
  const name = (node.name ?? "").toLowerCase();
  for (const key of ["src", "href", "xlink:href", "poster"]) {
    const raw = attrs[key]?.replaceAll("&#x2F;", "/").trim();
    if (!raw || (raw.startsWith("/") && (name === "a" || name === "area"))) continue;
    const next = rewriteSiteAssetUrl(raw, handle);
    if (next !== raw) attrs[key] = next;
  }
  if (attrs.srcset && !attrs.srcset.includes("data:")) {
    attrs.srcset = attrs.srcset.replace(/(^|,)(\s*)([^\s,]+)/g, (_, comma: string, gap: string, url: string) => {
      return `${comma}${gap}${rewriteSiteAssetUrl(url.replaceAll("&#x2F;", "/"), handle)}`;
    });
  }
  if (attrs.style?.includes("url(")) attrs.style = rewriteCssAssetUrls(attrs.style, handle);
  if (name !== "style") return;
  for (const child of node.children) if (child.type === TEXT_NODE) child.value = rewriteCssAssetUrls(child.value, handle);
}

function rewriteCssAssetUrls(cssText: string, handle: string): string {
  return cssText.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, quote: string, rawPath: string) => {
    const next = rewriteSiteAssetUrl(rawPath, handle);
    return next === rawPath ? full : `url(${quote}${next}${quote})`;
  });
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

/** Builds the default clean 4-file pure static Mustache templates (`home.html`, `post.html`, `page.html`, `tag.html`). */
export function buildDefaultGardenThemeTemplates(options?: {
  readonly bg?: string | undefined;
  readonly ink?: string | undefined;
  readonly accent?: string | undefined;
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
  const markHeader = `<div class="g-topbar"><a class="g-back" href="{{site.homeHref}}">← {{profile.name}}</a>{{^collection.isArticles}}{{#site.articlesHref}}<a href="{{&site.articlesHref}}">{{site.articlesLabel}}</a>{{/site.articlesHref}}{{/collection.isArticles}}</div>`;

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
    .g-hero { position: relative; }
    .g-hero-id { display: flex; align-items: center; gap: 18px; flex-wrap: wrap; }
    .g-hero-articles { position: absolute; top: -28px; right: 0; font: 13.5px/1.4 system-ui, -apple-system, sans-serif; color: inherit; text-decoration: none; }
    .g-hero-articles:hover { color: var(--lib-accent); }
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
  ${sharedCss}
</head>
<body>
  <main class="g-shell">
    <header class="g-hero">
      {{#site.articlesHref}}<a class="g-hero-articles" href="{{&site.articlesHref}}">{{site.articlesLabel}}</a>{{/site.articlesHref}}
      <div class="g-hero-id">
        {{#profile.hasAvatar}}<img class="g-avatar" src="{{&profile.avatarUrl}}" alt="{{profile.name}}" />{{/profile.hasAvatar}}
        <div>
          {{#profile.kicker}}<div class="g-kicker">{{profile.kicker}}</div>{{/profile.kicker}}
          <h1><a href="{{site.homeHref}}" style="text-decoration:none">{{profile.name}}</a></h1>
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
      {{#profile.hasLinks}}
      <nav class="g-links" aria-label="Links">
        {{#profile.links}}<a href="{{&url}}" rel="me noopener noreferrer">{{label}}</a>{{/profile.links}}
      </nav>
      {{/profile.hasLinks}}
    </header>

    {{#homeIntroHtml}}<section class="g-intro g-prose">{{{homeIntroHtml}}}</section>{{/homeIntroHtml}}

    {{#hasFeatured}}
    <section class="g-sec" data-section="featured">
      <div class="g-sec-head"><h2>Featured</h2></div>
      <div class="g-list">
        {{#featured}}
        <a class="g-card {{postClass}}" href="{{&href}}">
          <div class="g-meta"><span class="g-badge g-badge-kind">{{typeLabel}}</span>{{#date}}<time datetime="{{publishedIso}}">{{date}}</time>{{/date}}</div>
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
        {{#hasTags}}
        <div class="g-tags" style="margin-top:0">
          {{#tags}}<a href="{{&href}}">{{name}}</a>{{/tags}}
        </div>
        {{/hasTags}}
      </div>
      <div class="g-list">
        {{#posts}}
        <a class="g-card {{postClass}}" href="{{&href}}">
          <div class="g-meta"><span class="g-badge g-badge-kind">{{typeLabel}}</span>{{#date}}<time datetime="{{publishedIso}}">{{date}}</time>{{/date}}{{#eventTitle}}<span>· {{eventTitle}}</span>{{/eventTitle}}</div>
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
        <a class="g-ev-row" href="{{&actionHref}}">
          <div>
            <strong>{{title}}</strong>
            {{#hasPlace}}<div class="g-ev-sub">{{place}}</div>{{/hasPlace}}
          </div>
          <time class="g-meta" datetime="{{startIso}}">{{date}} · {{actionLabel}}</time>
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
  ${sharedCss}
</head>
<body class="{{post.postClass}}">
  <main class="g-shell">
    ${markHeader}
    <article class="{{post.postClass}}">
      <header class="g-post-head">
        <div class="g-meta">
          <span class="g-badge g-badge-kind">{{post.typeLabel}}</span>
          {{#post.date}}<time datetime="{{post.publishedIso}}">{{post.date}}</time>{{/post.date}}
          {{#post.publicTags}}<a href="{{&href}}" style="color:var(--lib-accent);text-decoration:none">{{name}}</a>{{/post.publicTags}}
        </div>
        <h1>{{post.title}}</h1>
        {{#post.hasSubtitle}}<p class="g-post-sub">{{post.subtitle}}</p>{{/post.hasSubtitle}}
        {{#post.hasSummary}}<p class="g-post-sub">{{post.summary}}</p>{{/post.hasSummary}}
        {{#post.bylineHtml}}<div class="g-byline">{{{post.bylineHtml}}}</div>{{/post.bylineHtml}}
      </header>
      {{#post.showHeroCover}}
      <figure class="g-cover"><img src="{{&post.coverUrl}}" alt="{{post.coverAlt}}" /></figure>
      {{/post.showHeroCover}}
      <div class="g-prose">{{{post.bodyHtml}}}</div>
      {{#post.hasEvent}}
      <aside class="g-event-box">
        <span>Session: </span><a href="{{&post.eventHref}}">{{post.eventTitle}}</a>{{#post.eventDate}} · <time datetime="{{post.eventStartIso}}">{{post.eventDate}}</time>{{/post.eventDate}}
      </aside>
      {{/post.hasEvent}}
      {{#post.series}}
      <nav class="g-series-nav" aria-label="Series navigation">
        <div style="margin-bottom:10px">Part of <a href="{{&setHref}}" style="color:var(--lib-accent);text-decoration:none;font-weight:600">{{setTitle}}</a></div>
        <div class="g-series-links">
          <span>{{#hasPrev}}<a href="{{&prevHref}}">← {{prevTitle}}</a>{{/hasPrev}}</span>
          <span>{{#hasNext}}<a href="{{&nextHref}}">{{nextTitle}} →</a>{{/hasNext}}</span>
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
  ${sharedCss}
</head>
<body class="{{page.postClass}}">
  <main class="g-shell">
    ${markHeader}
    <article class="{{page.postClass}}">
      <header class="g-post-head">
        <h1>{{page.title}}</h1>
        {{#page.hasSummary}}<p class="g-post-sub">{{page.summary}}</p>{{/page.hasSummary}}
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
  ${sharedCss}
</head>
<body>
  <main class="g-shell">
    ${markHeader}
    <header class="g-post-head">
      <div class="g-meta"><span>{{collection.kicker}}</span>{{#collection.countLabel}} · <span>{{collection.countLabel}}</span>{{/collection.countLabel}}</div>
      <h1>{{collection.title}}</h1>
      {{#collection.hasDescription}}<p class="g-post-sub">{{collection.description}}</p>{{/collection.hasDescription}}
    </header>
    <div class="g-list">
      {{#collection.posts}}
      <a class="g-card {{postClass}}" href="{{&href}}">
        <div class="g-meta"><span class="g-badge g-badge-kind">{{typeLabel}}</span>{{#date}}<time datetime="{{publishedIso}}">{{date}}</time>{{/date}}</div>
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

interface StaticArticlesLink {
  readonly href: string;
  readonly url: string;
  readonly label: string;
  readonly legacy: boolean;
}

function connectStaticArticles(body: ElementNode, link: StaticArticlesLink): void {
  let slot: ElementNode | undefined;
  let footer: ElementNode | undefined;
  let connected = false;
  const visit = (el: ElementNode) => {
    const tag = el.name.toLowerCase();
    const attrs = el.attributes;
    if (IGNORED_TEXT_TAGS.has(tag) || attrs["aria-hidden"] === "true") return;
    if (
      tag === "button" &&
      attrs["data-garden-portfolio"] === "articles" &&
      "hidden" in attrs &&
      el.children.every((n) => n.type === TEXT_NODE && !n.value.trim())
    )
      slot ??= el;
    if ("hidden" in attrs) return;
    if (tag === "a" && attrs.href) {
      const href = decodeHTMLAttribute(attrs.href).trim().split(/[?#]/)[0]?.replace(/\/$/, "");
      if (href === link.href || href === link.url || href === "articles" || href === "./articles") connected = true;
    }
    if (tag === "footer") footer ??= el;
    for (const child of el.children) if (child.type === ELEMENT_NODE) visit(child);
  };
  visit(body);
  if (connected || (!slot && !link.legacy)) return;
  const anchor = parse(`<a href="${escapeHtml(link.href)}" style="color:inherit;text-underline-offset:.22em">${escapeHtml(link.label)}</a>`)
    .children[0];
  if (anchor?.type !== ELEMENT_NODE) return;
  if (slot) {
    if (slot.attributes.class) anchor.attributes.class = slot.attributes.class;
    slot.name = anchor.name;
    slot.attributes = anchor.attributes;
    slot.children = anchor.children;
  } else {
    const nav = footer?.children.find((child) => child.type === ELEMENT_NODE && child.name === "nav" && !("hidden" in child.attributes));
    (nav?.type === ELEMENT_NODE ? nav : (footer ?? body)).children.unshift(anchor);
  }
}

function injectHeadTagsIntoHtml(
  rawHtml: string,
  options: {
    readonly handle: string;
    readonly lang: string;
    readonly title: string;
    readonly metaTags: readonly string[];
    readonly bodyClass?: string | undefined;
    readonly unclaimedSeatHandle?: string | undefined;
    readonly baseHref?: string | undefined;
    readonly staticArticles?: StaticArticlesLink;
  },
): string {
  const tree = parse(rawHtml);
  let htmlEl: ElementNode | undefined;
  let headEl: ElementNode | undefined;
  let bodyEl: ElementNode | undefined;
  const ownBase = options.baseHref !== undefined || /<base[\s>]/i.test(rawHtml);

  walkSync(tree, (node) => {
    if (node.type !== ELEMENT_NODE) return;
    const el = node as ElementNode;
    const name = (el.name ?? "").toLowerCase();
    if (!ownBase) rewriteLocalUrls(el, options.handle);
    for (const [key, value] of Object.entries(el.attributes)) {
      if (value.includes('"')) el.attributes[key] = value.replaceAll('"', "&quot;");
    }
    if (name === "html" && !htmlEl) htmlEl = el;
    else if (name === "head" && !headEl) headEl = el;
    else if (name === "body" && !bodyEl) bodyEl = el;
  });

  if (htmlEl && options.lang && BCP47_LANG.test(options.lang)) {
    htmlEl.attributes.lang = options.lang;
  }
  if (bodyEl && options.staticArticles) connectStaticArticles(bodyEl, options.staticArticles);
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
    let hasBase = false;
    headEl.children = headEl.children.filter((child) => {
      if (child.type !== ELEMENT_NODE) return true;
      const el = child as ElementNode;
      const tag = (el.name ?? "").toLowerCase();
      const attrs = el.attributes ?? {};
      if (tag === "title") return false;
      if (tag === "base") hasBase = true;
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
    if (!hasBase) headEl.children.unshift(...parse(baseTagOf(options.baseHref)).children);
  }

  return renderSync(tree);
}

function plainBaseOf(basePrefix: string, assetPath: string): string {
  const dir = assetPath.slice(0, assetPath.lastIndexOf("/") + 1);
  return `${basePrefix}${dir.startsWith("/") ? dir : `/${dir}`}`;
}

function baseTagOf(href: string | undefined): string {
  return href ? `<base href="${escapeHtml(href)}" target="_top">` : '<base target="_top">';
}

function injectBaseIntoHtml(rawHtml: string, baseHref: string): string {
  if (/<base[\s>]/i.test(rawHtml)) return rawHtml;
  const tag = baseTagOf(baseHref);
  const headOpen = /<head\b[^>]*>/i.exec(rawHtml);
  if (headOpen)
    return `${rawHtml.slice(0, headOpen.index + headOpen[0].length)}${tag}${rawHtml.slice(headOpen.index + headOpen[0].length)}`;
  const htmlOpen = /<html\b[^>]*>/i.exec(rawHtml);
  if (htmlOpen)
    return `${rawHtml.slice(0, htmlOpen.index + htmlOpen[0].length)}<head>${tag}</head>${rawHtml.slice(htmlOpen.index + htmlOpen[0].length)}`;
  return `${tag}${rawHtml}`;
}

interface HtmlDocumentMeta {
  readonly lang?: string | undefined;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly ogImage?: string | undefined;
  readonly ogType?: "website" | "article" | undefined;
  readonly plainText: string;
  readonly sameAs: readonly string[];
}

function readHtmlDocumentMeta(html: string, siteOrigin?: string): HtmlDocumentMeta {
  const tree = parse(html);
  const sameAs = new Set<string>();
  let lang: string | undefined;
  let title = "";
  let heading = "";
  const metaMap = new Map<string, string>();
  walkSync(tree, (node) => {
    if (node.type !== ELEMENT_NODE) return;
    const el = node as ElementNode;
    const tag = (el.name ?? "").toLowerCase();
    const attrs = el.attributes ?? {};
    if ((tag === "a" || tag === "link") && attrs.href && sameAs.size < MAX_SAME_AS_ITEMS) {
      const isRelMe = Boolean(attrs.rel && /(?:^|\s)me(?:$|\s)/i.test(attrs.rel));
      const ext = parseExternalProfileUrl(decodeHTMLAttribute(attrs.href), siteOrigin, !isRelMe);
      if (ext) sameAs.add(ext);
    }
    if (tag === "html" && !lang && attrs.lang) {
      const candidate = decodeHTMLAttribute(attrs.lang).trim();
      if (BCP47_LANG.test(candidate)) lang = candidate;
    } else if (tag === "meta") {
      const key = (attrs.property || attrs.name || "").toLowerCase();
      if (key && attrs.content && !metaMap.has(key)) metaMap.set(key, decodeHTMLAttribute(attrs.content).replace(/\s+/g, " ").trim());
    } else if (tag === "title" && !title) {
      const pieces: string[] = [];
      for (const child of el.children) if (child.type === TEXT_NODE) pieces.push(child.value);
      title = decodeHTML(pieces.join(" ")).replace(/\s+/g, " ").trim();
    } else if (tag === "h1" && !heading) {
      const pieces: string[] = [];
      collectPlainTextFromAst(el, pieces);
      heading = decodeHTML(pieces.join(" ")).replace(/\s+/g, " ").trim();
    }
  });
  const plainPieces: string[] = [];
  for (const child of tree.children) collectPlainTextFromAst(child, plainPieces);
  const ogType = (metaMap.get("og:type") ?? "").toLowerCase();
  const ogImage = metaMap.get("og:image") || metaMap.get("twitter:image");
  const resolvedTitle = metaMap.get("og:title") || title || heading;
  const description = metaMap.get("description") || metaMap.get("og:description");
  return {
    ...(lang ? { lang } : {}),
    ...(resolvedTitle ? { title: resolvedTitle } : {}),
    ...(description ? { description } : {}),
    ...(ogImage && !ogImage.startsWith("data:") ? { ogImage } : {}),
    ...(ogType === "article" || ogType === "website" ? { ogType } : {}),
    plainText: decodeHTML(plainPieces.join(" ")).replace(/\s+/g, " ").trim(),
    sameAs: [...sameAs],
  };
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
  readonly typeLabel: string;
  readonly isArticle: boolean;
  readonly isRecap: boolean;
  readonly hasSubtitle: boolean;
  readonly hasSummary: boolean;
  readonly hasCover: boolean;
  readonly coverUrl: string;
  readonly hasEvent: boolean;
  readonly eventHref: string;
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

function renderCreditsBylineText(credits: readonly GardenCreditActor[], creditText?: string): string {
  const parts = credits.map((c) => `${c.roleLabel}: ${c.name}`);
  if (creditText?.trim()) parts.push(creditText.trim().replace(/\s+/g, " "));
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

function eventFeedHtml(ev: GardenEventInput): string {
  const startIso = isoDateOf(ev.start) ?? EPOCH_ISO;
  const endIso = isoDateOf(ev.end) ?? startIso;
  const parts = [`<p>${escapeHtml(startIso)} – ${escapeHtml(endIso)}${ev.place?.trim() ? ` · ${escapeHtml(ev.place.trim())}` : ""}</p>`];
  const about = ev.about?.trim();
  if (about) parts.push(`<p>${escapeHtml(about)}</p>`);
  return parts.join("");
}

type CreatorFeedEntry =
  | { readonly kind: "post"; readonly atMs: number; readonly sortId: string; readonly post: CompiledWorkPostCard }
  | { readonly kind: "event"; readonly atMs: number; readonly sortId: string; readonly event: GardenEventInput };

function mergeCreatorFeedEntries(
  posts: readonly CompiledWorkPostCard[],
  events?: readonly GardenEventInput[],
): readonly CreatorFeedEntry[] {
  const merged: CreatorFeedEntry[] = posts.map((post) => ({
    kind: "post",
    atMs: post.publishedAt,
    sortId: post.workRef,
    post,
  }));
  for (const event of events ?? []) {
    merged.push({
      kind: "event",
      atMs: event.start,
      sortId: event.ref,
      event,
    });
  }
  merged.sort((a, b) => b.atMs - a.atMs || (a.sortId < b.sortId ? -1 : a.sortId > b.sortId ? 1 : 0));
  return merged.slice(0, MAX_FEED_ITEMS);
}

function buildRssFeedXml(options: {
  readonly handle: string;
  readonly origin: string;
  readonly title: string;
  readonly description: string;
  readonly homeUrl: string;
  readonly selfXmlUrl: string;
  readonly updatedMs: number;
  readonly authorName?: string | undefined;
  readonly posts: readonly CompiledWorkPostCard[];
  readonly events?: readonly GardenEventInput[] | undefined;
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
  for (const entry of mergeCreatorFeedEntries(options.posts, options.events)) {
    if (entry.kind === "post") {
      const { post } = entry;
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
    } else {
      const { event } = entry;
      const itemUrl = `${options.origin}${event.path}`;
      const summary = event.about?.trim() || event.place?.trim() || event.title;
      const cdataSafeHtml = eventFeedHtml(event).replaceAll("]]>", "]]]]><![CDATA[>");
      lines.push(
        "    <item>",
        `      <title>${escapeXml(event.title)}</title>`,
        `      <description>${escapeXml(summary)}</description>`,
        `      <link>${escapeXml(itemUrl)}</link>`,
        `      <guid isPermaLink="true">${escapeXml(itemUrl)}</guid>`,
        "      <category>event</category>",
      );
      if (options.authorName) {
        lines.push(`      <dc:creator>${escapeXml(options.authorName)}</dc:creator>`);
      }
      lines.push(
        `      <pubDate>${escapeXml(rfc2822DateOf(event.start))}</pubDate>`,
        `      <content:encoded><![CDATA[${cdataSafeHtml}]]></content:encoded>`,
        "    </item>",
      );
    }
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
  readonly authorName?: string | undefined;
  readonly posts: readonly CompiledWorkPostCard[];
  readonly events?: readonly GardenEventInput[] | undefined;
}): string {
  const doc = {
    version: "https://jsonfeed.org/version/1.1",
    title: options.title,
    home_page_url: options.homeUrl,
    feed_url: options.selfJsonUrl,
    ...(options.description ? { description: options.description } : {}),
    ...(options.avatarUrl ? { icon: options.avatarUrl } : {}),
    items: mergeCreatorFeedEntries(options.posts, options.events).map((entry) => {
      if (entry.kind === "post") {
        const { post } = entry;
        return {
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
        };
      }
      const { event } = entry;
      const itemUrl = `${options.origin}${event.path}`;
      const publishedIso = isoDateOf(event.start) ?? EPOCH_ISO;
      const summary = event.about?.trim() || event.place?.trim() || undefined;
      return {
        id: itemUrl,
        url: itemUrl,
        title: event.title,
        content_html: eventFeedHtml(event),
        ...(summary ? { summary } : {}),
        date_published: publishedIso,
        date_modified: publishedIso,
        ...(options.authorName ? { authors: [{ name: options.authorName, url: options.homeUrl }] } : {}),
        tags: ["event"],
      };
    }),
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

  for (const templatePath of THEME_TEMPLATE_PATHS) staticAssetEntries.delete(templatePath);

  const bg = cleanColor(input.theme?.bg, "#faf8f4");
  const ink = cleanColor(input.theme?.ink, "#1f1d1a");
  const accent = cleanColor(input.theme?.accent, "#2f6f55");

  const defaults = buildDefaultGardenThemeTemplates({ bg, ink, accent });

  const customHomeTemplate = input.theme?.homeTemplate;
  const homeTemplate = customHomeTemplate ?? defaults.homeTemplate;
  const postTemplate = input.theme?.postTemplate ?? defaults.postTemplate;
  const pageTemplate = input.theme?.pageTemplate ?? input.theme?.postTemplate ?? defaults.pageTemplate;
  const tagTemplate = input.theme?.tagTemplate ?? defaults.tagTemplate;

  const plainIndexAsset = customHomeTemplate === undefined ? staticAssetEntries.get("/index.html") : undefined;
  const plainIndexHtml = plainIndexAsset ? new TextDecoder().decode(plainIndexAsset.bytes) : undefined;
  const plainIndexMeta = plainIndexHtml === undefined ? undefined : readHtmlDocumentMeta(plainIndexHtml, origin || undefined);

  const designHash = toHex(sha256(utf8(JSON.stringify([bg, ink, accent, postTemplate, pageTemplate, tagTemplate])))).slice(0, 24);

  const explicitSiteLang =
    (input.profile.lang && BCP47_LANG.test(input.profile.lang) ? input.profile.lang : undefined) ??
    (customHomeTemplate === undefined ? undefined : readHtmlDocumentMeta(customHomeTemplate).lang) ??
    plainIndexMeta?.lang;
  const siteLang = explicitSiteLang ?? "en";

  const pickSiteDefaultEdition = (editions: readonly GardenWorkEditionInput[]): GardenWorkEditionInput => {
    const first = editions[0];
    if (!first) throw new Error("Expected at least one work edition");
    const inSiteLang = explicitSiteLang ? matchEditionLang(editions, explicitSiteLang, (e) => e.lang) : undefined;
    return inSiteLang ?? editions.find((e) => e.isDefault) ?? first;
  };
  const siteTitle = input.profile.name.trim() || plainIndexMeta?.title || handle;
  const explicitBio = input.profile.bio?.trim() || plainIndexMeta?.description || undefined;
  const resolvedContacts = resolveCardContacts(input.profile.links);
  const openLinks = resolvedContacts
    .filter((c): c is Extract<typeof c, { readonly mode: "open" | "email" }> => c.mode === "open" || c.mode === "email")
    .map((c) => ({ label: c.label, href: c.href }));
  const sameAs = collectSameAsUrls(input.profile.links, plainIndexMeta?.sameAs ?? [], origin || undefined);
  const avatarUrl = input.profile.avatarSrc ? rewriteSiteAssetUrl(input.profile.avatarSrc, handle) : "";
  const visibleWorks = (input.works ?? []).filter((w) => w.hidden !== true && w.editions.length > 0).map(oneEditionPerLang);
  const articlesHref = `${basePrefix}/articles`;
  const siteView = {
    handle,
    title: siteTitle,
    basePath: basePrefix,
    homeHref: basePrefix,
    feedXmlHref: `${basePrefix}/feed.xml`,
    feedJsonHref: `${basePrefix}/feed.json`,
    articlesFeedXmlHref: `${basePrefix}/feed.xml?scope=articles`,
    articlesHref: visibleWorks.length > 0 ? articlesHref : "",
    articlesLabel: articlesWordsIn(siteLang)[0],
    llmsTxtHref: `${basePrefix}/llms.txt`,
    lang: siteLang,
  };
  const profileLinks = openLinks.map((l) => {
    const email = l.href.startsWith("mailto:") ? l.href.slice(7) : "";
    return { label: l.label, url: l.href, href: l.href, email, showEmail: email !== "" && l.label.toLowerCase() !== email.toLowerCase() };
  });
  const profileView = {
    name: siteTitle,
    bio: explicitBio ?? "",
    tagline: explicitBio ?? "",
    kicker: input.profile.kicker ?? "",
    direction: input.profile.direction ?? "",
    avatarUrl,
    avatarSrc: avatarUrl || undefined,
    hasAvatar: avatarUrl !== "",
    links: profileLinks,
    hasLinks: profileLinks.length > 0,
  };

  const homePages = (input.pages ?? []).filter((p) => p.home === true);
  const evergreenPages: GardenEvergreenPageInput[] = (input.pages ?? []).filter((p) => p.home !== true);
  const enabledSets = (input.sets ?? []).filter((s) => s.enabled !== false);

  const existingPageSlugs = new Set<string>();
  for (const p of evergreenPages) {
    const s = (p.explicitSlug?.trim().toLowerCase() || transliterateGardenSlug(p.title || p.key)).toLowerCase();
    if (s) existingPageSlugs.add(s);
  }
  const promotedStaticAssetPaths = new Set<string>();
  const plainBaseBySlug = new Map<string, string>();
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
    const parsedSub = readHtmlDocumentMeta(rawHtml, origin || undefined);
    plainBaseBySlug.set(`static:${subSlug}`, plainBaseOf(basePrefix, assetPath));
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

  const pendingBodies = new Set<string>();
  const mediaKeys = new Map<GardenWorkEditionInput, string>();
  const renderEdition = async (ed: GardenWorkEditionInput, cacheKey: string): Promise<CachedRenderedEdition> => {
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
    if (manuscript) input.editionCache?.set(cacheKey, rendered);
    else pendingBodies.add(ed.cid);
    return rendered;
  };

  for (const w of visibleWorks) {
    const tags = resolveGardenWorkTags(w.workKind, w.ownerTags);
    preTagsByWork.set(w.workRef, tags);
    const editionsRendered: { readonly ed: GardenWorkEditionInput; readonly rendered: CachedRenderedEdition }[] = [];
    for (const ed of w.editions) {
      const photos = ed.photoCids;
      const entries = photos instanceof Map ? (photos.size ? [...photos] : undefined) : photos ? Object.entries(photos) : undefined;
      const slides = ed.slideCids?.size ? [...ed.slideCids] : undefined;
      const media = entries?.length || slides ? JSON.stringify([entries, slides]) : "";
      if (media) mediaKeys.set(ed, media);
      const cacheKey = `${ed.cid}\0${designHash}\0${origin}\0${media}`;
      const rendered = input.editionCache?.get(cacheKey) ?? (await renderEdition(ed, cacheKey));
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
  });

  const files = new Map<string, CompiledStaticAsset>();
  const queryVariants = new Map<string, CompiledStaticAsset>();
  const redirects = new Map<string, string>(allocated.redirects);
  const ogCards = new Map<string, GardenOgCardSpec>();

  for (const [assetPath, asset] of staticAssetEntries) {
    if (assetPath === "/index.html" || promotedStaticAssetPaths.has(assetPath)) continue;
    const isCustomHtml = assetPath.endsWith(".html") || assetPath.endsWith(".htm") || asset.mime.toLowerCase().startsWith("text/html");
    if (isCustomHtml) {
      const passthroughHtml = injectBaseIntoHtml(new TextDecoder().decode(asset.bytes), plainBaseOf(basePrefix, assetPath));
      files.set(assetPath, makeCompiledAsset(assetPath, UTF8_ENC.encode(passthroughHtml), "text/html; charset=utf-8"));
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
    const editionsRendered = preRenderedByWork.get(work.workRef);
    if (!editionsRendered?.length) continue;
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
      if (!work.shortCode) return work.archiveSlug;
      const slugTitle = archiveSlugTitleOf({
        englishManuscriptTitle: enEntry?.rendered.manuscriptTitle,
        defaultManuscriptTitle: defRendered.manuscriptTitle,
        englishEditionTitle: enEntry?.ed.title,
        defaultEditionTitle: defaultEd.title,
        itemTitle: title,
      });
      const ascii = titleSlug(slugTitle);
      return ascii === "" ? work.shortCode : `${ascii}-${work.shortCode}`;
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
      typeLabel: work.workKind === "recap" ? "Recap" : "Article",
      isArticle: work.workKind === "article",
      isRecap: work.workKind === "recap",
      hasSubtitle: Boolean(subtitle),
      hasSummary: Boolean(explicitSummary),
      hasCover: Boolean(effectiveCover?.src),
      coverUrl: effectiveCover?.src ? rewriteSiteAssetUrl(effectiveCover.src, handle) : "",
      hasEvent: Boolean(work.event),
      eventHref: work.event?.path ?? "",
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

    const workCacheKey =
      input.workPageCache && (!pendingBodies.size || !editionsRendered.some(({ ed }) => pendingBodies.has(ed.cid)))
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
              mediaKeys.get(ed),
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

      const edCoverUrl = edCover?.src ? rewriteSiteAssetUrl(edCover.src, handle) : "";
      const templateView = {
        site: isDefault
          ? siteView
          : { ...siteView, articlesHref: `${articlesHref}?article=${edLang}`, articlesLabel: articlesWordsIn(edLang)[0] },
        profile: profileView,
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
          isArticle: card.isArticle,
          isRecap: card.isRecap,
          kindLabel: card.kindLabel,
          typeLabel: card.typeLabel,
          title: edTitle,
          subtitle: edSubtitle ?? "",
          hasSubtitle: Boolean(edSubtitle),
          summary: explicitSummary ?? "",
          hasSummary: Boolean(explicitSummary),
          date: formatYmd(ed.publishedAt || work.publishedAt),
          publishedIso: isoDateOf(ed.publishedAt || work.publishedAt) ?? card.publishedIso,
          updatedIso: isoDateOf(Math.max(ed.publishedAt || work.publishedAt, ed.updatedAt || work.updatedAt)) ?? card.updatedIso,
          postClass: card.postClass,
          publicTags: postDisplayTags,
          hasPublicTags: postDisplayTags.length > 0,
          bylineHtml,
          bylineText: renderCreditsBylineText(ed.credits, ed.creditText),
          credits: ed.credits.map((c) => {
            const href = c.handle ? `/@${c.handle}` : (c.url ?? "");
            return { roleLabel: c.roleLabel, name: c.name, href, hasHref: href !== "" };
          }),
          showHeroCover,
          hasCover: edCoverUrl !== "",
          coverUrl: edCoverUrl,
          coverAlt: edCover?.alt ?? edTitle,
          cover: edCover ? { src: edCoverUrl, alt: edCover.alt ?? edTitle } : undefined,
          bodyHtml: rendered.bodyHtml,
          hasEvent: Boolean(work.event),
          eventTitle: work.event?.title ?? "",
          eventHref: work.event?.path ?? "",
          eventDate: work.event ? eventDay(work.event) : "",
          eventStartIso: work.event ? (isoDateOf(work.event.start) ?? EPOCH_ISO) : "",
          event: work.event
            ? {
                title: work.event.title,
                path: work.event.path,
                date: eventDay(work.event),
                startIso: isoDateOf(work.event.start) ?? EPOCH_ISO,
              }
            : undefined,
          hasSeries: seriesContext !== undefined,
          series: seriesContext
            ? [
                {
                  ...seriesContext,
                  prevTitle: seriesContext.prev?.title ?? "",
                  prevHref: seriesContext.prev?.href ?? "",
                  hasPrev: seriesContext.prev !== undefined,
                  nextTitle: seriesContext.next?.title ?? "",
                  nextHref: seriesContext.next?.href ?? "",
                  hasNext: seriesContext.next !== undefined,
                },
              ]
            : [],
        },
      };

      const rawRenderedHtml = Mustache.render(postTemplate, templateView);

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
        handle,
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

      const qHtml = makeCompiledAsset(`/${slug}/index.html`, finalHtml, "text/html; charset=utf-8");
      const qMd = makeCompiledAsset(`/${slug}.md`, mdTwin, "text/markdown; charset=utf-8");
      if (isDefault) {
        files.set(`/${slug}/index.html`, qHtml);
        files.set(`/${slug}.md`, qMd);
        workFilesOut.push([`/${slug}/index.html`, qHtml], [`/${slug}.md`, qMd]);
      }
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
      const parsedPage = readHtmlDocumentMeta(bodyHtml);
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
          site: siteView,
          profile: profileView,
          article: { title: pageTitle, summary: explicitSummary, bodyHtml, slug, href: pageHref, postClass: pagePostClass },
          page: {
            slug,
            href: pageHref,
            lang: siteLang,
            title: pageTitle,
            summary: explicitSummary ?? "",
            hasSummary: Boolean(explicitSummary),
            postClass: pagePostClass,
            bodyHtml,
          },
          post: {
            slug,
            href: pageHref,
            lang: siteLang,
            isPage: true,
            kindLabel: "Page",
            typeLabel: "Page",
            title: pageTitle,
            summary: explicitSummary ?? "",
            hasSummary: Boolean(explicitSummary),
            subtitle: "",
            hasSubtitle: false,
            postClass: pagePostClass,
            bodyHtml,
            publicTags: [],
            hasPublicTags: false,
            credits: [],
            hasCover: false,
            coverUrl: "",
            hasEvent: false,
            series: [],
            hasSeries: false,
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
      handle,
      lang: siteLang,
      title: pageTitle,
      metaTags: pageMetaTags,
      ...(isFullDoc ? { baseHref: plainBaseBySlug.get(page.key) ?? `${basePrefix}/` } : { bodyClass: pagePostClass }),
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
      site: siteView,
      profile: profileView,
      collection: {
        kind: "set",
        isSet: true,
        kicker: "Series",
        slug: setSlug,
        href: setHref,
        title: s.title,
        description: explicitDesc ?? "",
        hasDescription: Boolean(explicitDesc),
        countLabel,
        posts: memberPosts,
        hasPosts: memberPosts.length > 0,
        externalItems: extItems,
        hasExternalItems: extItems.length > 0,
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
      handle,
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
        site: siteView,
        profile: profileView,
        collection: {
          kind: "tag",
          isTag: true,
          kicker: "Tag",
          slug: tag.slug,
          href: tagHref,
          title: tag.name,
          description: "",
          hasDescription: false,
          countLabel,
          posts: slice,
          hasPosts: slice.length > 0,
          externalItems: [],
          hasExternalItems: false,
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
        handle,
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

  if (allocated.hasArticlesPage) {
    const articlesTemplate = (COLLECTION_POSTS_SECTION.test(tagTemplate) ? tagTemplate : defaults.tagTemplate).replace(
      COLLECTION_POSTS_SECTION,
      () => ARTICLES_LIST_TEMPLATE,
    );
    const articlesUrl = `${origin}${articlesHref}`;
    const ogImg = await ensureOgImage({
      slug: "articles",
      title: articlesWordsIn(siteLang)[0],
      subtitle: siteTitle,
      realImage: compiledPostCards.find((p) => p.cover?.src)?.cover,
    });
    const editionLangs = [
      ...new Set(preparedWorks.flatMap(({ work }) => work.editions.map((ed) => ed.lang)).filter((lang) => BCP47_LANG.test(lang))),
    ].sort();
    const editionIn = (work: (typeof preparedWorks)[number], lang: string) =>
      matchEditionLang(work.editionsRendered, lang, (e) => e.ed.lang) ?? work.editionsRendered.find((e) => e.ed === work.defaultEd);
    const defaultPageLang = editionLangs.find(
      (lang) => lang === siteLang && preparedWorks.every((work) => editionIn(work, lang)?.ed === work.defaultEd),
    );
    const urlIn = (lang: string): string => (lang === defaultPageLang ? articlesUrl : `${articlesUrl}?article=${lang}`);
    const alternates =
      editionLangs.length > 1
        ? [
            ...editionLangs.map((lang) => `<link rel="alternate" hreflang="${escapeHtml(lang)}" href="${escapeHtml(urlIn(lang))}">`),
            `<link rel="alternate" hreflang="x-default" href="${escapeHtml(articlesUrl)}">`,
          ]
        : [];

    const renderArticles = (wantLang: string | undefined) => {
      const lang = wantLang ?? siteLang;
      const selfUrl = wantLang ? urlIn(wantLang) : articlesUrl;
      const [indexWord, articleWord, recapWord] = articlesWordsIn(lang);
      const longDate = longDateFormat(lang);
      const posts = preparedWorks.map((prepared) => {
        const { work, card, defaultEd } = prepared;
        const hit = wantLang ? editionIn(prepared, wantLang) : undefined;
        const localized = {
          ...card,
          date: longDate.format(card.publishedAt),
          typeLabel: card.isRecap ? recapWord : articleWord,
        };
        if (!hit || hit.ed === defaultEd) return localized;
        const summary = hit.ed.about?.trim() || hit.rendered.manuscriptLead || "";
        return {
          ...localized,
          lang: hit.ed.lang,
          href: `${card.href}?article=${encodeURIComponent(hit.ed.lang)}`,
          mdPath: `${card.mdPath}?article=${encodeURIComponent(hit.ed.lang)}`,
          title: pickEditionTitle(work.workKind, hit.ed.title, hit.rendered.manuscriptTitle) || card.title,
          summary,
          hasSummary: summary !== "",
        };
      });
      const title = `${indexWord} - ${siteTitle}`;
      const description = `${indexWord} · ${siteTitle}`;
      const jsonLd = {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        name: title,
        url: selfUrl,
        inLanguage: lang,
        isPartOf: { "@id": `${homeUrl}#website` },
        author: { "@id": `${homeUrl}#person` },
        hasPart: posts.slice(0, 25).map((p, idx) => ({ "@type": "Article", position: idx + 1, headline: p.title, url: p.canonicalUrl })),
      };
      const html = injectHeadTagsIntoHtml(
        Mustache.render(articlesTemplate, {
          site: { ...siteView, lang },
          profile: profileView,
          collection: {
            kind: "articles",
            isArticles: true,
            kicker: siteTitle,
            slug: "articles",
            href: articlesHref,
            title: indexWord,
            description: "",
            hasDescription: false,
            countLabel: "",
            posts,
            hasPosts: true,
            externalItems: [],
            hasExternalItems: false,
          },
          pagination: { page: 1, totalPages: 1, hasNavigation: false },
        }),
        {
          handle,
          lang,
          title,
          metaTags: [
            `<meta name="robots" content="${noindex ? "noindex" : "max-image-preview:large"}">`,
            `<link rel="canonical" href="${escapeHtml(selfUrl)}">`,
            ...alternates,
            `<link rel="alternate" type="application/rss+xml" title="${escapeHtml(siteTitle)}" href="${escapeHtml(`${homeUrl}/feed.xml`)}">`,
            `<link rel="alternate" type="application/feed+json" title="${escapeHtml(siteTitle)}" href="${escapeHtml(`${homeUrl}/feed.json`)}">`,
            `<meta property="og:site_name" content="${escapeHtml(siteTitle)}">`,
            '<meta property="og:type" content="website">',
            `<meta property="og:title" content="${escapeHtml(title)}">`,
            `<meta property="og:description" content="${escapeHtml(description)}">`,
            `<meta property="og:url" content="${escapeHtml(selfUrl)}">`,
            `<meta property="og:image" content="${escapeHtml(ogImg.url)}">`,
            ...(ogImg.width ? [`<meta property="og:image:width" content="${ogImg.width}">`] : []),
            ...(ogImg.height ? [`<meta property="og:image:height" content="${ogImg.height}">`] : []),
            '<meta name="twitter:card" content="summary_large_image">',
            `<meta name="twitter:title" content="${escapeHtml(title)}">`,
            `<meta name="twitter:description" content="${escapeHtml(description)}">`,
            `<meta name="twitter:image" content="${escapeHtml(ogImg.url)}">`,
            `<script type="application/ld+json">${escapeJsonLd(jsonLd)}</script>`,
          ],
          ...(unclaimedSeat ? { unclaimedSeatHandle: handle } : {}),
        },
      );
      const md = buildMarkdownTwinText({
        handle,
        origin,
        title,
        url: selfUrl,
        language: lang,
        updatedIso: isoDateOf(Math.max(...posts.map((p) => p.updatedAt))),
        authors: [siteTitle],
        bodySections: [
          posts.map((p) => `- [${escapeMdLabel(p.title)}](${origin}${p.mdPath})${p.summary ? `: ${p.summary}` : ""}`).join("\n"),
        ],
      });
      return {
        html: makeCompiledAsset("/articles/index.html", html, "text/html; charset=utf-8"),
        md: makeCompiledAsset("/articles.md", md, "text/markdown; charset=utf-8"),
      };
    };

    const defaultPage = renderArticles(undefined);
    files.set("/articles/index.html", defaultPage.html);
    files.set("/articles.md", defaultPage.md);
    for (const lang of editionLangs) {
      const page = lang === defaultPageLang ? defaultPage : renderArticles(lang);
      queryVariants.set(`/articles?article=${lang}`, page.html);
      queryVariants.set(`/articles.md?article=${lang}`, page.md);
    }
  }

  let homeIntroHtml = "";
  let homeIntroMd = "";
  if (homePages.length > 0) {
    const hp = homePages[0]!;
    if (hp.html) {
      homeIntroHtml = hp.html;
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
  const lastmodNow = input.now ?? Date.now();
  for (const ev of orderedEvents) {
    const eventMod = Math.min(ev.start, lastmodNow);
    if (eventMod > latestSiteModMs) latestSiteModMs = eventMod;
  }
  if (latestSiteModMs > lastmodNow) latestSiteModMs = lastmodNow;
  const totalHomePages = Math.max(1, Math.ceil(compiledPostCards.length / postsPerPage));
  const publicTagViews = publicTags.map((t) => ({ name: t.name, slug: t.slug, href: `${basePrefix}/tag/${t.slug}` }));
  const eventViews = orderedEvents.map((ev) => {
    const status =
      input.now === undefined
        ? ev.ended === false
          ? "upcoming"
          : "past"
        : input.now < ev.start
          ? "upcoming"
          : input.now < ev.end
            ? "live"
            : "past";
    const recapCard = ev.recapSlug ? compiledPostCards.find((p) => p.slug === ev.recapSlug) : undefined;
    const recapHref = ev.recapSlug ? `${basePrefix}/${ev.recapSlug}` : "";
    const summary = ev.about?.trim() ?? "";
    return {
      id: ev.ref,
      slug: ev.slug,
      title: ev.title,
      summary,
      hasSummary: summary !== "",
      note: ev.note ?? "",
      date: ev.dateLabel || eventDay(ev),
      startIso: isoDateOf(ev.start) ?? EPOCH_ISO,
      endIso: isoDateOf(ev.end) ?? EPOCH_ISO,
      startMs: ev.start,
      endMs: ev.end,
      tz: ev.tz ?? "",
      allDay: ev.allDay === true,
      place: ev.place ?? "",
      hasPlace: Boolean(ev.place?.trim()),
      status,
      isUpcoming: status === "upcoming",
      isLive: status === "live",
      isPast: status === "past",
      href: ev.path,
      hasRecap: recapHref !== "",
      recapHref,
      recapTitle: recapCard?.title ?? "",
      recapSummary: recapCard?.summary ?? "",
      actionHref: recapHref || ev.path,
      actionLabel: recapHref ? "Read recap" : status === "upcoming" ? "Register" : "Event details",
    };
  });

  const homeRealImage: GardenImageMeta | undefined = input.profile.cover?.src
    ? input.profile.cover
    : plainIndexMeta?.ogImage
      ? {
          src: /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(plainIndexMeta.ogImage)
            ? rewriteSiteAssetUrl(plainIndexMeta.ogImage, handle)
            : `${basePrefix}/${plainIndexMeta.ogImage.replace(/^\.\//, "")}`,
        }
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
    first50WordsExcerpt(homeIntroMd || plainIndexMeta?.plainText || compiledPostCards[0]?.excerpt50 || "") ||
    `${siteTitle} (@${handle})`;

  for (let pageNum = 1; pageNum <= totalHomePages; pageNum++) {
    const pagePosts = compiledPostCards.slice((pageNum - 1) * postsPerPage, pageNum * postsPerPage);
    const prevHref = pageNum === 2 ? basePrefix : pageNum > 2 ? `${basePrefix}/page/${pageNum - 1}` : undefined;
    const nextHref = pageNum < totalHomePages ? `${basePrefix}/page/${pageNum + 1}` : undefined;

    const rawHomeHtml =
      pageNum === 1 && plainIndexHtml !== undefined
        ? plainIndexHtml
        : Mustache.render(pageNum === 1 ? homeTemplate : tagTemplate, {
            site: siteView,
            profile: profileView,
            hasAvatar: profileView.hasAvatar,
            avatarUrl,
            hasLinks: profileView.hasLinks,
            links: profileLinks,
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
            hasPublicTags: publicTagViews.length > 0,
            publicTags: publicTagViews,
            hasTags: publicTagViews.length > 0,
            tags: publicTagViews,
            hasEvents: pageNum === 1 && eventViews.length > 0,
            events: eventViews,
            collection: {
              kind: "page",
              isPage: true,
              kicker: siteTitle,
              slug: `page-${pageNum}`,
              href: pageNum === 1 ? basePrefix : `${basePrefix}/page/${pageNum}`,
              title: `${siteTitle} — Page ${pageNum}`,
              description: "",
              hasDescription: false,
              countLabel: `${compiledPostCards.length} posts`,
              posts: pagePosts,
              hasPosts: pagePosts.length > 0,
              externalItems: [],
              hasExternalItems: false,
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
      handle,
      lang: siteLang,
      title: homeTitleText,
      metaTags: homeMeta,
      ...(pageNum === 1 && plainIndexHtml !== undefined ? { baseHref: `${basePrefix}/` } : {}),
      ...(pageNum === 1 && plainIndexHtml !== undefined && allocated.hasArticlesPage
        ? {
            staticArticles: {
              href: articlesHref,
              url: `${origin}${articlesHref}`,
              label: siteView.articlesLabel,
              legacy: input.did.startsWith("did:v02:") && visibleWorks.some((w) => w.workKind === "recap"),
            },
          }
        : {}),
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
      `## Events\n\n${orderedEvents.map((ev) => `- [${escapeMdLabel(ev.title)}](${origin}${ev.path}) (${eventDay(ev)})`).join("\n")}`,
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
    ...(allocated.hasArticlesPage ? [`- [Articles](${homeUrl}/articles.md): Every article and recap, newest first`] : []),
    `- [RSS Feed](${homeUrl}/feed.xml): Latest posts and recaps`,
    `- [JSON Feed](${homeUrl}/feed.json): JSON Feed 1.1 stream`,
    `- [Sitemap](${homeUrl}/sitemap.xml): Public self-canonical URLs`,
    ...publicTags.map((t) => `- [Tag: ${escapeMdLabel(t.name)}](${homeUrl}/tag/${t.slug}.md)`),
    ...orderedEvents.slice(0, 20).map((ev) => `- [Event: ${escapeMdLabel(ev.title)}](${origin}${ev.path}): ${eventDay(ev)}`),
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
    authorName: siteTitle,
    posts: compiledPostCards,
    events: orderedEvents,
  });
  const mainJson = buildJsonFeed({
    handle,
    origin,
    title: siteTitle,
    description: homeFallbackDesc,
    homeUrl,
    selfJsonUrl: `${homeUrl}/feed.json`,
    avatarUrl: homeRealImage ? homeOgImg.url : undefined,
    authorName: siteTitle,
    posts: compiledPostCards,
    events: orderedEvents,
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

    const siteLastModIso = isoLastmodOf(latestSiteModMs, lastmodNow);
    pushUrl(homeUrl, siteLastModIso, homeRealImage ? homeOgImg.url : undefined);
    if (allocated.hasArticlesPage) pushUrl(`${origin}${articlesHref}`, siteLastModIso);
    for (const p of compiledPages) {
      pushUrl(`${origin}${p.href}`, isoLastmodOf(Date.parse(p.lastmod ?? ""), lastmodNow) ?? siteLastModIso);
    }
    for (const s of compiledSets) {
      pushUrl(`${origin}${s.href}`, isoLastmodOf(Date.parse(s.lastmod ?? ""), lastmodNow) ?? siteLastModIso);
    }
    for (const post of compiledPostCards) {
      if (post.canonicalUrl !== `${origin}${post.href}`) continue;
      const realCoverUrl = post.cover?.src
        ? post.cover.src.startsWith("http://") || post.cover.src.startsWith("https://")
          ? post.cover.src
          : `${origin}${rewriteSiteAssetUrl(post.cover.src, handle)}`
        : undefined;
      pushUrl(`${origin}${post.href}`, isoLastmodOf(Date.parse(post.updatedIso), lastmodNow) ?? post.updatedIso, realCoverUrl);
    }
    for (const tag of publicTags) {
      const tagPosts = compiledPostCards.filter((p) => p.publicTags.some((t) => t.slug === tag.slug));
      if (tagPosts.length === 0) continue;
      const tagModIso = isoLastmodOf(Math.max(...tagPosts.map((p) => p.updatedAt)), lastmodNow);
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
    ...(latestSiteModMs > 0 ? { lastmod: isoLastmodOf(latestSiteModMs, lastmodNow) } : {}),
    allocated,
    files,
    queryVariants,
    redirects,
    ogCards,
    publicTags,
  };
}
