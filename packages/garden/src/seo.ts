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

const MAX_MANUSCRIPT_CACHE_ITEMS = 512;
const MAX_ARTICLE_BYTES = 524_288;

export type ReadBlobBytes = (cid: Cid, limit: number) => Promise<Uint8Array | undefined>;
export type ManuscriptCache = Map<string, Manuscript | null>;

export interface ActiveGardenSummary {
  readonly handle: string;
  readonly did: string;
  readonly name: string;
  readonly bio: string;
  readonly lastmod?: string;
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

export function isoLastmodOf(ms: number | undefined, now: number): string | undefined {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return undefined;
  return new Date(Math.min(ms, now)).toISOString();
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
  readonly imageUrl?: (cid: string) => string;
  readonly figure?: (cid: string, alt: string, caption: string) => string;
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
        const src = options?.imageUrl?.(resolvedCid) ?? `${base}/.well-known/rasl/${resolvedCid}`;
        const rawCaption = (block.caption ?? "").trim();
        const alt = (block.alt ?? "").trim() || rawCaption;
        if (options?.figure) {
          parts.push(options.figure(resolvedCid, alt, rawCaption));
          continue;
        }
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

export interface ResolvedCreditEntry {
  readonly roleKind: "speaker" | "editor" | "author" | "other";
  readonly roleLabel: string;
  readonly displayName: string;
  readonly did?: string;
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
    const actorDid = resolved?.did ?? (c.did && c.did.startsWith("did:") ? c.did : undefined);
    out.push({
      roleKind,
      roleLabel,
      displayName,
      ...(actorDid ? { did: actorDid } : {}),
      ...(handle ? { handle } : {}),
      ...(externalUrl ? { externalUrl } : {}),
      entityType: c.type === "Organization" ? "Organization" : "Person",
    });
  }
  if (defaultRole === "author" && out.length === 0 && authorDid && (!city?.cityDid || authorDid !== city.cityDid)) {
    const resolved = city?.resolvePerson(authorDid);
    const handle = resolved?.handle;
    const actorDid = resolved?.did ?? (authorDid.startsWith("did:") ? authorDid : undefined);
    const displayName = (authorNameOverride ?? "").trim() || resolved?.name || (handle ? `@${handle}` : "");
    if (displayName && !(cityScope && isCitySelfCredit({ name: displayName }, cityScope))) {
      out.push({
        roleKind: "author",
        roleLabel: "Author",
        displayName,
        ...(actorDid ? { did: actorDid } : {}),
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
  readonly cover?: { readonly url: string; readonly w: number; readonly h: number };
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
  if (options.cover)
    fm.push(`cover: ${yamlScalar(options.cover.url)}`, `coverWidth: ${options.cover.w}`, `coverHeight: ${options.cover.h}`);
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
      ...(c.did ? { identifier: c.did } : {}),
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
