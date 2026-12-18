import { buildDeckChapters, type DeckChapter } from "@pol/app-kit";
import { type OpenedDeckSlides, openDeckSlides } from "@pol/ui-kit/deck-slides";
import type { DeckSlideAttachment, DraftFormat, MaterialItem, MediaAttachment, MediaOrigin } from "../model.ts";

export async function extractDeckAssetsForDraft(input: {
  readonly item: MaterialItem;
  readonly format: DraftFormat;
  readonly preloadedChapters?: readonly DeckChapter[];
  readonly openedDeck?: OpenedDeckSlides;
  readonly loadDeckChapters?: (itemId: string) => Promise<readonly DeckChapter[]>;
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
}> {
  const { item, format, preloadedChapters, loadDeckChapters, readMaterialFile, saveMedia } = input;
  let activeSlides = input.openedDeck;
  let ownsSlides = false;
  const deckFiles = item.deck?.files ?? (item.article?.slides ? [item.article.slides] : []);
  const firstFile = deckFiles[0];

  try {
    if (!activeSlides && firstFile && readMaterialFile && !firstFile.type.toLowerCase().startsWith("image/")) {
      const bytes = await readMaterialFile(firstFile.cid).catch(() => undefined);
      if (bytes) {
        activeSlides = await openDeckSlides(bytes, firstFile.type, { extractText: true });
        ownsSlides = Boolean(activeSlides);
      }
    }

    const totalPages = Math.max(1, activeSlides?.count ?? item.deck?.pages ?? item.article?.pages ?? Math.max(1, deckFiles.length));
    let chapters = preloadedChapters ?? [];
    if (chapters.length === 0 && loadDeckChapters) {
      chapters = await loadDeckChapters(item.id).catch(() => []);
    }
    if (chapters.length === 0 || (chapters.length === 1 && activeSlides && activeSlides.slideTexts.size > 1)) {
      chapters = buildDeckChapters({
        title: item.title,
        ...(item.excerpt ? { about: item.excerpt } : {}),
        pages: totalPages,
        ...(item.deck?.flips ? { flips: item.deck.flips } : {}),
        ...(item.deck?.flipEnd !== undefined ? { flipEnd: item.deck.flipEnd } : {}),
        ...(activeSlides && activeSlides.slideTexts.size > 0 ? { slideTexts: activeSlides.slideTexts } : {}),
      });
    }

    const maxSlides = format === "article" ? 20 : 6;
    const distinctPages = [...new Set(chapters.map((c) => c.slide).filter((p) => p >= 1 && p <= totalPages))];
    const targetPages =
      distinctPages.length <= maxSlides
        ? distinctPages
        : Array.from({ length: maxSlides }, (_, idx) => distinctPages[Math.floor((idx * distinctPages.length) / maxSlides)]).filter(
            (page): page is number => page !== undefined,
          );
    if (targetPages.length === 0) targetPages.push(1);

    const slides: DeckSlideAttachment[] = [];
    const origin: MediaOrigin = item.source === "private" ? "pod" : "archive";

    if (activeSlides) {
      for (const page of targetPages) {
        const rendered = await activeSlides.renderSlideJpeg(page, 1600);
        if (!rendered) continue;
        const saved = await saveMedia(rendered.bytes, "image/jpeg", `${item.title} — P${page}`, {
          origin,
          fromRef: item.ref,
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
            fromRef: item.ref,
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

    return { chapters, slides, slideTexts };
  } finally {
    if (ownsSlides) activeSlides?.close();
  }
}
