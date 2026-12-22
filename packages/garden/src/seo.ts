import {
  type ArchiveMaterialItem,
  articleCreditsAuthorDid,
  type Creator,
  classifyCreatorRole,
  cleanManuscript,
  type DeckArticleRef,
  type GardenSiteRouteInfo,
  isCitySelfCredit,
  isCreditUrl,
  type Manuscript,
  normalizeCreatorRoleLabel,
  publicationBlocks,
} from "@pol/app-kit/kinds";
import { Cid } from "@pol/zu";
import { decodeHTML, decodeHTMLAttribute } from "entities";
import { ELEMENT_NODE, type Node, parse, TEXT_NODE } from "ultrahtml";

const ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export const BCP47_LANG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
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

const MAX_MANUSCRIPT_CACHE_ITEMS = 512;
const MAX_ARTICLE_BYTES = 524_288;
const MAX_STATIC_BODY_BYTES = 16_384;
const MAX_SAME_AS_ITEMS = 24;

export type ReadBlobBytes = (cid: Cid, limit: number) => Promise<Uint8Array | undefined>;
export type ManuscriptCache = Map<string, Manuscript | null>;

export interface ActiveGardenSummary {
  readonly handle: string;
  readonly did: string;
  readonly name: string;
  readonly bio: string;
  readonly lastmod?: string;
  readonly subpaths: readonly string[];
}

export interface ResolvedPersonRef {
  readonly did: string;
  readonly handle?: string;
  readonly name?: string;
}

export interface CreditedWorkSummary {
  readonly slug: string;
  readonly articleSlug?: string;
  readonly archivePath?: string;
  readonly primaryPath?: string;
  readonly primaryHandle?: string;
  readonly title: string;
  readonly workKind: "recap" | "article";
  readonly subtitle?: string;
  readonly lead?: string;
  readonly publishedAt?: number;
}

export interface SeoCityContext {
  readonly site?: string;
  readonly cityDid?: string;
  readonly cityName: string;
  readonly cityTagline: string;
  readonly cityAbout: string;
  readonly logoPath?: string;
  readonly ogImagePath?: string;
  readonly now: number;
  readonly resolvePerson: (did: string) => ResolvedPersonRef;
  readonly activeGardens: () => readonly ActiveGardenSummary[];
  readonly resolveGardenSite?: (did: string) => GardenSiteRouteInfo | undefined;
}

export interface BreadcrumbItem {
  readonly name: string;
  readonly path: string;
}

export function isoDateOf(ms: number | undefined): string | undefined {
  return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : undefined;
}

export async function loadCachedManuscript(
  cidText: string | undefined,
  pages: number | undefined,
  readBlob: ReadBlobBytes,
  cache?: ManuscriptCache,
): Promise<Manuscript | undefined> {
  if (!cidText) return undefined;
  if (cache?.has(cidText)) {
    const hit = cache.get(cidText) ?? null;
    cache.delete(cidText);
    cache.set(cidText, hit);
    return hit ?? undefined;
  }
  try {
    const bytes = await readBlob(Cid.parse(cidText), MAX_ARTICLE_BYTES);
    if (!bytes) return undefined;
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const maxSlide = pages && pages > 0 ? pages : undefined;
    const manuscript = cleanManuscript(parsed, maxSlide);
    if (cache) {
      if (cache.size >= MAX_MANUSCRIPT_CACHE_ITEMS) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(cidText, manuscript ?? null);
    }
    return manuscript;
  } catch {
    return undefined;
  }
}

export function renderBreadcrumbsHtml(items: readonly BreadcrumbItem[]): string {
  const lis = items.map((item, idx) => {
    const label = escapeHtml(item.name);
    return idx < items.length - 1 ? `<li><a href="${escapeHtml(item.path)}">${label}</a></li>` : `<li aria-current="page">${label}</li>`;
  });
  return `<nav aria-label="Breadcrumb"><ol>${lis.join("")}</ol></nav>`;
}

export function buildBreadcrumbJsonLd(site: string, items: readonly BreadcrumbItem[]): Record<string, unknown> {
  return {
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, idx) => ({
      "@type": "ListItem",
      position: idx + 1,
      name: item.name,
      item: `${site}${item.path}`,
    })),
  };
}

const DIRECT_IMAGE_CID = /^(?:baf[ky][a-z0-9_-]{6,200}|Qm[1-9A-HJ-NP-Za-km-z]{44})$/i;

interface RenderManuscriptHtmlOptions {
  readonly site?: string;
  readonly photoCids?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
  readonly slideCids?: ReadonlyMap<number, string>;
}

function lookupPhotoCid(photoCids: RenderManuscriptHtmlOptions["photoCids"], key: string): string | undefined {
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

export function renderManuscriptBlocksHtml(manuscript: Manuscript, options?: RenderManuscriptHtmlOptions): string {
  const parts: string[] = [];
  const base = (options?.site ?? "").replace(/\/+$/, "");
  for (const block of publicationBlocks(manuscript)) {
    if (block.kind === "heading") {
      const tag = block.level === 3 ? "h3" : "h2";
      const heading = (block.text ?? "").trim();
      if (heading) parts.push(`<${tag}>${escapeHtml(heading)}</${tag}>`);
      continue;
    }
    if (block.kind === "quote") {
      const rawBody = block.html ? absolutizeRelativeHrefs(block.html, base) : escapeHtml(block.text ?? "");
      if (!rawBody) continue;
      const cite = block.cite ? `<cite>${escapeHtml(block.cite)}</cite>` : "";
      parts.push(`<blockquote><p>${rawBody}</p>${cite}</blockquote>`);
      continue;
    }
    if (block.kind === "image") {
      const resolvedCid =
        block.cid ??
        (block.photo
          ? (lookupPhotoCid(options?.photoCids, block.photo) ?? (DIRECT_IMAGE_CID.test(block.photo) ? block.photo : undefined))
          : undefined) ??
        (block.slide ? options?.slideCids?.get(block.slide) : undefined);
      if (resolvedCid) {
        const src = `${base}/.well-known/rasl/${resolvedCid}`;
        const rawCaption = (block.caption ?? "").trim();
        const alt = (block.alt ?? "").trim() || rawCaption;
        parts.push(
          `<figure><img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" loading="lazy" />${rawCaption ? `<figcaption>${escapeHtml(rawCaption)}</figcaption>` : ""}</figure>`,
        );
        continue;
      }
      const caption = (block.caption ?? "").trim() || (block.slide ? `Slide ${block.slide}` : "");
      if (caption) parts.push(`<figure><figcaption>${escapeHtml(caption)}</figcaption></figure>`);
      continue;
    }
    if (block.html && (block.html.startsWith("<ul>") || block.html.startsWith("<ol>"))) {
      parts.push(absolutizeRelativeHrefs(block.html, base));
      continue;
    }
    const body = block.html ? absolutizeRelativeHrefs(block.html, base) : escapeHtml(block.text ?? "");
    if (body) parts.push(`<p>${body}</p>`);
  }
  return parts.join("");
}

interface ResolvedCreditEntry {
  readonly roleKind: "speaker" | "editor" | "author" | "other";
  readonly roleLabel: string;
  readonly displayName: string;
  readonly handle?: string;
  readonly externalUrl?: string;
  readonly entityType: "Person" | "Organization";
}

export function workEditionCredits(item: ArchiveMaterialItem, edition?: DeckArticleRef) {
  if (item.workKind === "recap") {
    const creators = edition ? (edition.creditsCleared ? undefined : edition.creator) : item.creator;
    return {
      defaultRole: "speaker" as const,
      creators: creators?.filter((c) => classifyCreatorRole(c.roleName) === "speaker"),
      creditText: undefined,
    };
  }
  const cleared = Boolean(edition ? edition.creditsCleared : item.creditsCleared);
  const creators = cleared ? undefined : edition ? edition.creator : item.creator;
  const creditText = cleared ? undefined : edition ? edition.creditText : item.creditText;
  const hasExplicitCredits = Boolean(
    cleared ||
      creators?.length ||
      creditText?.trim() ||
      (edition
        ? edition.contributor?.length || edition.translator?.length || edition.agent?.length
        : item.contributor?.length || item.translator?.length || item.agent?.length),
  );
  return {
    defaultRole: "author" as const,
    creators,
    creditText,
    ...(!hasExplicitCredits && item.authorDid ? { authorDid: item.authorDid } : {}),
    ...(!hasExplicitCredits && item.authorNameOverride ? { authorNameOverride: item.authorNameOverride } : {}),
  };
}

export function workCreditsPerson(
  item: ArchiveMaterialItem,
  dids: ReadonlySet<string>,
  options?: { readonly resolveDid?: (did: string) => string },
): boolean {
  const resolve = options?.resolveDid;
  const normalizedDids = resolve ? new Set([...dids].map((d) => resolve(d))) : dids;
  const matches = (c: Creator) => {
    if (c.did === undefined) return false;
    return normalizedDids.has(c.did) || (resolve !== undefined && normalizedDids.has(resolve(c.did)));
  };
  const editions = item.article?.articles;
  if (item.workKind === "recap") {
    return (editions?.length ? editions : [undefined]).some((edition) => workEditionCredits(item, edition).creators?.some(matches));
  }
  if (item.workKind === "article") {
    return articleCreditsAuthorDid(item, normalizedDids, options);
  }
  return Boolean(
    item.creator?.some((c) => classifyCreatorRole(c.roleName, "author") === "author" && matches(c)) ||
      (!item.creator?.length &&
        !item.creditsCleared &&
        !item.creditText &&
        !item.contributor?.length &&
        !item.translator?.length &&
        !item.agent?.length &&
        item.authorDid !== undefined &&
        (normalizedDids.has(item.authorDid) || (resolve !== undefined && normalizedDids.has(resolve(item.authorDid))))),
  );
}

export function resolveWorkCredits(options: {
  readonly creators: readonly Creator[] | undefined;
  readonly defaultRole: "speaker" | "author";
  readonly authorDid?: string;
  readonly authorNameOverride?: string;
  readonly city?: SeoCityContext;
}): readonly ResolvedCreditEntry[] {
  const { creators, defaultRole, authorDid, authorNameOverride, city } = options;
  const cityScope = city ? { did: city.cityDid, label: city.cityName } : undefined;
  const out: ResolvedCreditEntry[] = [];
  const seenSpeakers = new Set<string>();
  for (const c of creators ?? []) {
    if (cityScope && isCitySelfCredit(c, cityScope)) continue;
    const roleKind = classifyCreatorRole(c.roleName);
    if (defaultRole === "speaker" && roleKind !== "speaker") continue;
    const roleLabel = normalizeCreatorRoleLabel(c.roleName, defaultRole) ?? "Author";
    const resolved = c.did && city ? city.resolvePerson(c.did) : undefined;
    if (defaultRole === "speaker" && c.did) {
      const did = resolved?.did ?? c.did;
      if (seenSpeakers.has(did)) continue;
      seenSpeakers.add(did);
    }
    const handle = resolved?.handle;
    const displayName =
      (c.name ?? "").trim() || (defaultRole === "speaker" ? c.did : undefined) || resolved?.name || (handle ? `@${handle}` : "");
    if (!displayName) continue;
    if (!c.did && cityScope && isCitySelfCredit({ name: displayName }, cityScope)) continue;
    const externalUrl = !handle && c.url && isCreditUrl(c.url) ? c.url : undefined;
    out.push({
      roleKind,
      roleLabel,
      displayName,
      ...(handle ? { handle } : {}),
      ...(externalUrl ? { externalUrl } : {}),
      entityType: c.type === "Organization" ? "Organization" : "Person",
    });
  }
  if (defaultRole === "author" && out.length === 0 && authorDid && (!city?.cityDid || authorDid !== city.cityDid)) {
    const resolved = city?.resolvePerson(authorDid);
    const handle = resolved?.handle;
    const displayName = (authorNameOverride ?? "").trim() || resolved?.name || (handle ? `@${handle}` : "");
    if (displayName && !(cityScope && isCitySelfCredit({ name: displayName }, cityScope))) {
      out.push({
        roleKind: "author",
        roleLabel: "Author",
        displayName,
        ...(handle ? { handle } : {}),
        entityType: "Person",
      });
    }
  }
  return out;
}

export function renderBylineHtml(credits: readonly ResolvedCreditEntry[], creditText?: string): string {
  const items: string[] = [];
  for (const c of credits) {
    const nameHtml = c.handle
      ? `<a href="/@${escapeHtml(c.handle)}">${escapeHtml(c.displayName)}</a>`
      : c.externalUrl
        ? `<a href="${escapeHtml(c.externalUrl)}">${escapeHtml(c.displayName)}</a>`
        : escapeHtml(c.displayName);
    items.push(`<span>${escapeHtml(c.roleLabel)}: ${nameHtml}</span>`);
  }
  const note = (creditText ?? "").trim();
  if (note) items.push(`<span>${escapeHtml(note)}</span>`);
  return items.length > 0 ? `<p>${items.join(" · ")}</p>` : "";
}

export function escapeMdLabel(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/([[\]\\])/g, "\\$1");
}

export function renderBylineMarkdown(credits: readonly ResolvedCreditEntry[], base: string, creditText?: string): string {
  const items: string[] = [];
  for (const c of credits) {
    const nameMd = c.handle
      ? `[${escapeMdLabel(c.displayName)}](${base}/@${c.handle}.md)`
      : c.externalUrl
        ? `[${escapeMdLabel(c.displayName)}](${c.externalUrl})`
        : escapeMdLabel(c.displayName);
    items.push(`${c.roleLabel}: ${nameMd}`);
  }
  const note = (creditText ?? "").replace(/\s+/g, " ").trim();
  if (note) items.push(note);
  return items.join(" · ");
}

interface MarkdownTwinOptions {
  readonly title: string;
  readonly url: string;
  readonly language: string;
  readonly author?: string;
  readonly speakers?: readonly string[];
  readonly published?: string;
  readonly bodySections: readonly string[];
}

function yamlScalar(value: string): string {
  return JSON.stringify(value.replace(/\s+/g, " ").trim());
}

export function formatMarkdownTwin(options: MarkdownTwinOptions): string {
  const title = options.title.replace(/\s+/g, " ").trim();
  const fm: string[] = [
    "---",
    `title: ${yamlScalar(title)}`,
    `url: ${yamlScalar(options.url)}`,
    `language: ${yamlScalar(options.language || "en")}`,
  ];
  if (options.author?.trim()) {
    fm.push(`author: ${yamlScalar(options.author)}`);
  }
  if (options.speakers && options.speakers.length > 0) {
    const cleaned = options.speakers.map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
    if (cleaned.length > 0) {
      fm.push("speakers:");
      for (const sp of cleaned) fm.push(`  - ${yamlScalar(sp)}`);
    }
  }
  if (options.published?.trim()) {
    fm.push(`published: ${yamlScalar(options.published)}`);
  }
  fm.push("---");
  const sections = [`# ${title}`, ...options.bodySections.map((s) => s.trim()).filter(Boolean)];
  return `${fm.join("\n")}\n\n${sections.join("\n\n")}\n`;
}

export function creditsToJsonLdActors(
  site: string,
  credits: readonly ResolvedCreditEntry[],
): { readonly author?: readonly Record<string, unknown>[]; readonly editor?: readonly Record<string, unknown>[] } {
  const authors: Record<string, unknown>[] = [];
  const editors: Record<string, unknown>[] = [];
  for (const c of credits) {
    const actor: Record<string, unknown> = {
      "@type": c.entityType,
      ...(c.handle && c.entityType === "Person" ? { "@id": `${site}/@${c.handle}#person` } : {}),
      name: c.displayName,
      ...(c.handle ? { url: `${site}/@${c.handle}` } : c.externalUrl ? { url: c.externalUrl } : {}),
    };
    if (c.roleKind === "editor") editors.push(actor);
    else authors.push(actor);
  }
  return {
    ...(authors.length > 0 ? { author: authors } : {}),
    ...(editors.length > 0 ? { editor: editors } : {}),
  };
}

const IGNORED_TAGS = new Set([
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

const TEXT_BLOCK_TAGS = new Set(["h1", "h2", "h3", "h4", "p", "li", "blockquote"]);

const EXTERNAL_PROFILE_HOST =
  /(?:^|\.)(?:github\.com|x\.com|twitter\.com|linkedin\.com|bsky\.app|substack\.com|medium\.com|youtube\.com|orcid\.org|scholar\.google\.com|t\.me|telegram\.me|instagram\.com|threads\.net|farcaster\.xyz|warpcast\.com|mastodon\.social)$/i;

const BOILERPLATE_HOST =
  /(?:^|\.)(?:fonts\.googleapis\.com|fonts\.gstatic\.com|schema\.org|w3\.org|creativecommons\.org|unpkg\.com|jsdelivr\.net|cloudflare\.com|wa\.me|whatsapp\.com)$/i;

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

function collectVisiblePlainText(node: Node, pieces: string[]): void {
  if (node.type === TEXT_NODE) {
    pieces.push(node.value);
    return;
  }
  if (node.type !== ELEMENT_NODE) return;
  const tag = node.name.toLowerCase();
  if (IGNORED_TAGS.has(tag)) return;
  if (Object.hasOwn(node.attributes, "hidden") || node.attributes["aria-hidden"] === "true") return;
  for (const child of node.children) collectVisiblePlainText(child, pieces);
}

function hasNestedBlockElement(node: Node): boolean {
  if (node.type !== ELEMENT_NODE) return false;
  for (const child of node.children) {
    if (child.type !== ELEMENT_NODE) continue;
    const tag = child.name.toLowerCase();
    if (IGNORED_TAGS.has(tag)) continue;
    if (TEXT_BLOCK_TAGS.has(tag) || hasNestedBlockElement(child)) return true;
  }
  return false;
}

interface StaticHtmlMarkdownBlock {
  readonly kind: "h1" | "h2" | "h3" | "quote" | "li" | "p";
  readonly text: string;
}

interface StaticHtmlSeoExtract {
  readonly lang?: string;
  readonly blocksHtml: string;
  readonly markdownBlocks: readonly StaticHtmlMarkdownBlock[];
  readonly hasH1: boolean;
  readonly sameAs: readonly string[];
}

export function extractStaticHtmlSeo(html: string, siteOrigin: string | undefined): StaticHtmlSeoExtract {
  let lang: string | undefined;
  let hasH1 = false;
  let usedBytes = 0;
  let lastLine = "";
  const blocks: string[] = [];
  const markdownBlocks: StaticHtmlMarkdownBlock[] = [];
  const sameAsSet = new Set<string>();

  const addSameAs = (raw: string | undefined, rel: string | undefined) => {
    if (!raw || sameAsSet.size >= MAX_SAME_AS_ITEMS) return;
    const isRelMe = Boolean(rel && /(?:^|\s)me(?:$|\s)/i.test(rel));
    const valid = parseExternalProfileUrl(decodeHTMLAttribute(raw), siteOrigin, !isRelMe);
    if (valid) sameAsSet.add(valid);
  };

  const scanHeadLinks = (node: Node) => {
    if (node.type !== ELEMENT_NODE) return;
    const tag = node.name.toLowerCase();
    if (tag === "link" && /(?:^|\s)me(?:$|\s)/i.test(node.attributes.rel ?? "")) {
      addSameAs(node.attributes.href, "me");
    }
    for (const child of node.children) scanHeadLinks(child);
  };

  const walkVisible = (node: Node) => {
    if (node.type !== ELEMENT_NODE) return;
    const tag = node.name.toLowerCase();
    const attrs = node.attributes;
    if (tag === "html" && !lang && attrs.lang) {
      const candidate = decodeHTMLAttribute(attrs.lang).trim();
      if (BCP47_LANG.test(candidate)) lang = candidate;
    }
    if (tag === "head") {
      scanHeadLinks(node);
      return;
    }
    if (IGNORED_TAGS.has(tag)) return;
    if (Object.hasOwn(attrs, "hidden") || attrs["aria-hidden"] === "true") return;

    if (tag === "link" && /(?:^|\s)me(?:$|\s)/i.test(attrs.rel ?? "")) {
      addSameAs(attrs.href, "me");
    }
    if (tag === "a" && attrs.href) {
      addSameAs(attrs.href, attrs.rel);
    }

    if (TEXT_BLOCK_TAGS.has(tag) && !hasNestedBlockElement(node)) {
      for (const child of node.children) {
        if (child.type === ELEMENT_NODE) walkLinksOnly(child);
      }
      if (usedBytes >= MAX_STATIC_BODY_BYTES) return;
      const pieces: string[] = [];
      collectVisiblePlainText(node, pieces);
      const clean = decodeHTML(pieces.join(" ")).replace(/\s+/g, " ").trim();
      if (!clean || clean === lastLine) return;
      lastLine = clean;
      const escaped = escapeHtml(clean);
      let chunk: string;
      let mdKind: StaticHtmlMarkdownBlock["kind"];
      if (tag === "h1" && !hasH1) {
        hasH1 = true;
        chunk = `<h1>${escaped}</h1>`;
        mdKind = "h1";
      } else if (tag === "h1" || tag === "h2") {
        chunk = `<h2>${escaped}</h2>`;
        mdKind = "h2";
      } else if (tag === "h3" || tag === "h4") {
        chunk = `<h3>${escaped}</h3>`;
        mdKind = "h3";
      } else if (tag === "blockquote") {
        chunk = `<blockquote><p>${escaped}</p></blockquote>`;
        mdKind = "quote";
      } else if (tag === "li") {
        chunk = `<p>${escaped}</p>`;
        mdKind = "li";
      } else {
        chunk = `<p>${escaped}</p>`;
        mdKind = "p";
      }
      const nextBytes = usedBytes + Buffer.byteLength(chunk, "utf8");
      if (nextBytes <= MAX_STATIC_BODY_BYTES) {
        blocks.push(chunk);
        markdownBlocks.push({ kind: mdKind, text: clean });
        usedBytes = nextBytes;
      }
      return;
    }

    for (const child of node.children) walkVisible(child);
  };

  const walkLinksOnly = (node: Node) => {
    if (node.type !== ELEMENT_NODE) return;
    const tag = node.name.toLowerCase();
    if (IGNORED_TAGS.has(tag)) return;
    if (tag === "a" && node.attributes.href) addSameAs(node.attributes.href, node.attributes.rel);
    for (const child of node.children) walkLinksOnly(child);
  };

  const root = parse(html);
  for (const child of root.children) walkVisible(child);
  return {
    ...(lang ? { lang } : {}),
    blocksHtml: blocks.join(""),
    markdownBlocks,
    hasH1,
    sameAs: [...sameAsSet],
  };
}

export function extractCardSameAs(card: Record<string, unknown> | undefined, siteOrigin: string | undefined): readonly string[] {
  if (!card || !Array.isArray(card.links)) return [];
  const out = new Set<string>();
  for (const raw of card.links) {
    if (out.size >= MAX_SAME_AS_ITEMS) break;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const url = typeof item.url === "string" ? item.url.trim() : "";
    const kind = typeof item.kind === "string" ? item.kind : "";
    const val = typeof item.value === "string" ? item.value.trim().replace(/^@+/, "") : "";
    if (url) {
      const parsed = parseExternalProfileUrl(url, siteOrigin, false);
      if (parsed) out.add(parsed);
    } else if (kind === "github" && /^[A-Za-z0-9_.-]{1,64}$/.test(val)) {
      out.add(`https://github.com/${val}`);
    } else if (kind === "x" && /^[A-Za-z0-9_.-]{1,64}$/.test(val)) {
      out.add(`https://x.com/${val}`);
    }
  }
  return [...out];
}

export function canonicalGardenSubpaths(files: Record<string, unknown>): readonly string[] {
  const out = new Set<string>();
  const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
  for (const [filePath, meta] of Object.entries(files)) {
    if (!isObj(meta) || !filePath.startsWith("/")) continue;
    if (/(?:^|\/)\.\.?(?:\/|$)|\\/.test(filePath)) continue;
    const isHtml = filePath.endsWith(".html") || meta.mime === "text/html";
    if (!isHtml) continue;
    if (filePath === "/index.html" || filePath === "/404.html" || filePath.endsWith("/404.html")) continue;
    let sub: string;
    if (filePath.endsWith("/index.html")) {
      sub = filePath.slice(0, -"/index.html".length);
    } else if (filePath.endsWith(".html") && !isObj(files[filePath.slice(0, -5)])) {
      sub = filePath.slice(0, -5);
    } else {
      sub = filePath;
    }
    if (!sub || sub === "/") continue;
    const encoded = sub
      .split("/")
      .map((seg, i) => (i === 0 ? "" : encodeURIComponent(seg)))
      .join("/");
    if (/^\/[!-~]+$/.test(encoded)) out.add(encoded);
  }
  return [...out].sort();
}
