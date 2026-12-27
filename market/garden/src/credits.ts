import {
  type ArchiveMaterialItem,
  articleCreditsAuthorDid,
  type CityView,
  type Creator,
  canServeGardenWork,
  cell,
  derive,
  fromUtf8,
  isCreatorDid,
  isManuscript,
  isPublicOriginalArticleCandidate,
  localReady,
  normalizeArticleLang,
  normalizeCreatorRoleLabel,
  type PublicArticleCredit,
  type PublicArticleResolveOptions,
  type ResolvedPublicArticle,
  recapBlockId,
  recordCodeMap,
  resolveCityDid,
  resolvePersonSlug,
  resolvePublicOriginalArticleSlug,
  resolvePublicOriginalArticles,
  type Source,
} from "@pol/app-kit";
import { sha256, toHex, utf8 } from "@pol/zu";
import type { PublicationArticleResult, PublicationDirectory, PublicationDirectoryItem } from "./model.ts";
import { cleanPortfolioManuscript, publicReader, type WatchPortfolio } from "./portfolio.ts";
import type { Ctx } from "./site-helpers.ts";
import { type GardenSlice, gardenCreditsUnit, gardenSiteRouteOf } from "./units.ts";

const MAX_PUBLICATION_MANUSCRIPT_BYTES = 4 * 1024 * 1024;

function sha256TextHex(text: string): string {
  return toHex(sha256(utf8(text)));
}

function resolveAuthorLabels(
  credits: readonly PublicArticleCredit[],
  slice: GardenSlice,
  resolveSubject: (did: string) => string,
): PublicationDirectoryItem["authors"] {
  const out: Array<{ readonly name: string; readonly handle?: string; readonly url?: string }> = [];
  for (const c of credits) {
    if (c.role !== "author") continue;
    const subject = c.did ? resolveSubject(c.did) : undefined;
    const handle = subject ? (slice.names.get(subject) ?? (c.did ? slice.names.get(c.did) : undefined)) : undefined;
    const cardName = subject ? (slice.people.get(subject)?.card?.body.name?.trim() ?? "") : "";
    const explicit = c.name?.trim() ?? "";
    const name =
      (explicit && !explicit.startsWith("did:") ? explicit : "") ||
      (cardName && !cardName.startsWith("did:") ? cardName : "") ||
      (handle ? `@${handle}` : "");
    if (!name) continue;
    out.push({
      name,
      ...(handle ? { handle } : {}),
      ...(c.url ? { url: c.url } : {}),
    });
  }
  return out;
}

function buildItemMediaMaps(
  item: ArchiveMaterialItem,
  allItems: readonly ArchiveMaterialItem[],
): {
  readonly photos: Readonly<Record<string, { readonly cid: string; readonly mime: string }>>;
  readonly slides: Readonly<Record<number, { readonly cid: string; readonly mime: string }>>;
} {
  const photos: Record<string, { readonly cid: string; readonly mime: string }> = {};
  const putPhoto = (key: string | undefined, cid: string | undefined, mime: string | undefined, overwrite = true) => {
    if (!key || !cid) return;
    if (!overwrite && Object.hasOwn(photos, key)) return;
    photos[key] = { cid, mime: mime?.trim() || "image/png" };
  };

  for (const p of item.article?.photos ?? []) {
    if (!p.cid) continue;
    putPhoto(p.key, p.cid, p.type, false);
    if (p.ref) {
      putPhoto(p.ref, p.cid, p.type, false);
      putPhoto(sha256TextHex(p.ref), p.cid, p.type, false);
    }
    putPhoto(p.cid, p.cid, p.type, false);
  }

  const registerImageMaterial = (m: ArchiveMaterialItem, rawRef: string | undefined, overwrite: boolean) => {
    const cid = m.posterCid ?? m.fileCid ?? m.cid;
    if (!cid) return;
    const mime = m.mime || "image/png";
    putPhoto(rawRef, cid, mime, overwrite);
    if (rawRef) putPhoto(sha256TextHex(rawRef), cid, mime, overwrite);
    putPhoto(m.ref, cid, mime, overwrite);
    putPhoto(sha256TextHex(m.ref), cid, mime, overwrite);
    putPhoto(m.manuscriptPhotoId, cid, mime, overwrite);
    if (m.origin) {
      const originRef = `${m.origin.by}~${m.origin.key}`;
      putPhoto(originRef, cid, mime, overwrite);
      putPhoto(sha256TextHex(originRef), cid, mime, overwrite);
    }
    putPhoto(cid, cid, mime, overwrite);
  };

  for (const rawRef of item.from ?? item.article?.from ?? []) {
    const linked = allItems.find(
      (m) => m.kind === "image" && (m.ref === rawRef || (m.origin !== undefined && `${m.origin.by}~${m.origin.key}` === rawRef)),
    );
    if (linked) registerImageMaterial(linked, rawRef, true);
  }

  const cover = item.article?.cover;
  if (cover?.cid) {
    putPhoto(cover.cid, cover.cid, cover.type, false);
  } else if (item.posterCid) {
    putPhoto(item.posterCid, item.posterCid, item.mime, false);
  }

  const slides: Record<number, { readonly cid: string; readonly mime: string }> = {};
  for (const fig of item.publication?.figures ?? item.article?.legacyPublication?.figures ?? []) {
    if (fig.slide > 0 && fig.cid && !Object.hasOwn(slides, fig.slide)) {
      slides[fig.slide] = { cid: fig.cid, mime: fig.type || "image/png" };
    }
  }
  return { photos, slides };
}

function toDirectoryItem(
  art: ResolvedPublicArticle,
  slice: GardenSlice,
  resolveSubject: (did: string) => string,
): PublicationDirectoryItem {
  return {
    workRef: art.workRef,
    articleSlug: art.articleSlug,
    primaryPath: art.primaryPath,
    ...(art.primaryHandle ? { primaryHandle: art.primaryHandle } : {}),
    archivePath: art.archivePath,
    title: art.defaultTitle,
    ...(art.defaultAbout ? { about: art.defaultAbout } : {}),
    defaultLang: art.defaultLang,
    languages: art.editions.map((e) => e.lang),
    publishedAt: art.publishedAt,
    updatedAt: art.updatedAt,
    authors: resolveAuthorLabels(art.credits, slice, resolveSubject),
  };
}

function normalizeCreators(creator: readonly Creator[] | undefined): readonly Creator[] | undefined {
  if (!creator) return undefined;
  let changed = false;
  const next = creator.map((c) => {
    if (c.roleName === undefined) return c;
    const normalized = normalizeCreatorRoleLabel(c.roleName);
    if (!normalized || normalized === c.roleName) return c;
    changed = true;
    return { ...c, roleName: normalized };
  });
  return changed ? next : creator;
}

function profileOwner(target: string, names: ReadonlyMap<string, string>, city: CityView, people: readonly string[]): string | undefined {
  const name = target.trim().replace(/^@/, "").toLowerCase();
  for (const [did, handle] of names) {
    if (handle.toLowerCase() === name) return resolveCityDid(city, did);
  }
  if (!name.startsWith("u-") && !isCreatorDid(name)) return undefined;
  const candidates = new Set([...city.residents, ...names.keys(), ...Object.keys(city.seatDids ?? {}), ...people]);
  const did = resolvePersonSlug(name, candidates);
  return did !== undefined && candidates.has(did) ? resolveCityDid(city, did) : undefined;
}

export function gardenCredits(ctx: Ctx, city: string, sites: Source<GardenSlice>) {
  const revision = cell(0);
  const waitingManuscriptCids = new Set<string>();
  let stopWaitingWatch: (() => void) | undefined;
  const bumpRevision = () => revision.set(revision.getSnapshot() + 1);
  const watchWaitingCid = (cid: string) => {
    waitingManuscriptCids.add(cid);
    if (!stopWaitingWatch) {
      stopWaitingWatch = ctx.files.watch((arrived) => {
        if (!waitingManuscriptCids.delete(arrived)) return;
        if (waitingManuscriptCids.size === 0 && stopWaitingWatch) {
          const stop = stopWaitingWatch;
          stopWaitingWatch = undefined;
          stop();
        }
        bumpRevision();
      });
    }
  };
  const start = () => {
    const records = ctx.projections.register(gardenCreditsUnit(city));
    ctx.effect(() => {
      const stop = [records.subscribe(bumpRevision), sites.subscribe(bumpRevision), ctx.city.source.subscribe(bumpRevision)];
      return () => {
        for (const off of stop) off();
        if (stopWaitingWatch) {
          const offWatch = stopWaitingWatch;
          stopWaitingWatch = undefined;
          offWatch();
        }
        waitingManuscriptCids.clear();
      };
    }, "garden.credits");
    const index = derive([records, ctx.city.source, sites], (folded, view, slice) =>
      folded.resolve(view, {
        siteOfDid: (did) => gardenSiteRouteOf(slice, resolveCityDid(view, did)) ?? gardenSiteRouteOf(slice, did),
      }),
    );
    const publicIndex = derive([records, ctx.city.source, sites], (folded, view, slice) =>
      folded.publicIndex(view, {
        siteOfDid: (did) => gardenSiteRouteOf(slice, resolveCityDid(view, did)) ?? gardenSiteRouteOf(slice, did),
      }),
    );
    const publicMaterials = derive([records, ctx.city.source, sites], (folded, view, slice) => {
      const raw =
        typeof (folded as { publicMaterials?: unknown }).publicMaterials === "function"
          ? folded.publicMaterials(view)
          : { materials: [] as readonly ArchiveMaterialItem[], resolveSubject: (did: string) => resolveCityDid(view, did) };
      const blockCodes = recordCodeMap(
        raw.materials.filter((m) => m.origin !== undefined).map((m) => recapBlockId(m.origin?.blockRef ?? m.ref)),
      );
      const siteOfDid = (did: string) => gardenSiteRouteOf(slice, raw.resolveSubject(did)) ?? gardenSiteRouteOf(slice, did);
      const resolveOpts: PublicArticleResolveOptions = {
        city: view,
        resolveDid: raw.resolveSubject,
        siteOfDid,
        blockCodes,
        maxBlobBytes: MAX_PUBLICATION_MANUSCRIPT_BYTES,
      };
      return {
        materials: raw.materials,
        resolveSubject: raw.resolveSubject,
        blockCodes,
        siteOfDid,
        resolveOpts,
        slice,
      };
    });
    return { records, index, publicIndex, publicMaterials };
  };
  let catalogue: ReturnType<typeof start> | undefined;
  const index = async () => {
    catalogue ??= start();
    await localReady(catalogue.records);
    return catalogue.index.getSnapshot();
  };
  const publicationSnapshot = async () => {
    catalogue ??= start();
    await localReady(catalogue.records);
    return catalogue.publicMaterials.getSnapshot();
  };
  const collectOwnerArticles = (
    snap: Awaited<ReturnType<typeof publicationSnapshot>>,
    owner: string,
  ): Array<{ readonly item: ArchiveMaterialItem; readonly article: ResolvedPublicArticle }> => {
    const canonicalOwner = snap.resolveSubject(owner);
    const candidates = snap.materials.filter((item) => isPublicOriginalArticleCandidate(item));
    const resolvedByWork = new Map<string, ResolvedPublicArticle>();
    for (const art of resolvePublicOriginalArticles(candidates, snap.resolveOpts)) {
      resolvedByWork.set(art.workRef, art);
    }
    const entries: Array<{ readonly item: ArchiveMaterialItem; readonly article: ResolvedPublicArticle }> = [];
    for (const item of candidates) {
      if (!articleCreditsAuthorDid(item, canonicalOwner, snap.resolveOpts)) continue;
      const article = resolvedByWork.get(item.origin?.blockRef ?? item.article?.workKey ?? item.ref);
      if (article) entries.push({ item, article });
    }
    entries.sort((a, b) => b.article.publishedAt - a.article.publishedAt || a.article.workRef.localeCompare(b.article.workRef));
    return entries;
  };
  const find = (target: string, people: readonly string[]) =>
    profileOwner(target, sites.getSnapshot().names, ctx.city.source.getSnapshot(), people);
  const watchPortfolio: WatchPortfolio = (owner, update) => {
    catalogue ??= start();
    const { records, publicIndex } = catalogue;
    const nameOf = (did: string) => {
      const slice = sites.getSnapshot();
      const subject = resolveCityDid(ctx.city.source.getSnapshot(), did);
      const card = slice.people.get(subject)?.card?.body.name?.trim() || slice.people.get(did)?.card?.body.name?.trim();
      if (card && !card.startsWith("did:")) return card;
      const handle = slice.names.get(subject)?.trim() || slice.names.get(did)?.trim();
      if (handle && !handle.startsWith("did:") && !/^[0-9a-f]{16}$/.test(handle)) return handle;
      return undefined;
    };
    const reader = publicReader(ctx, owner, update, { nameOf });
    const send = () => {
      const { ready, error } = records.status.getSnapshot();
      if (!ready && error === undefined) return;
      void reader.refresh(error === undefined ? publicIndex.getSnapshot() : undefined);
    };
    const stop = [
      publicIndex.subscribe(send),
      records.status.subscribe(send),
      sites.subscribe(send),
      ctx.files.watch((cid) => {
        if (reader.fileArrived(cid)) send();
      }),
    ];
    send();
    return () => {
      reader.close();
      for (const off of stop) off();
    };
  };
  return {
    revision,
    watchPortfolio,
    async owner(target: string) {
      return find(target, target.startsWith("u-") || isCreatorDid(target) ? (await index()).people : []);
    },
    async read(id: string) {
      const reading = (await index()).read(id);
      if (!reading) return undefined;
      const creator = normalizeCreators(reading.creator);
      return creator !== reading.creator ? { ...reading, ...(creator ? { creator } : {}) } : reading;
    },
    async profile(target: string) {
      const current = await index();
      const owner = find(target, current.people);
      if (!owner) return undefined;
      const items = current.profile(owner).map((item) => {
        const creator = normalizeCreators(item.creator);
        return creator !== item.creator ? { ...item, ...(creator ? { creator } : {}) } : item;
      });
      return { owner, handle: sites.getSnapshot().names.get(owner) ?? "", items };
    },
    async readPublicationDirectory(owner: string): Promise<PublicationDirectory | undefined> {
      const snap = await publicationSnapshot();
      const canonicalOwner = snap.resolveSubject(owner);
      const entries = collectOwnerArticles(snap, canonicalOwner);
      return {
        owner: canonicalOwner,
        items: entries.map(({ article }) => toDirectoryItem(article, snap.slice, snap.resolveSubject)),
      };
    },
    async readPublicationArticle(owner: string, handle: string, slug: string, requestedLang?: string): Promise<PublicationArticleResult> {
      const snap = await publicationSnapshot();
      const canonicalOwner = snap.resolveSubject(owner);
      const cleanHandle = handle.trim().toLowerCase();
      const siteRoute = snap.siteOfDid(canonicalOwner);
      if (!canServeGardenWork(siteRoute) || siteRoute.handle !== cleanHandle) {
        return { status: "not_found" };
      }
      const entries = collectOwnerArticles(snap, canonicalOwner);
      const ownHosted = entries.filter((e) => e.article.primaryHandle === cleanHandle);
      const directMatch = ownHosted.find((e) => e.article.articleSlug === slug);
      const resolvedMatch = directMatch
        ? directMatch.article
        : resolvePublicOriginalArticleSlug(
            slug,
            ownHosted.map((e) => e.article),
            snap.blockCodes,
          );
      const target = directMatch ?? (resolvedMatch ? ownHosted.find((e) => e.article === resolvedMatch) : undefined);
      if (!target) return { status: "not_found" };

      const { item, article } = target;
      let selectedEd = article.defaultEdition;
      if (requestedLang !== undefined) {
        const want = (normalizeArticleLang(requestedLang) ?? "").toLowerCase();
        const key = want === "orig" ? "" : want;
        selectedEd =
          article.editions.find((e) => (normalizeArticleLang(e.ref.lang) ?? "").toLowerCase() === key) ??
          article.editions.find((e) => e.lang.toLowerCase() === key) ??
          article.defaultEdition;
      }

      const cid = selectedEd.ref.cid;
      const size = selectedEd.ref.size;
      if (!(size > 0 && size <= MAX_PUBLICATION_MANUSCRIPT_BYTES)) return { status: "not_found" };

      const fileState = await ctx.files.state(cid);
      if (fileState === "refused") return { status: "not_found" };

      const bytes = await ctx.files.read(cid);
      if (!bytes || bytes.length !== size) {
        if (fileState === "absent") return { status: "not_found" };
        watchWaitingCid(cid);
        return { status: "syncing", title: selectedEd.title };
      }

      const rawText = fromUtf8(bytes);
      if (!rawText) return { status: "not_found" };
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return { status: "not_found" };
      }
      if (!parsed || typeof parsed !== "object") return { status: "not_found" };
      const maxPages = item.article?.pages ?? item.deck?.pages ?? 0;
      const manuscript = cleanPortfolioManuscript(parsed, maxPages);
      if (!manuscript || (!isManuscript(manuscript) && manuscript.sections.length === 0)) {
        return { status: "not_found" };
      }

      const basePath = `/@${cleanHandle}/${article.articleSlug}`;
      const pathFor = (edition: typeof selectedEd) =>
        edition.isDefault ? basePath : `${basePath}?article=${encodeURIComponent(edition.ref.lang ? edition.lang : "orig")}`;
      const { photos, slides } = buildItemMediaMaps(item, snap.materials);
      const displayTitle = (manuscript.title?.trim() || selectedEd.title || article.defaultTitle).trim();
      const lead = (manuscript.lead?.trim() || selectedEd.about?.trim() || article.defaultAbout?.trim() || "").trim();
      const otherArticles = entries
        .filter((e) => e.article.workRef !== article.workRef)
        .slice(0, 3)
        .map(({ article: other }) => toDirectoryItem(other, snap.slice, snap.resolveSubject));

      return {
        status: "ok",
        workRef: article.workRef,
        articleSlug: article.articleSlug,
        basePath,
        canonicalPath: pathFor(selectedEd),
        lang: selectedEd.lang,
        isDefaultEdition: selectedEd.isDefault,
        editions: article.editions.map((ed) => ({
          lang: ed.lang,
          isDefault: ed.isDefault,
          title: ed.title,
          path: pathFor(ed),
        })),
        title: displayTitle,
        ...(manuscript.subtitle && manuscript.subtitle !== displayTitle ? { subtitle: manuscript.subtitle } : {}),
        ...(lead && lead !== displayTitle && lead !== manuscript.subtitle ? { lead } : {}),
        publishedAt: article.publishedAt,
        updatedAt: Math.max(article.updatedAt, selectedEd.publishedAt),
        authors: resolveAuthorLabels(selectedEd.credits, snap.slice, snap.resolveSubject),
        ...(selectedEd.creditText ? { creditText: selectedEd.creditText } : {}),
        manuscript,
        photos,
        slides,
        otherArticles,
      };
    },
  };
}
