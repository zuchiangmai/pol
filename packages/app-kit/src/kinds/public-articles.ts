import { resolveCityDid } from "@pol/contract/city";
import { recordCodeMap, recordSlug, resolveRecordSlug, shortCodeOfId, titleSlug } from "@pol/contract/routes";
import {
  type CityCreditScope,
  CREATOR_ROLE_LABELS,
  type Creator,
  type CreatorRoleKind,
  classifyCreatorRole,
  isCitySelfCredit,
  isCreatorDid,
  isCreditUrl,
  normalizeCreatorRoleLabel,
  withoutCityCreators,
} from "./creator.ts";
import { claimUniqueGardenSlug, normalizeExplicitGardenSlug, PROTECTED_GARDEN_SLUGS, resolveGardenWorkBaseSlug } from "./garden-slug.ts";
import type { ArchiveMaterialItem, DeckArticleRef } from "./materials.ts";
import { normalizeArticleLang, recapBlockId } from "./recap.ts";
import { canServeGardenWork, type GardenSiteRouteInfo } from "./site.ts";

const BCP47_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;
const DEFAULT_MAX_ARTICLE_BLOB_BYTES = 4 * 1024 * 1024;

/** Normalized credit actor on a public original `Article`. */
export interface PublicArticleCredit {
  readonly role: CreatorRoleKind;
  readonly roleLabel: string;
  readonly did?: string;
  readonly rawDid?: string;
  readonly name?: string;
  readonly url?: string;
  readonly entityType: "Person" | "Organization";
}

/** Resolved language edition metadata and canonical routes for a public original `Article`. */
export interface PublicArticleEdition {
  readonly ref: DeckArticleRef;
  readonly lang: string;
  readonly isDefault: boolean;
  readonly title: string;
  readonly about?: string;
  readonly publishedAt: number;
  readonly archivePath: string;
  readonly primaryPath: string;
  readonly credits: readonly PublicArticleCredit[];
  readonly creditText?: string;
  readonly authorDids: readonly string[];
  readonly authorCount: number;
}

/** Unified eligibility, attribution, edition, and primary URL projection for one public original `Article`. */
export interface ResolvedPublicArticle {
  readonly workRef: string;
  readonly blockId: string;
  readonly shortCode: string;
  readonly articleSlug: string;
  readonly gardenSlug?: string;
  readonly archivePath: string;
  readonly primaryPath: string;
  readonly primaryHandle?: string;
  readonly visible: boolean;
  readonly defaultTitle: string;
  readonly defaultAbout?: string;
  readonly defaultLang: string;
  readonly defaultEdition: PublicArticleEdition;
  readonly editions: readonly PublicArticleEdition[];
  readonly credits: readonly PublicArticleCredit[];
  readonly creditText?: string;
  readonly authorDids: readonly string[];
  readonly authorCount: number;
  readonly soleAuthorDid?: string;
  readonly selfPublished: boolean;
  readonly publishedAt: number;
  readonly updatedAt: number;
}

/** Resolution context for public original `Article` eligibility and primary URL selection. */
export interface PublicArticleResolveOptions {
  readonly city?: CityCreditScope | undefined;
  readonly resolveDid?: ((did: string) => string) | undefined;
  readonly siteOfDid?: ((did: string) => GardenSiteRouteInfo | undefined) | undefined;
  readonly blockCodes?: ReadonlyMap<string, string> | Iterable<string> | undefined;
  readonly lockedWorkSlugs?: ReadonlyMap<string, string> | undefined;
  readonly isReadableBlob?: ((cid: string, size: number) => boolean) | undefined;
  readonly maxBlobBytes?: number | undefined;
}

/** Resolves a creator or signer DID through `resolveDid` (`v02/link`, host seat map) and `resolveCityDid` (`seatDids`). */
export function resolveCanonicalArticleDid(did: string, options?: Pick<PublicArticleResolveOptions, "city" | "resolveDid">): string {
  const first = options?.resolveDid ? options.resolveDid(did) : did;
  const second = options?.city ? resolveCityDid(options.city, first) : first;
  return options?.resolveDid && second !== first ? options.resolveDid(second) : second;
}

/** Returns true when an `ArchiveMaterialItem` is a public standalone `arc/article` original `Article` candidate. */
export function isPublicOriginalArticleCandidate(
  item: Pick<ArchiveMaterialItem, "source" | "workKind" | "origin" | "article" | "publication">,
): boolean {
  if (item.source !== "archive") return false;
  if (item.workKind !== "article") return false;
  if (item.publication !== undefined) return false;
  if (item.origin !== undefined && item.origin.type !== "arc/article") return false;
  return Boolean(item.article && item.article.kind === "article" && item.article.articles.length > 0);
}

function hasExplicitNonCreatorFields(
  target: Pick<DeckArticleRef, "creditText" | "contributor" | "translator" | "agent"> | undefined,
): boolean {
  if (!target) return false;
  return Boolean(target.creditText?.trim() || target.contributor?.length || target.translator?.length || target.agent?.length);
}

/** Extracts normalized credits and verified `Author` identities for one edition (or work-level summary) of an original `Article`. */
export function resolveArticleEditionCredits(
  item: ArchiveMaterialItem,
  edition?: DeckArticleRef,
  options?: Pick<PublicArticleResolveOptions, "city" | "resolveDid">,
): {
  readonly credits: readonly PublicArticleCredit[];
  readonly creditText?: string;
  readonly authorDids: readonly string[];
  readonly authorCount: number;
  readonly cleared: boolean;
} {
  const cleared = Boolean(edition ? edition.creditsCleared : item.creditsCleared);
  if (cleared) {
    return { credits: [], authorDids: [], authorCount: 0, cleared: true };
  }

  const cityScope = options?.city;
  const rawList: readonly Creator[] | undefined = edition ? edition.creator : item.creator;
  const filteredCreators = cityScope ? withoutCityCreators(rawList, cityScope) : rawList;
  const rawCreditText = (edition ? edition.creditText : item.creditText)?.trim();
  const creditText = rawCreditText ? rawCreditText : undefined;

  const credits: PublicArticleCredit[] = [];
  const authorDids: string[] = [];
  const seenAuthorDids = new Set<string>();
  const seenNamelessAuthors = new Set<string>();
  let unnamedAuthorCount = 0;

  for (const c of filteredCreators ?? []) {
    if (cityScope && isCitySelfCredit(c, cityScope)) continue;
    const role = classifyCreatorRole(c.roleName, "author");
    const roleLabel = normalizeCreatorRoleLabel(c.roleName, "author") ?? CREATOR_ROLE_LABELS.author;
    const rawDid = c.did?.trim() || undefined;
    const canonicalDid = rawDid ? resolveCanonicalArticleDid(rawDid, options) : undefined;
    const cleanName = c.name?.trim() || undefined;
    if (!canonicalDid && !cleanName) continue;
    if (!canonicalDid && cleanName && cityScope && isCitySelfCredit({ name: cleanName }, cityScope)) continue;
    const url = c.url && isCreditUrl(c.url) ? c.url : undefined;
    const entityType = c.type === "Organization" ? "Organization" : "Person";
    credits.push({
      role,
      roleLabel,
      ...(canonicalDid ? { did: canonicalDid } : {}),
      ...(rawDid ? { rawDid } : {}),
      ...(cleanName ? { name: cleanName } : {}),
      ...(url ? { url } : {}),
      entityType,
    });
    if (role === "author") {
      if (canonicalDid) {
        if (!seenAuthorDids.has(canonicalDid)) {
          seenAuthorDids.add(canonicalDid);
          authorDids.push(canonicalDid);
        }
      } else if (cleanName) {
        const key = `${entityType}\0${cleanName.toLowerCase()}\0${url ?? ""}`;
        if (!seenNamelessAuthors.has(key)) {
          seenNamelessAuthors.add(key);
          unnamedAuthorCount += 1;
        }
      }
    }
  }

  const hadRawCreators = Boolean(rawList && rawList.length > 0);
  const hadOtherCredits = edition ? hasExplicitNonCreatorFields(edition) : hasExplicitNonCreatorFields(item);

  if (!hadRawCreators && !hadOtherCredits && credits.length === 0 && item.workKind === "article") {
    const rawSigner = (edition?.by ?? item.origin?.by ?? item.authorDid)?.trim();
    const canonicalSigner = rawSigner ? resolveCanonicalArticleDid(rawSigner, options) : undefined;
    if (rawSigner && canonicalSigner && (isCreatorDid(rawSigner) || isCreatorDid(canonicalSigner))) {
      const isCity = cityScope ? isCitySelfCredit({ did: canonicalSigner }, cityScope) : false;
      if (!isCity) {
        const fallbackName = item.authorNameOverride?.trim() || undefined;
        credits.push({
          role: "author",
          roleLabel: CREATOR_ROLE_LABELS.author,
          did: canonicalSigner,
          rawDid: rawSigner,
          ...(fallbackName ? { name: fallbackName } : {}),
          entityType: "Person",
        });
        authorDids.push(canonicalSigner);
      }
    }
  }

  return {
    credits,
    ...(creditText ? { creditText } : {}),
    authorDids,
    authorCount: authorDids.length + unnamedAuthorCount,
    cleared: false,
  };
}

/** Returns true when `item` (or any non-cleared edition of `item`) credits one of `targetDids` as an `Author`. */
export function articleCreditsAuthorDid(
  item: ArchiveMaterialItem,
  targetDids: ReadonlySet<string> | string,
  options?: Pick<PublicArticleResolveOptions, "city" | "resolveDid">,
): boolean {
  if (item.workKind !== "article") return false;
  const targets = new Set<string>();
  if (typeof targetDids === "string") {
    const clean = targetDids.trim();
    if (clean) targets.add(resolveCanonicalArticleDid(clean, options));
  } else {
    for (const d of targetDids) {
      const clean = d.trim();
      if (clean) targets.add(resolveCanonicalArticleDid(clean, options));
    }
  }
  if (targets.size === 0) return false;

  const editions = item.article?.articles;
  if (editions && editions.length > 0) {
    return editions.some((ed) => resolveArticleEditionCredits(item, ed, options).authorDids.some((did) => targets.has(did)));
  }
  return resolveArticleEditionCredits(item, undefined, options).authorDids.some((did) => targets.has(did));
}

function normalizedEditionLang(raw: string): string {
  const norm = normalizeArticleLang(raw);
  if (norm && BCP47_TAG.test(norm)) return norm;
  const trimmed = raw.trim();
  return BCP47_TAG.test(trimmed) ? trimmed : "en";
}

export function defaultPublicEdition(
  item: ArchiveMaterialItem,
  editions: readonly DeckArticleRef[] = item.article?.articles ?? [],
): DeckArticleRef | undefined {
  if (editions.length === 0) return undefined;
  return (
    editions.find((a) => normalizeArticleLang(a.lang) === "en") ??
    editions.find((a) => !a.lang) ??
    editions.find((a) => a.cid === item.fileCid) ??
    editions[0]
  );
}

export function archiveSlugTitleOf(titles: {
  readonly englishManuscriptTitle?: string | undefined;
  readonly defaultManuscriptTitle?: string | undefined;
  readonly englishEditionTitle?: string | undefined;
  readonly defaultEditionTitle?: string | undefined;
  readonly itemTitle: string;
}): string {
  const usable = (title: string | undefined): string | undefined => {
    const trimmed = title?.trim();
    return trimmed && titleSlug(trimmed) !== "" ? trimmed : undefined;
  };
  return (
    usable(titles.englishManuscriptTitle) ??
    usable(titles.defaultManuscriptTitle) ??
    usable(titles.englishEditionTitle) ??
    usable(titles.defaultEditionTitle) ??
    titles.itemTitle
  );
}

/** Resolves one `ArchiveMaterialItem` into a `ResolvedPublicArticle`, or `undefined` when ineligible or unreadable. */
export function resolvePublicOriginalArticle(
  item: ArchiveMaterialItem,
  options?: PublicArticleResolveOptions,
): ResolvedPublicArticle | undefined {
  if (!isPublicOriginalArticleCandidate(item) || !item.article) return undefined;
  const maxBytes = options?.maxBlobBytes ?? DEFAULT_MAX_ARTICLE_BLOB_BYTES;
  const readableRefs = item.article.articles.filter((ed) => {
    const cid = ed.cid.trim();
    if (!cid || !(ed.size > 0 && ed.size <= maxBytes)) return false;
    return options?.isReadableBlob ? options.isReadableBlob(cid, ed.size) : true;
  });
  if (readableRefs.length === 0) return undefined;

  const defRef = defaultPublicEdition(item, readableRefs);
  if (!defRef) return undefined;

  const workRef = item.origin?.blockRef ?? item.article.workKey ?? item.ref;
  const blockId = recapBlockId(workRef);
  const shortCode = shortCodeOfId(blockId, options?.blockCodes);

  const enRef = readableRefs.find((ed) => normalizeArticleLang(ed.lang) === "en");
  const slugTitle =
    (enRef?.title && titleSlug(enRef.title) !== "" ? enRef.title : undefined) ??
    (defRef.title && titleSlug(defRef.title) !== "" ? defRef.title : undefined) ??
    readableRefs.map((ed) => ed.title).find((t): t is string => Boolean(t && titleSlug(t) !== "")) ??
    item.title;
  const articleSlug = recordSlug(blockId, slugTitle, options?.blockCodes);
  const archivePath = `/archive/b/${articleSlug}`;

  const editionCredits = readableRefs.map((ed) => ({
    ed,
    resolved: resolveArticleEditionCredits(item, ed, options),
  }));

  const allAuthorDids: string[] = [];
  const seenAuthors = new Set<string>();
  const namelessAuthorKeys = new Set<string>();
  let hasOrgAuthor = false;
  for (const { resolved } of editionCredits) {
    for (const did of resolved.authorDids) {
      if (!seenAuthors.has(did)) {
        seenAuthors.add(did);
        allAuthorDids.push(did);
      }
    }
    for (const c of resolved.credits) {
      if (c.role !== "author") continue;
      if (c.entityType === "Organization") hasOrgAuthor = true;
      if (!c.did && c.name) namelessAuthorKeys.add(`${c.entityType}\0${c.name.toLowerCase()}\0${c.url ?? ""}`);
    }
  }
  const totalAuthorCount = allAuthorDids.length + namelessAuthorKeys.size;
  if (totalAuthorCount === 0 || allAuthorDids.length === 0) return undefined;

  const soleAuthorDid = totalAuthorCount === 1 && allAuthorDids.length === 1 && !hasOrgAuthor ? allAuthorDids[0] : undefined;
  const originBy = item.origin?.by;
  const selfPublished = Boolean(
    soleAuthorDid &&
      (!originBy || resolveCanonicalArticleDid(originBy, options) === soleAuthorDid) &&
      readableRefs.every((ed) => Boolean(ed.by && resolveCanonicalArticleDid(ed.by, options) === soleAuthorDid)),
  );

  const site = soleAuthorDid && selfPublished ? options?.siteOfDid?.(soleAuthorDid) : undefined;
  const primaryHandle = canServeGardenWork(site, workRef) ? site.handle : undefined;
  let gardenSlug: string | undefined;
  if (primaryHandle && site) {
    const explicitSlug = normalizeExplicitGardenSlug(site.workTaxonomy?.get(workRef)?.slug);
    const preallocated = !explicitSlug ? site.workSlugs?.get(workRef) : undefined;
    if (preallocated) {
      gardenSlug = preallocated;
    } else {
      const used = new Set<string>(PROTECTED_GARDEN_SLUGS);
      for (const r of site.reservedSlugs ?? []) used.add(r);
      const lockedSlug = !explicitSlug ? normalizeExplicitGardenSlug(options?.lockedWorkSlugs?.get(workRef)) : undefined;
      const baseSlug =
        explicitSlug ??
        lockedSlug ??
        resolveGardenWorkBaseSlug({
          editions: readableRefs.map((ed) => ({
            lang: normalizedEditionLang(ed.lang),
            title: ed.title?.trim() || (ed === defRef ? item.title : undefined),
          })),
          defaultTitle: defRef.title?.trim() || item.title,
        });
      gardenSlug = claimUniqueGardenSlug(baseSlug, used);
    }
  }
  const primaryPath = primaryHandle && gardenSlug ? `/@${primaryHandle}/${gardenSlug}` : archivePath;

  const editions: PublicArticleEdition[] = editionCredits.map(({ ed, resolved }) => {
    const lang = !ed.lang && enRef ? "und" : normalizedEditionLang(ed.lang);
    const selector = ed.lang ? encodeURIComponent(lang) : "orig";
    const isDefault = ed === defRef;
    const edArchivePath = isDefault ? archivePath : `${archivePath}?article=${selector}`;
    const edPrimaryPath = isDefault ? primaryPath : `${primaryPath}?article=${selector}`;
    const title = ed.title?.trim() || item.title;
    const about = ed.about?.trim() || (isDefault ? item.excerpt.trim() || undefined : undefined);
    const edUpdatedAt = ed.at && ed.at > 0 ? ed.at : item.at;
    const publishedAt = ed.publishedAt && ed.publishedAt > 0 ? Math.min(edUpdatedAt, ed.publishedAt) : edUpdatedAt;
    return {
      ref: ed,
      lang,
      isDefault,
      title,
      ...(about ? { about } : {}),
      publishedAt,
      archivePath: edArchivePath,
      primaryPath: edPrimaryPath,
      credits: resolved.credits,
      ...(resolved.creditText ? { creditText: resolved.creditText } : {}),
      authorDids: resolved.authorDids,
      authorCount: resolved.authorCount,
    };
  });

  editions.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  const defaultEdition = editions.find((e) => e.isDefault) ?? editions[0];
  if (!defaultEdition) return undefined;

  let earliestAt = Number.POSITIVE_INFINITY;
  let latestAt = item.at;
  for (const ed of editions) {
    if (ed.publishedAt > 0 && ed.publishedAt < earliestAt) earliestAt = ed.publishedAt;
    const revAt = ed.ref.at && ed.ref.at > 0 ? ed.ref.at : ed.publishedAt;
    if (revAt > latestAt) latestAt = revAt;
  }
  const publishedAt = Number.isFinite(earliestAt) ? earliestAt : item.at;

  return {
    workRef,
    blockId,
    shortCode,
    articleSlug,
    ...(gardenSlug ? { gardenSlug } : {}),
    archivePath,
    primaryPath,
    ...(primaryHandle ? { primaryHandle } : {}),
    visible: true,
    defaultTitle: defaultEdition.title,
    ...(defaultEdition.about ? { defaultAbout: defaultEdition.about } : {}),
    defaultLang: defaultEdition.lang,
    defaultEdition,
    editions,
    credits: defaultEdition.credits,
    ...(defaultEdition.creditText ? { creditText: defaultEdition.creditText } : {}),
    authorDids: allAuthorDids,
    authorCount: totalAuthorCount,
    ...(soleAuthorDid ? { soleAuthorDid } : {}),
    selfPublished,
    publishedAt,
    updatedAt: latestAt,
  };
}

function withGardenPath(art: ResolvedPublicArticle, handle: string, gardenSlug: string): ResolvedPublicArticle {
  const primaryPath = `/@${handle}/${gardenSlug}`;
  if (art.primaryPath === primaryPath && art.gardenSlug === gardenSlug && art.primaryHandle === handle) {
    return art;
  }
  const editions: PublicArticleEdition[] = art.editions.map((ed) => ({
    ...ed,
    primaryPath: ed.isDefault ? primaryPath : `${primaryPath}?article=${encodeURIComponent(ed.ref.lang ? ed.lang : "orig")}`,
  }));
  editions.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  const defaultEdition = editions.find((e) => e.isDefault) ?? editions[0] ?? art.defaultEdition;
  return {
    ...art,
    gardenSlug,
    primaryHandle: handle,
    primaryPath,
    defaultEdition,
    editions,
  };
}

/** Resolves and orders all eligible public original `Article`s across `items` (newest first by `publishedAt`). */
export function resolvePublicOriginalArticles(
  items: Iterable<ArchiveMaterialItem>,
  options?: PublicArticleResolveOptions,
): readonly ResolvedPublicArticle[] {
  const list = Array.isArray(items) ? (items as readonly ArchiveMaterialItem[]) : [...items];
  const blockCodes =
    options?.blockCodes ??
    recordCodeMap(
      list
        .filter((m) => m.origin !== undefined || m.article !== undefined)
        .map((m) => recapBlockId(m.origin?.blockRef ?? m.article?.workKey ?? m.ref)),
    );
  const sharedOptions: PublicArticleResolveOptions = { ...options, blockCodes };
  const initial: ResolvedPublicArticle[] = [];
  for (const item of list) {
    const art = resolvePublicOriginalArticle(item, sharedOptions);
    if (art) initial.push(art);
  }

  const byAuthor = new Map<string, { readonly site: GardenSiteRouteInfo; readonly works: ResolvedPublicArticle[] }>();
  for (const art of initial) {
    if (!art.soleAuthorDid || !art.selfPublished || !art.primaryHandle) continue;
    const site = sharedOptions.siteOfDid?.(art.soleAuthorDid);
    if (!canServeGardenWork(site, art.workRef)) continue;
    const bucket = byAuthor.get(site.handle);
    if (bucket) bucket.works.push(art);
    else byAuthor.set(site.handle, { site, works: [art] });
  }

  const updatedByRef = new Map<string, ResolvedPublicArticle>();
  for (const { site, works } of byAuthor.values()) {
    const used = new Set<string>(PROTECTED_GARDEN_SLUGS);
    for (const r of site.reservedSlugs ?? []) used.add(r);
    const chrono = [...works].sort((a, b) => a.publishedAt - b.publishedAt || (a.blockId < b.blockId ? -1 : a.blockId > b.blockId ? 1 : 0));
    for (const art of chrono) {
      const explicitSlug = normalizeExplicitGardenSlug(site.workTaxonomy?.get(art.workRef)?.slug);
      const pre = !explicitSlug ? site.workSlugs?.get(art.workRef) : undefined;
      let slug: string;
      if (pre && !used.has(pre)) {
        used.add(pre);
        slug = pre;
      } else {
        const locked = !explicitSlug ? normalizeExplicitGardenSlug(sharedOptions.lockedWorkSlugs?.get(art.workRef)) : undefined;
        const base =
          explicitSlug ??
          locked ??
          resolveGardenWorkBaseSlug({
            editions: art.editions.map((ed) => ({
              lang: ed.lang,
              title: ed.ref.title?.trim() || (ed.isDefault ? art.defaultTitle : undefined),
            })),
            defaultTitle: art.defaultTitle,
          });
        slug = claimUniqueGardenSlug(base, used);
      }
      updatedByRef.set(art.workRef, withGardenPath(art, site.handle, slug));
    }
  }

  const resolved = initial.map((art) => updatedByRef.get(art.workRef) ?? art);
  resolved.sort((a, b) => b.publishedAt - a.publishedAt || (a.workRef < b.workRef ? -1 : a.workRef > b.workRef ? 1 : 0));
  return resolved;
}

/** Resolves a flat Garden slug or `[title-slug-]shortCode` URL segment to its matching `ResolvedPublicArticle`. */
export function resolvePublicOriginalArticleSlug(
  param: string,
  articles: Iterable<ResolvedPublicArticle>,
  blockCodes?: ReadonlyMap<string, string>,
): ResolvedPublicArticle | undefined {
  const list = Array.isArray(articles) ? (articles as readonly ResolvedPublicArticle[]) : [...articles];
  const clean = decodeURIComponent(param).trim().toLowerCase();
  if (clean) {
    const byGardenSlug = list.find((a) => a.gardenSlug === clean);
    if (byGardenSlug) return byGardenSlug;
  }
  const codes = blockCodes ?? new Map(list.map((a) => [a.blockId, a.shortCode]));
  return resolveRecordSlug(
    param,
    list,
    (a) => a.blockId,
    (a) => a.defaultTitle,
    codes,
  );
}
