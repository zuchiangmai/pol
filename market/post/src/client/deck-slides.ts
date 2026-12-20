import { buildDeckChapters, type CreatorCredits, type DeckArticleContent, type DeckChapter, ref } from "@pol/app-kit";
import { lang } from "@pol/locale/words";
import { type OpenedDeckSlides, openDeckSlides } from "@pol/ui-kit/deck-slides";
import {
  buildItemSlidesMap,
  buildMaterialPhotosMap,
  collectManuscriptSlidePages,
  deckChaptersToArticle,
  manuscriptToArticle,
  readPostDeckArticle,
} from "../article.ts";
import {
  type ArticleBlock,
  creditsOf,
  type DeckSlideAttachment,
  type DraftFormat,
  editionCredits,
  isImportableArticleMaterial,
  type MaterialItem,
  type MediaAttachment,
  type MediaOrigin,
  materialEvent,
  type PostDeckChapter,
  resolvedMaterialWorkKind,
} from "../model.ts";
import { archivedPublication } from "../publication.ts";

export async function resolveSlideAttachment(
  item: MaterialItem,
  page: number,
  slides: OpenedDeckSlides | undefined,
  image: { readonly cid: string; readonly type: string } | undefined,
  save: Parameters<typeof extractDeckAssetsForDraft>[0]["saveMedia"],
): Promise<MediaAttachment | undefined> {
  if (!Number.isSafeInteger(page) || page < 1) return;
  const origin = item.source === "private" ? "pod" : "archive";
  const fromRef = item.ref;
  const alt = `${item.title} — P${page}`;
  if (slides) {
    if (page > slides.count) return;
    const rendered = await slides.renderSlideJpeg(page, 1600);
    if (!rendered) return;
    return save(rendered.bytes, "image/jpeg", alt, { origin, fromRef, width: rendered.width, height: rendered.height });
  }
  if (image?.cid && image.type.toLowerCase().startsWith("image/")) return { cid: image.cid, mime: image.type, origin, fromRef, alt };
}

export function pickArticleEntry(item: MaterialItem, preferredLang?: string) {
  const list = isImportableArticleMaterial(item) ? (item.article?.articles ?? item.deck?.articles ?? []) : [];
  if (list.length === 0) return undefined;
  const matchLang = (raw: string | undefined) => {
    const want = raw?.trim() ?? "";
    if (!want || want === "x-pseudo") return undefined;
    const lower = want.toLowerCase();
    const base = lower.split("-")[0];
    return (
      list.find((a) => a.lang.trim().toLowerCase() === lower) ??
      list.find((a) => {
        const entryLang = a.lang.trim().toLowerCase();
        return entryLang !== "" && entryLang.split("-")[0] === base;
      })
    );
  };
  if (preferredLang === "" && list.some((a) => a.lang === "")) return list.find((a) => a.lang === "");
  const activeUiLang = lang();
  return (
    matchLang(preferredLang) ??
    matchLang(activeUiLang === "x-pseudo" ? "en" : activeUiLang) ??
    list.find((a) => a.lang.trim() === "") ??
    list[0]
  );
}

export async function extractDeckAssetsForDraft(input: {
  readonly item: MaterialItem;
  readonly format: DraftFormat;
  readonly preferredLang?: string;
  readonly allMaterials?: readonly MaterialItem[];
  readonly preloadedChapters?: readonly DeckChapter[];
  readonly openedDeck?: OpenedDeckSlides;
  readonly loadDeckChapters?: (itemId: string, preferredLang?: string) => Promise<readonly DeckChapter[]>;
  readonly readMaterialFile?: (cid: string) => Promise<Uint8Array | undefined>;
  readonly saveMedia: (
    bytes: Uint8Array,
    mime: string,
    alt?: string,
    opts?: { readonly origin?: MediaOrigin; readonly fromRef?: string; readonly width?: number; readonly height?: number },
  ) => Promise<MediaAttachment>;
}): Promise<{
  readonly chapters: readonly DeckChapter[];
  readonly slides: readonly DeckSlideAttachment[];
  readonly slideTexts: Readonly<Record<number, string>>;
  readonly hydratedArticle?: DeckArticleContent;
  readonly articleRef?: string;
  readonly chosenCredits?: CreatorCredits;
  readonly chosenLang?: string;
}> {
  const { item, format, preferredLang, allMaterials, preloadedChapters, loadDeckChapters, readMaterialFile, saveMedia } = input;
  let activeSlides = input.openedDeck;
  let ownsSlides = false;
  const parentDeck =
    item.article?.deckRef && allMaterials ? allMaterials.find((m) => m.ref === item.article?.deckRef && m.deck !== undefined) : undefined;
  const deckFiles = item.deck?.files ?? parentDeck?.deck?.files ?? (item.article?.slides ? [item.article.slides] : []);
  const firstFile = deckFiles[0];

  let hydratedArticle: DeckArticleContent | undefined;
  let articleRef: string | undefined;
  let chosenCredits: CreatorCredits | undefined;
  const chosenEntry = pickArticleEntry(item, preferredLang);
  if (chosenEntry) {
    chosenCredits = editionCredits(chosenEntry, item);
    if (readMaterialFile && chosenEntry.cid) {
      const artBytes = await readMaterialFile(chosenEntry.cid).catch(() => undefined);
      if (artBytes) {
        hydratedArticle = readPostDeckArticle(artBytes);
        if (hydratedArticle && chosenEntry.by && chosenEntry.key) articleRef = ref(chosenEntry.by, chosenEntry.key);
      }
    }
  }

  try {
    if (!activeSlides && firstFile && readMaterialFile && !firstFile.type.toLowerCase().startsWith("image/")) {
      const bytes = await readMaterialFile(firstFile.cid).catch(() => undefined);
      if (bytes) {
        activeSlides = await openDeckSlides(bytes, firstFile.type, { extractText: true });
        ownsSlides = Boolean(activeSlides);
      }
    }

    const totalPages = Math.max(
      1,
      activeSlides?.count ?? item.deck?.pages ?? item.article?.pages ?? parentDeck?.deck?.pages ?? Math.max(1, deckFiles.length),
    );
    let chapters = preloadedChapters ?? [];
    if (chapters.length === 0 && loadDeckChapters) {
      chapters = await loadDeckChapters(item.id, preferredLang).catch(() => []);
    }
    if (chapters.length === 0 || (chapters.length === 1 && !hydratedArticle && activeSlides && activeSlides.slideTexts.size > 1)) {
      const flips = item.deck?.flips ?? parentDeck?.deck?.flips;
      const flipEnd = item.deck?.flipEnd ?? parentDeck?.deck?.flipEnd;
      chapters = buildDeckChapters({
        title: hydratedArticle?.title || item.title,
        ...(hydratedArticle?.lead ? { about: hydratedArticle.lead } : item.excerpt ? { about: item.excerpt } : {}),
        pages: totalPages,
        ...(hydratedArticle ? { article: hydratedArticle } : {}),
        ...(flips ? { flips } : {}),
        ...(flipEnd !== undefined ? { flipEnd } : {}),
        ...(activeSlides && activeSlides.slideTexts.size > 0 ? { slideTexts: activeSlides.slideTexts } : {}),
      });
    }

    const maxSlides = format === "article" ? 24 : 6;
    const manuscriptPages = collectManuscriptSlidePages(hydratedArticle?.manuscript).filter((p) => p >= 1 && p <= totalPages);
    const chapterPages = chapters.map((c) => c.slide).filter((p) => p >= 1 && p <= totalPages);
    const distinctPages = [...new Set([...manuscriptPages, ...chapterPages])];
    const targetPages =
      distinctPages.length <= maxSlides
        ? distinctPages
        : Array.from({ length: maxSlides }, (_, idx) => distinctPages[Math.floor((idx * distinctPages.length) / maxSlides)]).filter(
            (page): page is number => page !== undefined,
          );
    if (targetPages.length === 0 && deckFiles.length > 0) targetPages.push(1);

    const slides: DeckSlideAttachment[] = [];
    const origin: MediaOrigin = item.source === "private" ? "pod" : "archive";
    const slideFromRef = item.article?.deckRef ?? item.ref;

    if (activeSlides) {
      for (const page of targetPages) {
        const rendered = await activeSlides.renderSlideJpeg(page, 1600);
        if (!rendered) continue;
        const saved = await saveMedia(rendered.bytes, "image/jpeg", `${item.title} — P${page}`, {
          origin,
          fromRef: slideFromRef,
          width: rendered.width,
          height: rendered.height,
        });
        slides.push({ page, media: saved });
      }
    } else if (deckFiles.some((f) => f.type.toLowerCase().startsWith("image/"))) {
      const imgFiles = deckFiles.filter((f) => f.type.toLowerCase().startsWith("image/"));
      for (const page of targetPages) {
        const f = imgFiles[page - 1];
        if (!f) continue;
        slides.push({
          page,
          media: {
            cid: f.cid,
            mime: f.type,
            alt: `${item.title} — P${page}`,
            origin,
            fromRef: slideFromRef,
          },
        });
      }
    }

    const slideTexts: Record<number, string> = {};
    if (activeSlides) {
      for (const [k, v] of activeSlides.slideTexts.entries()) {
        slideTexts[k] = v;
      }
    }

    return {
      chapters,
      slides,
      slideTexts,
      ...(hydratedArticle ? { hydratedArticle } : {}),
      ...(articleRef ? { articleRef } : {}),
      ...(chosenCredits ? { chosenCredits } : {}),
      ...(hydratedArticle && chosenEntry?.lang.trim() ? { chosenLang: chosenEntry.lang.trim() } : {}),
    };
  } finally {
    if (ownsSlides) activeSlides?.close();
  }
}

export async function hydrateMaterialArticleBlocks(input: {
  readonly item: MaterialItem;
  readonly allMaterials: readonly MaterialItem[];
  readonly now: number;
  readonly preferredLang?: string;
  readonly loadDeckChapters?: (itemId: string, preferredLang?: string) => Promise<readonly PostDeckChapter[]>;
  readonly readMaterialFile?: (cid: string) => Promise<Uint8Array | undefined>;
  readonly saveMedia: (
    bytes: Uint8Array,
    mime: string,
    alt?: string,
    opts?: { readonly origin?: MediaOrigin; readonly fromRef?: string; readonly width?: number; readonly height?: number },
  ) => Promise<MediaAttachment>;
}): Promise<{
  readonly title: string;
  readonly subtitle?: string;
  readonly lead: string;
  readonly blocks: ArticleBlock[];
  readonly workKind: "recap" | "article";
  readonly lang?: string;
  readonly fromRefs: readonly string[];
  readonly credits: CreatorCredits;
}> {
  const { item, allMaterials, now, preferredLang, loadDeckChapters, readMaterialFile, saveMedia } = input;
  const workKind: "recap" | "article" = resolvedMaterialWorkKind(item) === "article" ? "article" : "recap";

  if (item.publication && !item.article) {
    const pub = archivedPublication(item);
    if (pub) {
      return {
        title: pub.title ?? item.title,
        ...(pub.subtitle ? { subtitle: pub.subtitle } : {}),
        lead: pub.lead ?? "",
        blocks: [...(pub.blocks ?? [])],
        workKind: pub.workKind === "article" ? "article" : "recap",
        fromRefs: pub.from ?? [item.ref],
        credits: creditsOf(pub),
      };
    }
  }

  const extracted = await extractDeckAssetsForDraft({
    item,
    format: "article",
    ...(preferredLang !== undefined ? { preferredLang } : {}),
    allMaterials,
    ...(loadDeckChapters ? { loadDeckChapters } : {}),
    ...(readMaterialFile ? { readMaterialFile } : {}),
    saveMedia,
  });

  const explicitSlides = new Map<number, MediaAttachment>(extracted.slides.map((s) => [s.page, s.media]));
  const slidesByPage = buildItemSlidesMap(item, explicitSlides, allMaterials);
  const event = materialEvent(item);
  const photosByKey = buildMaterialPhotosMap(allMaterials, event);
  const coverCid = item.article?.cover?.cid ?? item.posterCid ?? item.cid;
  const coverMime = item.article?.cover?.type ?? item.posterMime ?? item.mime ?? "image/jpeg";
  const coverMedia: MediaAttachment | undefined =
    coverCid && coverMime.toLowerCase().startsWith("image/")
      ? {
          cid: coverCid,
          mime: coverMime,
          alt: extracted.hydratedArticle?.title || item.title,
          origin: item.source === "private" ? "pod" : "archive",
          fromRef: item.ref,
        }
      : undefined;

  if (extracted.hydratedArticle?.manuscript) {
    const itemFrom = item.from ?? item.article?.from ?? [];
    const linkedCoverPhoto =
      coverCid !== undefined
        ? [...photosByKey.values()].find((a) => a.cid === coverCid && a.fromRef !== undefined && itemFrom.includes(a.fromRef))
        : undefined;
    const explicitCoverMedia =
      linkedCoverPhoto ??
      (item.article?.cover?.cid && item.article.cover.type.toLowerCase().startsWith("image/") && !item.article.deckRef
        ? {
            cid: item.article.cover.cid,
            mime: item.article.cover.type,
            origin: item.source === "private" ? "pod" : ("archive" as const),
            fromRef: item.ref,
          }
        : undefined);
    const fallbackLead = extracted.hydratedArticle.lead ?? item.excerpt;
    const art = manuscriptToArticle({
      title: extracted.hydratedArticle.title || item.title,
      ...(fallbackLead ? { fallbackLead } : {}),
      manuscript: extracted.hydratedArticle.manuscript,
      slidesByPage,
      photosByKey,
      ...(explicitCoverMedia ? { explicitCoverMedia } : {}),
      ...(coverMedia ? { fallbackSlide1Media: coverMedia } : {}),
      now,
    });
    const fromRefs = [
      ...new Set([
        item.ref,
        ...(item.article?.deckRef ? [item.article.deckRef] : []),
        ...(extracted.articleRef ? [extracted.articleRef] : []),
        ...(item.from ?? []),
        ...(item.article?.from ?? []),
        ...art.usedFromRefs,
      ]),
    ];
    return {
      title: art.title,
      ...(art.subtitle ? { subtitle: art.subtitle } : {}),
      lead: art.lead,
      blocks: art.blocks,
      workKind,
      fromRefs,
      credits: creditsOf(extracted.chosenCredits ?? item),
      ...(extracted.chosenLang ? { lang: extracted.chosenLang } : {}),
    };
  }

  const fallback = deckChaptersToArticle({
    title: extracted.hydratedArticle?.title || item.title,
    lead: extracted.hydratedArticle?.lead ?? item.excerpt,
    chapters: extracted.chapters,
    slidesByPage,
    ...(coverMedia ? { coverMedia } : {}),
    now,
  });
  const fromRefs = [
    ...new Set([
      item.ref,
      ...(item.article?.deckRef ? [item.article.deckRef] : []),
      ...(extracted.articleRef ? [extracted.articleRef] : []),
    ]),
  ];
  return {
    title: fallback.title,
    ...(extracted.hydratedArticle?.subtitle ? { subtitle: extracted.hydratedArticle.subtitle } : {}),
    lead: fallback.lead,
    blocks: fallback.blocks,
    workKind,
    fromRefs,
    credits: creditsOf(extracted.chosenCredits ?? item),
    ...(extracted.chosenLang ? { lang: extracted.chosenLang } : {}),
  };
}
